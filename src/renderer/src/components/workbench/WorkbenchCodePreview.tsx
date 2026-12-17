import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react'
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  gutter,
  GutterMarker,
  placeholder
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  undoDepth,
  redoDepth
} from '@codemirror/commands'
import {
  HighlightStyle,
  StreamLanguage,
  type StringStream,
  syntaxHighlighting
} from '@codemirror/language'
import { tags } from '@lezer/highlight'
import {
  useWorkbenchStore,
  type HtmlEditLeaveDecision
} from '../../store/workbenchStore'
import { useAppearanceStore } from '../../store/appearanceStore'
import { resolveReaderTheme } from '../../../../shared/utils/readerTheme'
import { useAnnotationStore } from '../../store/annotationStore'
import { useGitLineDiff } from '../../hooks/useGitLineDiff'
import { readEditorScroll, rememberEditorScroll } from './workbenchEditorScroll'
import WorkbenchFindReplaceBar from './WorkbenchFindReplaceBar'
import { ReaderCanvasProvider } from './markdown/darkCanvasContext'
import WorkbenchDataTable, { type GridStructuralOp } from './WorkbenchDataTable'
import WorkbenchHtmlVisualEditor, {
  type WorkbenchHtmlVisualEditorHandle
} from './WorkbenchHtmlVisualEditor'
import WorkbenchHtmlEditLeaveDialog from './WorkbenchHtmlEditLeaveDialog'
import WorkbenchHtmlAnnotationPreview from './WorkbenchHtmlAnnotationPreview'
import {
  WorkbenchDrawioPreview,
  EXPORT_FORMATS as DRAWIO_EXPORT_FORMATS,
  EXPORT_FORMAT_ICONS as DRAWIO_EXPORT_FORMAT_ICONS,
  type DrawioExportFormat,
  type WorkbenchDrawioPreviewHandle
} from './WorkbenchDrawioPreview'
import { formatFileSize } from '../../utils/formatBytes'
import {
  applyCsvCellEdits,
  applyCsvStructuralOp,
  parseCsvDocument,
  serializeCsvGrid,
  type CsvStructuralKind
} from '../../utils/csvTable'
import { AppIcon } from '../icons/AppIcon'
import {
  PreviewFallbackState,
  PreviewHeader,
  PreviewZoomControls
} from './WorkbenchPreviewChrome'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import { useWorkbenchSnapshotUndo } from '../../hooks/useWorkbenchSnapshotUndo'
import { isMacPlatform, modShortcutLabel, redoShortcutLabel, undoShortcutLabel } from '../../utils/shortcutLabels'
import {
  isRunnableScriptFile,
  isScriptActivelyRunning,
  runScriptFile,
  scriptRunKeyFor,
  stopScriptFile,
  useScriptRunStore
} from '../../services/scriptRunner'

const HTML_ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const HTML_ZOOM_MIN = HTML_ZOOM_LEVELS[0]
const HTML_ZOOM_MAX = HTML_ZOOM_LEVELS[HTML_ZOOM_LEVELS.length - 1]

function stepHtmlZoom(current: number, direction: -1 | 1): number {
  if (direction > 0) {
    return HTML_ZOOM_LEVELS.find((level) => level > current + 1e-4) ?? HTML_ZOOM_MAX
  }
  for (let i = HTML_ZOOM_LEVELS.length - 1; i >= 0; i -= 1) {
    if (HTML_ZOOM_LEVELS[i] < current - 1e-4) return HTML_ZOOM_LEVELS[i]
  }
  return HTML_ZOOM_MIN
}

const externalChange = Annotation.define<boolean>()
const CODE_SYNC_DEBOUNCE_MS = 250
const LONG_LINE_HIGHLIGHT_LIMIT = 2_000
const LARGE_FILE_HIGHLIGHT_BYTES = 1024 * 1024

/**
 * CSV/TSV 表格视图：网格化与渲染复用 WorkbenchDataTable（与 xlsx 同源的编辑交互）。
 * 编辑模型：activeFileContent（纯文本）是唯一事实源——每次提交在当前文本上重解析、
 * 变换网格后整体重序列化回写，走通用文本写盘链（防抖自动保存/冲突裁决/快照撤销
 * 全部零成本继承）；行尾/分隔符/BOM/末尾换行按解析观测值沿用，规范化噪音仅限
 * ragged 行补平与引用风格统一（CSV 编辑器通行取舍，首编辑一次性发生）。
 * 结构操作只开放行列增删：合并/行高列宽没有 CSV 落盘形式，经 structuralKinds
 * 白名单从网格界面裁剪。
 */
const CSV_STRUCTURAL_KINDS: CsvStructuralKind[] = ['insert-rows', 'remove-rows', 'insert-cols', 'remove-cols']

function CsvTableView({
  isActive = true,
  editable = false,
  hostRef
}: {
  isActive?: boolean
  editable?: boolean
  hostRef?: React.MutableRefObject<HTMLDivElement | null>
}): JSX.Element {
  const paneStore = useWorkbenchPaneStoreApi()
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const grid = useMemo(() => parseCsvDocument(activeFileContent ?? ''), [activeFileContent])

  // 写入闭环的解析缓存：提交时若 store 文本与 grid 同源则复用解析结果，
  // 避免每次单元格提交都全量重解析一遍大文件
  const parsedCacheRef = useRef<{ text: string; grid: typeof grid } | null>(null)
  parsedCacheRef.current = { text: activeFileContent ?? '', grid }

  /** 在当前 store 文本上应用网格变换并重序列化回写；返回 false 表示文本已被外部改写应放弃 */
  const rewriteGrid = useCallback(
    (apply: (rows: string[][], colCount: number) => { rows: string[][]; colCount: number }): boolean => {
      const state = paneStore.getState()
      const text = state.activeFileContent ?? ''
      const cache = parsedCacheRef.current
      const base = cache && cache.text === text ? cache.grid : parseCsvDocument(text)
      const next = apply(base.rows, base.colCount)
      const nextText = serializeCsvGrid(next.rows, next.colCount, base.format)
      if (nextText === text) return false
      state.updateActiveContent(nextText)
      return true
    },
    [paneStore]
  )

  const handleCommit = useCallback(
    async (r: number, c: number, text: string): Promise<{ display: string } | null> => {
      rewriteGrid((rows, colCount) => applyCsvCellEdits(rows, colCount, [{ r, c, text }]))
      // CSV 网格无锁定/类型化概念：显示串即文本本身
      return { display: text }
    },
    [rewriteGrid]
  )

  const handleBatchEdit = useCallback(
    async (
      edits: { r: number; c: number; text: string }[]
    ): Promise<{ ok: boolean; applied: number } | null> => {
      if (edits.length === 0) return { ok: true, applied: 0 }
      rewriteGrid((rows, colCount) => applyCsvCellEdits(rows, colCount, edits))
      return { ok: true, applied: edits.length }
    },
    [rewriteGrid]
  )

  const handleStructuralOp = useCallback(
    async (ops: GridStructuralOp[]): Promise<{ ok: boolean; error?: string }> => {
      // UI 菜单只暴露白名单种类；此处仍防御性过滤（命令式 ref 调用绕过菜单时兜底）
      const supported = ops.filter(
        (op): op is Extract<GridStructuralOp, { kind: CsvStructuralKind }> =>
          CSV_STRUCTURAL_KINDS.includes(op.kind as CsvStructuralKind)
      )
      if (supported.length !== ops.length) return { ok: false, error: '该操作不受 CSV 支持' }
      rewriteGrid((rows, colCount) => {
        let curRows = rows
        let curCols = colCount
        for (const op of supported) {
          const next = applyCsvStructuralOp(curRows, curCols, op)
          curRows = next.rows
          curCols = next.colCount
        }
        return { rows: curRows, colCount: curCols }
      })
      return { ok: true }
    },
    [rewriteGrid]
  )

  if (grid.rows.length === 0) {
    return (
      <div className="reader-canvas-surface flex-1 h-full flex items-center justify-center text-text-secondary text-body select-none">
        空文件
      </div>
    )
  }
  return (
    <div ref={hostRef} className="flex-1 h-full relative overflow-hidden">
      <WorkbenchDataTable
        rows={grid.rows}
        colCount={grid.colCount}
        surface="reader"
        isActive={isActive}
        editing={
          editable
            ? {
                onCommit: handleCommit,
                // 显示串即提交文本：无需容器侧二次校正，重渲染由 store 文本闭环驱动
                onDisplayUpdate: () => undefined,
                structuralKinds: CSV_STRUCTURAL_KINDS,
                onStructuralOp: handleStructuralOp,
                onBatchEdit: handleBatchEdit
              }
            : undefined
        }
      />
    </div>
  )
}

const readOnlyCompartment = new Compartment()
const languageCompartment = new Compartment()
const gitGutterCompartment = new Compartment()
const codeThemeCompartment = new Compartment()

const PLAIN_TEXT_EXTENSIONS = new Set([
  'log',
  'txt',
  'csv',
  'tsv',
  'env',
  'ini',
  'conf',
  'lock'
])

const darkCodeHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#858585', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string)], color: '#34d399' },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword], color: '#c084fc', fontWeight: '600' },
  { tag: [tags.bool, tags.null, tags.atom], color: '#fb7185' },
  { tag: tags.number, color: '#fbbf24' },
  { tag: [tags.typeName, tags.className, tags.tagName], color: '#7dd3fc' },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName)], color: '#93c5fd' },
  { tag: tags.heading, color: '#79c0ff', fontWeight: '600' },
  { tag: tags.strong, color: '#f5f5f5', fontWeight: '700' },
  { tag: tags.emphasis, color: '#e5e5e5', fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#79c0ff' },
  { tag: tags.monospace, color: '#ffa657' }
])

const lightCodeHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#6b7280', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string)], color: '#0f766e' },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword], color: '#7c3aed', fontWeight: '600' },
  { tag: [tags.bool, tags.null, tags.atom], color: '#be123c' },
  { tag: tags.number, color: '#b45309' },
  { tag: [tags.typeName, tags.className, tags.tagName], color: '#0369a1' },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName)], color: '#2563eb' },
  { tag: tags.heading, color: '#1d4ed8', fontWeight: '600' },
  { tag: tags.strong, color: '#171717', fontWeight: '700' },
  { tag: tags.emphasis, color: '#404040', fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#2563eb' },
  { tag: tags.monospace, color: '#c2410c' }
])

function buildCodeEditorTheme(
  isEditable: boolean,
  mode: 'light' | 'dark'
): Extension {
  const dark = mode === 'dark'
  const foreground = dark ? '#e5e5e5' : '#262626'
  const muted = dark ? '#858585' : '#737373'
  const gutterBackground = dark ? '#181818' : '#f8fafc'
  const border = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(38, 38, 38, 0.08)'
  const activeLine = dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(38, 38, 38, 0.04)'
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        fontSize: '13px',
        color: foreground,
        backgroundColor: 'transparent'
      },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: "'JetBrains Mono', Menlo, Consolas, 'Courier New', monospace",
        lineHeight: '1.65'
      },
      '.cm-content': {
        padding: '16px 16px 80px',
        caretColor: isEditable ? foreground : 'transparent'
      },
      '.cm-cursorLayer': {
        display: isEditable ? 'block' : 'none'
      },
      '.cm-line': { padding: '0' },
      '.cm-gutters': {
        backgroundColor: gutterBackground,
        color: muted,
        border: 'none',
        borderRight: `1px solid ${border}`
      },
      '.cm-lineNumbers': {
        fontVariantNumeric: 'tabular-nums'
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 10px 0 6px',
        // 2 位数字保底 + 左右 padding(16px)，避免小文件过宽；3 位以上由 CM6 原生 spacer 自动撑开
        minWidth: 'calc(2ch + 16px)',
        textAlign: 'right'
      },
      '.cm-gitGutter': {
        // 固定列宽 + 空占位 marker，保证无 marker 时该列不塌缩，.cm-gutters 整体宽度恒定
        width: '8px',
        flexShrink: '0'
      },
      '.cm-gitGutter .cm-gutterElement': {
        display: 'flex',
        alignItems: 'stretch',
        justifyContent: 'flex-end',
        width: '8px',
        padding: '0'
      },
      '.cm-activeLine, .cm-activeLineGutter': {
        backgroundColor: activeLine
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'rgba(59, 130, 246, 0.28)'
      },
      '.cm-content ::selection': {
        backgroundColor: 'rgba(59, 130, 246, 0.28)'
      }
    },
    { dark }
  )
}

class CodeGitGutterMarker extends GutterMarker {
  constructor(
    private readonly kind: 'added' | 'modified' | 'deleted',
    private readonly alsoDeleted = false
  ) {
    super()
  }
  override eq(other: GutterMarker): boolean {
    return (
      other instanceof CodeGitGutterMarker &&
      other.kind === this.kind &&
      other.alsoDeleted === this.alsoDeleted
    )
  }
  override toDOM(): Node {
    const el = document.createElement('span')
    el.className = `cm-git-gutter-marker git-${this.kind}`
    if (this.alsoDeleted) el.classList.add('git-also-deleted')
    return el
  }
}

const CODE_ADDED_MARKER = new CodeGitGutterMarker('added', false)
const CODE_ADDED_DELETED_MARKER = new CodeGitGutterMarker('added', true)
const CODE_MODIFIED_MARKER = new CodeGitGutterMarker('modified', false)
const CODE_MODIFIED_DELETED_MARKER = new CodeGitGutterMarker('modified', true)
const CODE_DELETED_MARKER = new CodeGitGutterMarker('deleted', false)

class EmptyCodeGitGutterMarker extends GutterMarker {
  override eq(other: GutterMarker): boolean {
    return other instanceof EmptyCodeGitGutterMarker
  }
}
const CODE_EMPTY_MARKER = new EmptyCodeGitGutterMarker()

function buildCodeGitGutter(
  lineMarks: Array<'added' | 'modified' | undefined>,
  deletedAfter: Map<number, number>
): Extension {
  return gutter({
    class: 'cm-gitGutter',
    lineMarker(view, line) {
      const lineNo = view.state.doc.lineAt(line.from).number - 1
      const del = deletedAfter.get(lineNo)
      const mark = lineMarks[lineNo]
      if (mark === 'added') return del ? CODE_ADDED_DELETED_MARKER : CODE_ADDED_MARKER
      if (mark === 'modified') return del ? CODE_MODIFIED_DELETED_MARKER : CODE_MODIFIED_MARKER
      if (del) return CODE_DELETED_MARKER
      return CODE_EMPTY_MARKER
    },
    lineMarkerChange(update) {
      return update.docChanged || update.transactions.some((tr) => tr.reconfigured)
    }
  })
}

interface StreamLangSpec {
  keywords: Set<string>
  atoms: Set<string>
  types: Set<string>
  slashComments?: boolean
  hashComments?: boolean
  dashComments?: boolean
  blockComments?: boolean
  markupTags?: boolean
  jsonKeys?: boolean
  yamlKeys?: boolean
  cssMode?: boolean
  backtickStrings?: boolean
}

const COMMON_JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'import', 'from', 'export', 'default',
  'class', 'interface', 'type', 'extends', 'implements', 'new', 'this', 'super',
  'typeof', 'instanceof', 'async', 'await', 'try', 'catch', 'finally', 'throw',
  'in', 'of', 'as', 'enum', 'public', 'private', 'protected', 'readonly', 'static'
])
const COMMON_ATOMS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'None', 'True', 'False', 'nil'])
const COMMON_TYPES = new Set([
  'string', 'number', 'boolean', 'any', 'void', 'never', 'unknown', 'object',
  'Array', 'Promise', 'Record', 'Map', 'Set', 'int', 'float', 'str', 'bool', 'usize', 'i32', 'u32'
])

const STREAM_SPECS: Record<string, StreamLangSpec> = {
  js: {
    keywords: COMMON_JS_KEYWORDS,
    atoms: COMMON_ATOMS,
    types: COMMON_TYPES,
    slashComments: true,
    blockComments: true,
    backtickStrings: true
  },
  json: {
    keywords: new Set(),
    atoms: new Set(['true', 'false', 'null']),
    types: new Set(),
    slashComments: true,
    blockComments: true,
    jsonKeys: true
  },
  markup: {
    keywords: new Set(['doctype']),
    atoms: COMMON_ATOMS,
    types: new Set(),
    markupTags: true
  },
  css: {
    keywords: new Set(['@import', '@media', '@keyframes', '@layer', '@supports', 'important']),
    atoms: new Set(['inherit', 'initial', 'unset', 'none', 'auto', 'solid', 'flex', 'grid', 'block', 'inline']),
    types: new Set(),
    blockComments: true,
    cssMode: true
  },
  py: {
    keywords: new Set([
      'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'break', 'continue',
      'import', 'from', 'as', 'pass', 'raise', 'try', 'except', 'finally', 'with',
      'yield', 'lambda', 'in', 'is', 'not', 'and', 'or', 'async', 'await', 'global', 'nonlocal'
    ]),
    atoms: new Set(['True', 'False', 'None', 'self', 'cls']),
    types: COMMON_TYPES,
    hashComments: true
  },
  shell: {
    keywords: new Set([
      'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac',
      'in', 'function', 'return', 'exit', 'export', 'local', 'readonly', 'echo', 'cd'
    ]),
    atoms: new Set(['true', 'false']),
    types: new Set(),
    hashComments: true,
    backtickStrings: true
  },
  yaml: {
    keywords: new Set(),
    atoms: new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']),
    types: new Set(),
    hashComments: true,
    yamlKeys: true
  },
  sql: {
    keywords: new Set([
      'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
      'CREATE', 'TABLE', 'ALTER', 'DROP', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'AS',
      'GROUP', 'BY', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'AND', 'OR', 'NOT', 'IN', 'IS',
      'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete',
      'create', 'table', 'alter', 'drop', 'join', 'left', 'right', 'inner', 'on', 'as',
      'group', 'by', 'order', 'having', 'limit', 'union', 'and', 'or', 'not', 'in', 'is'
    ]),
    atoms: new Set(['NULL', 'TRUE', 'FALSE', 'null', 'true', 'false']),
    types: new Set(['INT', 'INTEGER', 'TEXT', 'VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP', 'int', 'text', 'varchar']),
    dashComments: true,
    blockComments: true
  },
  clike: {
    keywords: new Set([
      ...COMMON_JS_KEYWORDS,
      'struct', 'fn', 'impl', 'trait', 'pub', 'use', 'mod', 'mut', 'match', 'package',
      'func', 'defer', 'go', 'chan', 'select', 'namespace', 'using', 'virtual', 'override', 'void'
    ]),
    atoms: COMMON_ATOMS,
    types: COMMON_TYPES,
    slashComments: true,
    blockComments: true,
    hashComments: true
  }
}

const EXT_TO_LANG_KEY: Record<string, string> = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', mts: 'js', cts: 'js', tsx: 'js',
  json: 'json', jsonc: 'json', json5: 'json',
  html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', svelte: 'markup',
  css: 'css', scss: 'css', less: 'css',
  py: 'py', pyw: 'py',
  sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'shell', psm1: 'shell',
  yml: 'yaml', yaml: 'yaml', toml: 'yaml',
  sql: 'sql',
  c: 'clike', h: 'clike', cpp: 'clike', cc: 'clike', hpp: 'clike', cs: 'clike',
  java: 'clike', go: 'clike', rs: 'clike', kt: 'clike', swift: 'clike', php: 'clike',
  md: 'markdown', markdown: 'markdown'
}

interface StreamParserState {
  inBlockComment: boolean
  inHtmlComment: boolean
  inTag: boolean
}

const languageCache = new Map<string, Extension>()

function getStreamLanguageExtension(langKey: string): Extension | null {
  const cached = languageCache.get(langKey)
  if (cached) return cached
  const spec = STREAM_SPECS[langKey]
  if (!spec) return null

  const ext = StreamLanguage.define<StreamParserState>({
    startState: () => ({ inBlockComment: false, inHtmlComment: false, inTag: false }),
    token(stream: StringStream, state: StreamParserState): string | null {
      if (state.inBlockComment) {
        if (stream.match(/.*?\*\//)) {
          state.inBlockComment = false
        } else {
          stream.skipToEnd()
        }
        return 'comment'
      }
      if (state.inHtmlComment) {
        if (stream.match(/.*?-->/)) {
          state.inHtmlComment = false
        } else {
          stream.skipToEnd()
        }
        return 'comment'
      }

      if (stream.eatSpace()) return null

      if (spec.markupTags && stream.match('<!--')) {
        if (!stream.match(/.*?-->/)) {
          state.inHtmlComment = true
        }
        return 'comment'
      }

      if (spec.blockComments && stream.match('/*')) {
        if (!stream.match(/.*?\*\//)) {
          state.inBlockComment = true
        }
        return 'comment'
      }
      if (spec.slashComments && stream.match('//')) {
        stream.skipToEnd()
        return 'comment'
      }
      if (spec.hashComments && stream.match('#')) {
        stream.skipToEnd()
        return 'comment'
      }
      if (spec.dashComments && stream.match('--')) {
        stream.skipToEnd()
        return 'comment'
      }

      if (spec.markupTags) {
        if (stream.match(/<\/?[A-Za-z][\w:-]*/)) {
          state.inTag = true
          return 'tagName'
        }
        if (state.inTag) {
          if (stream.match(/\/?>/)) {
            state.inTag = false
            return 'tagName'
          }
          if (stream.match(/[A-Za-z_][\w:-]*(?=\s*=)/)) {
            return 'attributeName'
          }
        }
      }

      const ch = stream.peek()
      if (ch === '"' || ch === "'" || (spec.backtickStrings && ch === '`')) {
        const quote = stream.next()!
        let escaped = false
        while (!stream.eol()) {
          const next = stream.next()
          if (escaped) {
            escaped = false
          } else if (next === '\\') {
            escaped = true
          } else if (next === quote) {
            break
          }
        }
        if (spec.jsonKeys && quote === '"' && stream.match(/^\s*:/, false)) {
          return 'propertyName'
        }
        return 'string'
      }

      if (spec.yamlKeys && stream.sol() && stream.match(/^-?\s*[A-Za-z0-9_.-]+(?=\s*:)/)) {
        return 'propertyName'
      }

      if (spec.cssMode && stream.match(/#[0-9a-fA-F]{3,8}\b/)) {
        return 'number'
      }

      if (stream.match(/0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/)) {
        return 'number'
      }

      if (stream.match(/[A-Za-z_$][\w$-]*/)) {
        const word = stream.current()
        if (spec.cssMode && stream.match(/^\s*:/, false)) return 'propertyName'
        if (spec.keywords.has(word)) return 'keyword'
        if (spec.atoms.has(word)) return 'atom'
        if (spec.types.has(word)) return 'typeName'
        if (stream.match(/^\s*\(/, false)) return 'variableName.function'
        return null
      }

      stream.next()
      return null
    }
  })

  languageCache.set(langKey, ext)
  return ext
}

function getFileExtension(filePath: string | null): string {
  if (!filePath) return ''
  const base = filePath.split(/[/\\]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function hasVeryLongLine(text: string, limit: number): boolean {
  let lineStart = 0
  for (;;) {
    const nl = text.indexOf('\n', lineStart)
    if (nl === -1) {
      return text.length - lineStart > limit
    }
    if (nl - lineStart > limit) return true
    lineStart = nl + 1
  }
}

export default function WorkbenchCodePreview({
  isActive = true
}: {
  isActive?: boolean
} = {}): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)
  const readerTheme = resolveReaderTheme(markdownBackgroundTheme, appTheme)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const activeFileUrl = useWorkbenchStore((s) => s.activeFileUrl)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const isDirty = useWorkbenchStore((s) => s.isDirty)
  const saveStatus = useWorkbenchStore((s) => s.saveStatus)
  const updateActiveContent = useWorkbenchStore((s) => s.updateActiveContent)
  const saveActiveFile = useWorkbenchStore((s) => s.saveActiveFile)
  const discardActiveFileChanges = useWorkbenchStore((s) => s.discardActiveFileChanges)
  const setHtmlEditLeaveGuard = useWorkbenchStore((s) => s.setHtmlEditLeaveGuard)
  const setSourceSyncFlusher = useWorkbenchStore((s) => s.setSourceSyncFlusher)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  // 脚本运行入口（文档工作台限定）：运行/终止按钮出现在可运行脚本的头部。
  // supportsWebTabs 即 legacy 实例标记（自由工作台文件面板无侧边终端面板）。
  const supportsScriptRun = useWorkbenchStore((s) => s.supportsWebTabs)
  const scriptRunnable = useMemo(() => {
    if (!supportsScriptRun || !activeFilePath) return false
    const name = activeFilePath.split('/').pop() ?? activeFilePath
    return isRunnableScriptFile(name)
  }, [supportsScriptRun, activeFilePath])
  const scriptRunKey = useMemo(
    () => (scriptRunnable && workspacePath && activeFilePath ? scriptRunKeyFor(workspacePath, activeFilePath) : null),
    [scriptRunnable, workspacePath, activeFilePath]
  )
  const scriptRunRecord = useScriptRunStore((s) => (scriptRunKey ? s.records[scriptRunKey] : undefined))
  const scriptRunning = isScriptActivelyRunning(scriptRunRecord)
  const scriptLaunching = scriptRunRecord?.status === 'launching'
  const isHtmlFile = useMemo(() => {
    const lower = (activeFilePath || '').toLowerCase()
    return lower.endsWith('.html') || lower.endsWith('.htm')
  }, [activeFilePath])
  // CSV/TSV 走表格/源码双视图：表格态是可编辑结构化网格（提交重序列化回文本），源码即文本编辑态（同 HTML 源码）
  const isCsvFile = useMemo(() => {
    const lower = (activeFilePath || '').toLowerCase()
    return lower.endsWith('.csv') || lower.endsWith('.tsv')
  }, [activeFilePath])
  const isDrawioFile = useMemo(() => {
    const lower = (activeFilePath || '').toLowerCase()
    return lower.endsWith('.drawio') || lower.endsWith('.dio')
  }, [activeFilePath])
  const [isEditing, setIsEditing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findReplaceFocus, setFindReplaceFocus] = useState(false)
  const drawioPreviewRef = useRef<WorkbenchDrawioPreviewHandle | null>(null)
  const drawioExportRef = useRef<HTMLDivElement | null>(null)
  const [drawioExporting, setDrawioExporting] = useState<DrawioExportFormat | null>(null)
  const [drawioExportOpen, setDrawioExportOpen] = useState(false)
  const [drawioHistory, setDrawioHistory] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false
  })
  // HTML 文件支持渲染 / 可视化编辑 / 源码三态；源码态即文本编辑（初值与文件类型对齐，避免源码态闪烁）
  // CSV 支持 表格 / 源码 双态，落在同一个 viewMode 状态机里复用离开守卫与 flush 链路
  const [viewMode, setViewMode] = useState<'render' | 'edit' | 'source' | 'table' | 'preview'>(() =>
    isHtmlFile ? 'render' : isCsvFile ? 'table' : isDrawioFile ? 'preview' : 'source'
  )
  const [visualDirty, setVisualDirty] = useState(false)
  const [visualHistory, setVisualHistory] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false
  })
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [editSession, setEditSession] = useState(0)
  const [previewReloadKey, setPreviewReloadKey] = useState(0)
  const [previewZoom, setPreviewZoom] = useState(1)
  const visualEditorRef = useRef<WorkbenchHtmlVisualEditorHandle | null>(null)
  const visualBaselineRef = useRef<string | null>(null)
  const visualDirtyRef = useRef(false)
  const leaveRequestRef = useRef<{
    promise: Promise<HtmlEditLeaveDecision>
    resolve: (decision: HtmlEditLeaveDecision) => void
  } | null>(null)
  const hadConflictRef = useRef(false)

  // HTML 源码模式即为可编辑状态；CSV 同理（源码态可编辑）；其他代码文件沿用查看/编辑分离
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const isEditable = activeFileReadOnly
    ? false
    : isHtmlFile || isCsvFile || isDrawioFile
      ? viewMode === 'source'
      : isEditing
  // CSV 表格态也是编辑表面（网格编辑经重序列化走同一文本写盘链）；
  // 跟随者只读与超上限文件不开放编辑，与源码态同闸口
  const csvTableEditable = isCsvFile && viewMode === 'table' && !activeFileReadOnly && !activeFileOversized

  useEffect(() => {
    const store = wbStoreApi.getState()
    store.setCodePreviewEditable(isEditable || csvTableEditable)
  }, [isEditable, csvTableEditable])

  useEffect(() => {
    return () => {
      const store = wbStoreApi.getState()
      store.setCodePreviewEditable(false)
    }
  }, [])
  const isVisualEditing = isHtmlFile && viewMode === 'edit'
  const showCodeEditor =
    !(isHtmlFile && viewMode === 'render') &&
    !(isCsvFile && viewMode === 'table') &&
    !(isDrawioFile && viewMode === 'preview') &&
    !(isVisualEditing && activeFileUrl) &&
    !activeFileOversized

  // Git 行内标记：仅源码/文本编辑态需要；渲染/可视化编辑态仅保留顶栏状态提示
  const gitDiff = useGitLineDiff(showCodeEditor ? activeFileContent : '')
  const gitStatus = useWorkbenchStore((s) => s.gitStatus)
  const fileGitChange = useMemo(() => {
    if (!activeFilePath || !gitStatus?.changes) return null
    return gitStatus.changes.find(c => c.path === activeFilePath) ?? null
  }, [activeFilePath, gitStatus])

  const cmHostRef = useRef<HTMLDivElement | null>(null)
  const cmViewRef = useRef<EditorView | null>(null)
  const contentRef = useRef(activeFileContent)
  const readerThemeModeRef = useRef(readerTheme.mode)
  readerThemeModeRef.current = readerTheme.mode
  const updateActiveContentRef = useRef(updateActiveContent)
  const isEditableRef = useRef(isEditable)
  const lastEmittedValueRef = useRef(activeFileContent)
  const pendingSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hasPendingSyncRef = useRef(false)
  const flushSyncRef = useRef<() => void>(() => undefined)
  contentRef.current = activeFileContent
  updateActiveContentRef.current = updateActiveContent
  isEditableRef.current = isEditable

  useEffect(() => {
    setIsEditing(false)
    setViewMode(
      isHtmlFile ? 'render' : isCsvFile ? 'table' : isDrawioFile ? 'preview' : 'source'
    )
    setDrawioExportOpen(false)
    setVisualDirty(false)
    visualDirtyRef.current = false
    setLeaveDialogOpen(false)
    setLeaveBusy(false)
    setEditSession(0)
    setPreviewReloadKey(0)
    setPreviewZoom(1)
    visualBaselineRef.current = null
    hadConflictRef.current = false
  }, [activeFilePath, isHtmlFile, isCsvFile, isDrawioFile])

  useEffect(() => {
    if (isVisualEditing) setFindOpen(false)
  }, [isVisualEditing])

  // Ctrl+Z 兜底：CM6 的撤销栈随编辑器重建清空，切换文件后回退到标签页级快照。
  // CM6 history 仍有内容时让给原生撤销；drawio 画布内由 drawio 自己处理。
  const csvGridHostRef = useRef<HTMLDivElement | null>(null)
  const codeOwnsTarget = useCallback((target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return false
    if (cmHostRef.current?.contains(target)) return true
    // CSV 表格编辑态：网格捕获输入框/单元格都在表格宿主内，Ctrl+Z 归快照链
    return !!csvGridHostRef.current?.contains(target)
  }, [])
  const codeNativeUndo = useCallback((): boolean => {
    const view = cmViewRef.current
    // 表格/渲染态下 CM6 未挂载（view 为 null）：不存在原生撤销栈，
    // 返回 true 会让快照兜底永远不触发——未挂载即视为无原生栈
    if (!view) return false
    return undoDepth(view.state) > 0
  }, [])
  const codeNativeRedo = useCallback((): boolean => {
    const view = cmViewRef.current
    if (!view) return false
    return redoDepth(view.state) > 0
  }, [])
  useWorkbenchSnapshotUndo({
    isActive,
    hasNativeUndo: codeNativeUndo,
    hasNativeRedo: codeNativeRedo,
    isOwnTarget: codeOwnsTarget
  })

  useEffect(() => {
    if (!drawioExportOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (drawioExportRef.current?.contains(event.target as Node)) return
      setDrawioExportOpen(false)
    }
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setDrawioExportOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [drawioExportOpen])

  // 冲突裁决走通用状态胶囊（take-disk / keep-mine）时，重建编辑 iframe 以对齐最终磁盘状态。
  useEffect(() => {
    if (saveStatus === 'conflict') {
      hadConflictRef.current = true
      return
    }
    if (
      hadConflictRef.current &&
      isVisualEditing &&
      saveStatus === 'saved' &&
      !isDirty
    ) {
      hadConflictRef.current = false
      setVisualDirty(false)
      visualDirtyRef.current = false
      visualBaselineRef.current = wbStoreApi.getState().activeFileContent
      setEditSession((value) => value + 1)
    }
  }, [saveStatus, isDirty, isVisualEditing])

  // Git 撤回当前文件修改后，重建渲染预览与可视化编辑 iframe，确保画布与磁盘对齐。
  useEffect(() => {
    const handler = (event: Event): void => {
      // 保活门控：隐藏视图的冻结态已经拿到磁盘回读内容，重建属于活动文件语义
      if (!isActive) return
      const detail = (event as CustomEvent<{ relativePath?: string }>).detail
      if (!detail?.relativePath || detail.relativePath !== activeFilePath) return
      setVisualDirty(false)
      visualDirtyRef.current = false
      visualBaselineRef.current = wbStoreApi.getState().activeFileContent
      setEditSession((value) => value + 1)
      setPreviewReloadKey((value) => value + 1)
    }
    window.addEventListener('workbench:git-file-reloaded', handler)
    return () => window.removeEventListener('workbench:git-file-reloaded', handler)
  }, [activeFilePath, isActive, wbStoreApi])

  const formattedSize = useMemo(() => formatFileSize(activeFileSize), [activeFileSize])

  useEffect(() => {
    const flushCodeSync = (): void => {
      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
        pendingSyncTimerRef.current = null
      }
      if (!hasPendingSyncRef.current) return
      hasPendingSyncRef.current = false
      const view = cmViewRef.current
      if (!view) return
      const nextText = view.state.doc.toString()
      if (nextText === lastEmittedValueRef.current && nextText === contentRef.current) {
        return
      }
      lastEmittedValueRef.current = nextText
      updateActiveContentRef.current(nextText)
    }
    flushSyncRef.current = flushCodeSync
    if (!showCodeEditor) {
      setSourceSyncFlusher(null)
      return
    }
    setSourceSyncFlusher(flushCodeSync)
    return () => {
      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
        pendingSyncTimerRef.current = null
      }
      setSourceSyncFlusher(null)
    }
  }, [setSourceSyncFlusher, showCodeEditor])

  const langKey = useMemo(() => {
    if (!showCodeEditor) return ''
    const ext = getFileExtension(activeFilePath)
    if (!ext || PLAIN_TEXT_EXTENSIONS.has(ext)) return ''
    const mapped = EXT_TO_LANG_KEY[ext]
    if (!mapped) return ''
    const text = contentRef.current
    if (text.length > LARGE_FILE_HIGHLIGHT_BYTES || hasVeryLongLine(text, LONG_LINE_HIGHLIGHT_LIMIT)) {
      return ''
    }
    return mapped
  }, [activeFilePath, showCodeEditor])

  useEffect(() => {
    if (!showCodeEditor || !cmHostRef.current) return

    if (pendingSyncTimerRef.current) {
      clearTimeout(pendingSyncTimerRef.current)
      pendingSyncTimerRef.current = null
    }
    hasPendingSyncRef.current = false
    lastEmittedValueRef.current = contentRef.current

    const initialLangExt =
      langKey && langKey !== 'markdown'
        ? getStreamLanguageExtension(langKey) ?? []
        : []

    const initialGutter = buildCodeGitGutter(
      gitDiff.active ? gitDiff.lineMarks : [],
      gitDiff.active ? gitDiff.deletedAfter : new Map()
    )

    const view = new EditorView({
      parent: cmHostRef.current,
      state: EditorState.create({
        doc: contentRef.current,
        extensions: [
          // 依赖 CM6 原生 maxLineNumber spacer 按文档总行数自适应宽度，滚动时不重测、不抖动
          lineNumbers(),
          gitGutterCompartment.of(initialGutter),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          languageCompartment.of(initialLangExt),
          codeThemeCompartment.of([
            syntaxHighlighting(
              readerThemeModeRef.current === 'dark' ? darkCodeHighlight : lightCodeHighlight
            ),
            buildCodeEditorTheme(isEditableRef.current, readerThemeModeRef.current)
          ]),
          readOnlyCompartment.of(EditorState.readOnly.of(!isEditableRef.current)),
          keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
          EditorState.tabSize.of(4),
          placeholder('输入或粘贴代码...'),
          EditorView.contentAttributes.of({
            'aria-label': '代码编辑器',
            spellcheck: 'false',
            autocorrect: 'off',
            autocapitalize: 'off'
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            if (update.transactions.some((tr) => tr.annotation(externalChange))) return
            if (!hasPendingSyncRef.current) {
              hasPendingSyncRef.current = true
              wbStoreApi.getState().markSourcePendingSync()
            }
            if (pendingSyncTimerRef.current) {
              clearTimeout(pendingSyncTimerRef.current)
            }
            pendingSyncTimerRef.current = setTimeout(() => {
              pendingSyncTimerRef.current = null
              flushSyncRef.current()
            }, CODE_SYNC_DEBOUNCE_MS)
          }),
          EditorView.domEventHandlers({
            scroll: (_event, cmView) => {
              if (activeFilePath) {
                rememberEditorScroll(workspacePath, activeFilePath, 'source', cmView.scrollDOM.scrollTop)
              }
            }
          })
        ]
      })
    })
    cmViewRef.current = view

    let disposed = false
    if (langKey === 'markdown') {
      void import('@codemirror/lang-markdown').then(({ markdown, markdownLanguage }) => {
        if (disposed || cmViewRef.current !== view) return
        view.dispatch({
          effects: languageCompartment.reconfigure(
            markdown({ base: markdownLanguage, completeHTMLTags: false, pasteURLAsLink: false })
          )
        })
      })
    }

    return () => {
      disposed = true
      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
        pendingSyncTimerRef.current = null
      }
      hasPendingSyncRef.current = false
      cmViewRef.current = null
      view.destroy()
    }
  }, [activeFilePath, showCodeEditor, langKey, workspacePath])

  useEffect(() => {
    const view = cmViewRef.current
    if (!view) return
    if (!isEditable) {
      flushSyncRef.current()
    }
    view.dispatch({
      effects: [
        readOnlyCompartment.reconfigure(EditorState.readOnly.of(!isEditable)),
        codeThemeCompartment.reconfigure([
          syntaxHighlighting(
            readerTheme.mode === 'dark' ? darkCodeHighlight : lightCodeHighlight
          ),
          buildCodeEditorTheme(isEditable, readerTheme.mode)
        ])
      ]
    })
  }, [isEditable, readerTheme.mode])

  useEffect(() => {
    const view = cmViewRef.current
    if (!view) return
    const ext = buildCodeGitGutter(
      gitDiff.active ? gitDiff.lineMarks : [],
      gitDiff.active ? gitDiff.deletedAfter : new Map()
    )
    view.dispatch({
      effects: gitGutterCompartment.reconfigure(ext)
    })
  }, [gitDiff])

  // 外部内容变化（重读磁盘、查找替换、Git 撤回等）同步进 CM6，跳过自身防抖回写
  useEffect(() => {
    const view = cmViewRef.current
    if (!view) return
    if (!hasPendingSyncRef.current && activeFileContent === lastEmittedValueRef.current) {
      return
    }
    if (view.state.doc.toString() === activeFileContent) {
      lastEmittedValueRef.current = activeFileContent
      return
    }
    if (pendingSyncTimerRef.current) {
      clearTimeout(pendingSyncTimerRef.current)
      pendingSyncTimerRef.current = null
    }
    hasPendingSyncRef.current = false
    lastEmittedValueRef.current = activeFileContent
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: activeFileContent },
      annotations: [externalChange.of(true), isolateHistory.of('full')]
    })
  }, [activeFileContent])

  useLayoutEffect(() => {
    const view = cmViewRef.current
    if (!view || !activeFilePath || !showCodeEditor) return
    const saved = readEditorScroll(workspacePath, activeFilePath, 'source')
    view.scrollDOM.scrollTop = saved
    const rafId = requestAnimationFrame(() => {
      if (cmViewRef.current === view) {
        view.scrollDOM.scrollTop = saved
      }
    })
    return () => cancelAnimationFrame(rafId)
  }, [activeFilePath, workspacePath, showCodeEditor])

  const revealRangeInCodeMirror = useCallback((start: number, end: number): boolean => {
    const view = cmViewRef.current
    if (!view) return false
    const docLen = view.state.doc.length
    const anchor = Math.min(Math.max(0, start), docLen)
    const head = Math.min(Math.max(0, end), docLen)
    view.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(head, { y: 'center' })
    })
    view.focus()
    return true
  }, [])

  const finishLeaveRequest = useCallback((decision: HtmlEditLeaveDecision) => {
    const request = leaveRequestRef.current
    leaveRequestRef.current = null
    setLeaveDialogOpen(false)
    request?.resolve(decision)
  }, [])

  const requestLeaveVisualEdit = useCallback((): Promise<HtmlEditLeaveDecision> => {
    if (!visualDirtyRef.current && !visualEditorRef.current?.hasChanges()) {
      return Promise.resolve('saved')
    }
    if (leaveRequestRef.current) return leaveRequestRef.current.promise

    let resolve!: (decision: HtmlEditLeaveDecision) => void
    const promise = new Promise<HtmlEditLeaveDecision>((next) => {
      resolve = next
    })
    leaveRequestRef.current = { promise, resolve }
    setLeaveDialogOpen(true)
    return promise
  }, [])

  const handleVisualSave = useCallback(async (): Promise<boolean> => {
    if (saveStatus === 'saving') return false
    const result = await saveActiveFile()
    if (!result.saved) return false
    visualEditorRef.current?.markSaved()
    setVisualDirty(false)
    visualDirtyRef.current = false
    visualBaselineRef.current = wbStoreApi.getState().activeFileContent
    return true
  }, [saveActiveFile, saveStatus])

  const handleModeClick = useCallback(
    async (nextMode: 'render' | 'edit' | 'source' | 'table' | 'preview') => {
      if (nextMode === viewMode || saveStatus === 'saving' || leaveDialogOpen) return

      wbStoreApi.getState().flushActiveEditorSync()

      // 进入可视化编辑前先落盘源码改动，避免编辑的是旧磁盘版本。
      if (nextMode === 'edit') {
        if (!isHtmlFile || !activeFileUrl || activeFileReadOnly) return
        if (wbStoreApi.getState().isDirty) {
          const saved = await saveActiveFile()
          if (!saved.saved) return
        }
        visualBaselineRef.current = wbStoreApi.getState().activeFileContent
        setVisualDirty(false)
        visualDirtyRef.current = false
        setViewMode('edit')
        return
      }

      // 退出可视化编辑时保留未保存结果，由用户决定写回还是放弃。
      if (isVisualEditing) {
        const decision = await requestLeaveVisualEdit()
        if (decision === 'cancelled') return
      }
      setViewMode(nextMode)
    },
    [
      viewMode,
      saveStatus,
      isHtmlFile,
      activeFileUrl,
      activeFileOversized,
      isDirty,
      saveActiveFile,
      isVisualEditing,
      leaveDialogOpen,
      activeFileReadOnly,
      requestLeaveVisualEdit
    ]
  )

  const handleConfirmSaveAndLeave = useCallback(async () => {
    if (leaveBusy) return
    setLeaveBusy(true)
    const saved = await handleVisualSave()
    setLeaveBusy(false)
    // 保存失败/冲突时关闭确认框并留在编辑态，让用户看到状态栏里的处理入口。
    finishLeaveRequest(saved ? 'saved' : 'cancelled')
  }, [finishLeaveRequest, handleVisualSave, leaveBusy])

  const handleDiscardAndLeave = useCallback(() => {
    discardActiveFileChanges(visualBaselineRef.current ?? undefined)
    setVisualDirty(false)
    visualDirtyRef.current = false
    // 目标文件/工作区切换若失败，仍留在编辑态时必须重建 iframe，避免画布继续显示已放弃的改动。
    setEditSession((value) => value + 1)
    finishLeaveRequest('discarded')
  }, [discardActiveFileChanges, finishLeaveRequest])

  const handleCancelLeave = useCallback(() => {
    if (leaveBusy) return
    finishLeaveRequest('cancelled')
  }, [finishLeaveRequest, leaveBusy])

  const workspacePathForReveal = useWorkbenchStore((s) => s.workspacePath)
  const pendingReveal = useAnnotationStore((s) => s.pendingReveal)
  useEffect(() => {
    if (!pendingReveal || !isHtmlFile || viewMode === 'render') return
    if (
      pendingReveal.workspaceRoot !== workspacePathForReveal ||
      pendingReveal.relativePath !== activeFilePath
    ) {
      return
    }
    void handleModeClick('render')
  }, [activeFilePath, handleModeClick, isHtmlFile, pendingReveal, viewMode, workspacePathForReveal])

  const handleVisualDirtyChange = useCallback((dirty: boolean) => {
    visualDirtyRef.current = dirty
    setVisualDirty(dirty)
  }, [])

  // 文件树、搜索、链接与工作区切换都在 store 内统一走这个确认入口。
  useEffect(() => {
    if (!isVisualEditing) return
    setHtmlEditLeaveGuard(requestLeaveVisualEdit)
    return () => setHtmlEditLeaveGuard(null)
  }, [isVisualEditing, requestLeaveVisualEdit, setHtmlEditLeaveGuard])

  useEffect(() => {
    return () => {
      const request = leaveRequestRef.current
      leaveRequestRef.current = null
      request?.resolve('cancelled')
    }
  }, [])

  const handlePreviewZoomStep = useCallback((direction: -1 | 1) => {
    setPreviewZoom((current) => stepHtmlZoom(current, direction))
  }, [])

  const handlePreviewZoomReset = useCallback(() => {
    setPreviewZoom(1)
  }, [])

  // Ctrl+S 保存；Ctrl+F/H 在可视化编辑态不打开代码查找条；HTML 渲染态支持 Ctrl+加减/0 缩放
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!isActive || leaveDialogOpen) return
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 's') {
        e.preventDefault()
        if (isVisualEditing) {
          if (visualDirty || visualEditorRef.current?.hasChanges()) void handleVisualSave()
        } else {
          wbStoreApi.getState().flushActiveEditorSync()
          void saveActiveFile()
        }
      } else if (
        (k === 'f' || k === 'h') &&
        !isVisualEditing &&
        !(isCsvFile && viewMode === 'table') &&
        !(isDrawioFile && viewMode === 'preview')
      ) {
        e.preventDefault()
        wbStoreApi.getState().flushActiveEditorSync()
        setFindReplaceFocus(k === 'h')
        setFindOpen(true)
      } else if (isHtmlFile && viewMode === 'render') {
        const target = e.target as HTMLElement | null
        const inEditable =
          !!target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
        if (inEditable) return
        if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') {
          e.preventDefault()
          handlePreviewZoomStep(1)
        } else if (e.key === '-' || e.key === '–' || e.code === 'NumpadSubtract') {
          e.preventDefault()
          handlePreviewZoomStep(-1)
        } else if (e.key === '0' || e.code === 'Numpad0') {
          e.preventDefault()
          handlePreviewZoomReset()
        }
      }
    },
    [
      handlePreviewZoomReset,
      handlePreviewZoomStep,
      handleVisualSave,
      isActive,
      isCsvFile,
      isDrawioFile,
      isHtmlFile,
      isVisualEditing,
      leaveDialogOpen,
      saveActiveFile,
      viewMode,
      visualDirty
    ]
  )

  useEffect(() => {
    setFindOpen(false)
  }, [activeFilePath])

  useEffect(() => {
    if (!isActive) return
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown, isActive])

  const handleCopy = async () => {
    try {
      let text = activeFileContent
      if (isVisualEditing) {
        text = (await visualEditorRef.current?.serializeCurrent()) ?? activeFileContent
      } else if (showCodeEditor && cmViewRef.current) {
        text = cmViewRef.current.state.doc.toString()
      }
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      console.error('Failed to copy code:', err)
    }
  }

  // 浅色 chrome 的样式切换（CSV 表格态与 drawio 预览态激活）：分段控件、按钮、文字色三族，
  // 与 xlsx 预览的浅色惯例（bg-black/5 hover、text-text-primary/secondary）对齐。
  const headerLight = readerTheme.mode === 'light'
  const iconBtnClass = headerLight
    ? 'w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 text-text-secondary hover:text-text-primary transition-colors'
    : 'w-8 h-8 flex items-center justify-center rounded-md hover:bg-white/10 text-[#D4D4D4] hover:text-white transition-colors'
  const headerActionClass = iconBtnClass
  const segmentedTrackClass = headerLight
    ? 'flex items-center p-0.5 bg-black/[0.05] rounded-lg border border-black/10'
    : 'flex items-center p-0.5 bg-[#181818] rounded-lg border border-white/10'
  const viewActiveClass = headerLight
    ? 'bg-white text-text-primary font-medium shadow-sm'
    : 'bg-[#323232] text-white font-medium'
  const viewIdleClass = headerLight
    ? 'text-text-secondary hover:text-text-primary'
    : 'text-[#a3a3a3] hover:text-[#e5e5e5]'

  return (
    <div
      className="reader-canvas-surface flex-1 h-full flex flex-col overflow-hidden select-text text-text-primary"
    >
      <PreviewHeader
        theme={headerLight ? 'light' : 'dark'}
        compact
        left={
          <>
            <AppIcon
              name={isDrawioFile ? 'diagram_flow_vertical' : 'code'}
              size={19}
              className={isDrawioFile ? 'text-[#F08705]' : 'text-amber-400'}
            />
            <span
              className={`font-mono text-body truncate ${
                headerLight
                  ? 'text-text-primary'
                  : 'text-[#e5e5e5]'
              }`}
              title={activeFilePath || ''}
            >
              {activeFilePath}
            </span>
            {/* HTML 渲染/可视化编辑态保留顶栏状态提示，不做行级 DOM 映射 */}
            {isHtmlFile && viewMode !== 'source' && fileGitChange && !fileGitChange.untracked && (
              <span
                className="ml-1 px-1.5 py-0.5 rounded-full text-tiny font-semibold bg-white/10 text-sky-300 border border-white/15 select-none shrink-0"
                title="切换至源码模式查看具体修改行"
              >
                {fileGitChange.staged === 'added' ? 'A' : fileGitChange.conflicted ? '!' : 'M'}
              </span>
            )}
          </>
        }
        right={
          <>
            {isHtmlFile && viewMode === 'render' && (
              <>
                <PreviewZoomControls
                  theme="dark"
                  zoom={previewZoom}
                  minZoom={HTML_ZOOM_MIN}
                  maxZoom={HTML_ZOOM_MAX}
                  onZoomOut={() => handlePreviewZoomStep(-1)}
                  onZoomIn={() => handlePreviewZoomStep(1)}
                  onReset={handlePreviewZoomReset}
                  zoomOutTitle={isMacPlatform() ? `缩小 (${modShortcutLabel('-')})` : '缩小 (Ctrl+滚轮 / Ctrl+-)'}
                  zoomInTitle={isMacPlatform() ? `放大 (${modShortcutLabel('=')})` : '放大 (Ctrl+滚轮 / Ctrl+=)'}
                  resetTitle={`恢复到 100% (${modShortcutLabel('0')})`}
                />
                {/* HTML 渲染预览：重新加载 iframe，获取外部修改后的磁盘版本 */}
                <button
                  type="button"
                  onClick={() => setPreviewReloadKey((k) => k + 1)}
                  className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-white/10 text-[#D4D4D4] hover:text-white transition-colors"
                  title="刷新渲染预览"
                >
                  <AppIcon name="refresh" size={19} />
                </button>
                <div className="h-4 w-px bg-white/10" />
              </>
            )}
            {isVisualEditing && (
              <>
                {/* 撤销/重做：与 Markdown 编辑一致放在编辑操作组前导位置，
                    实际执行在 iframe 编辑运行时内，状态经 postMessage 同步。 */}
                <button
                  type="button"
                  disabled={!visualHistory.canUndo || saveStatus === 'saving'}
                  onClick={() => visualEditorRef.current?.requestHistory('undo')}
                  className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-white/10 text-[#D4D4D4] hover:text-white transition-colors disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
                  title={`撤销 (${undoShortcutLabel()})`}
                  aria-label="撤销"
                >
                  <AppIcon name="undo" size={19} />
                </button>
                <button
                  type="button"
                  disabled={!visualHistory.canRedo || saveStatus === 'saving'}
                  onClick={() => visualEditorRef.current?.requestHistory('redo')}
                  className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-white/10 text-[#D4D4D4] hover:text-white transition-colors disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
                  title={`重做 (${redoShortcutLabel()})`}
                  aria-label="重做"
                >
                  <AppIcon name="redo" size={19} />
                </button>
                <div className="h-4 w-px bg-white/10" />
              </>
            )}
            {isVisualEditing && (
              <button
                type="button"
                disabled={!visualDirty || saveStatus === 'saving'}
                onClick={() => void handleVisualSave()}
                className="h-7 px-2.5 flex items-center gap-1 rounded-md bg-primary-fill text-white text-label font-medium transition-colors hover:bg-primary-fill/90 disabled:cursor-default disabled:opacity-40"
                title={`保存到原文件 (${modShortcutLabel('s')})`}
              >
                <AppIcon
                  name={saveStatus === 'saving' ? 'progress_activity' : 'save'}
                  size={16}
                  className={saveStatus === 'saving' ? 'animate-spin' : ''}
                />
                <span>保存</span>
              </button>
            )}

            {/* 模式切换：HTML 为 渲染/编辑/源码；CSV 为 表格/源码；其他代码为 查看/编辑 */}
            {/* 脚本运行/终止：重跑幂等（旧会话被杀后原位替换标签）；
                终止即杀 PTY 进程树，标签保留输出留档 */}
            {scriptRunnable && (
              <>
                <button
                  type="button"
                  disabled={scriptLaunching}
                  onClick={() => {
                    if (!activeFilePath) return
                    if (scriptRunning) {
                      stopScriptFile(activeFilePath)
                    } else {
                      void runScriptFile(activeFilePath)
                    }
                  }}
                  className={`${iconBtnClass} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent ${
                    scriptRunning ? 'text-rose-500 hover:text-rose-400' : 'text-emerald-500 hover:text-emerald-400'
                  }`}
                  title={
                    scriptLaunching
                      ? '正在启动…'
                      : scriptRunning
                        ? '终止运行'
                        : '在终端中运行'
                  }
                  aria-label={scriptRunning ? '终止运行' : '在终端中运行'}
                >
                  <AppIcon
                    name={scriptLaunching ? 'progress_activity' : scriptRunning ? 'stop' : 'play_arrow'}
                    size={19}
                    className={scriptLaunching ? 'animate-spin' : ''}
                  />
                </button>
                <div className={`h-4 w-px ${headerLight ? 'bg-black/10' : 'bg-white/10'}`} />
              </>
            )}
            {isDrawioFile && viewMode === 'preview' && (
              <>
                {/* 编辑即预览：没有独立的编辑态开关，撤销/重做（快照级）与导出始终可用。
                    撤销执行后编辑器画布经 load 动作同步回灌，跨文件切换后仍可找回改动。 */}
                <button
                  type="button"
                  disabled={!drawioHistory.canUndo}
                  onClick={() => drawioPreviewRef.current?.revertHistory('undo')}
                  className={`${iconBtnClass} disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent`}
                  title="撤销图表改动"
                  aria-label="撤销图表改动"
                >
                  <AppIcon name="undo" size={19} />
                </button>
                <button
                  type="button"
                  disabled={!drawioHistory.canRedo}
                  onClick={() => drawioPreviewRef.current?.revertHistory('redo')}
                  className={`${iconBtnClass} disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent`}
                  title="重做图表改动"
                  aria-label="重做图表改动"
                >
                  <AppIcon name="redo" size={19} />
                </button>
                <div className={`h-4 w-px ${headerLight ? 'bg-black/10' : 'bg-white/10'}`} />
                <div ref={drawioExportRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setDrawioExportOpen((open) => !open)}
                    disabled={drawioExporting !== null}
                    className={`${iconBtnClass} disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent`}
                    title="导出图表"
                    aria-label="导出图表"
                    aria-haspopup="menu"
                    aria-expanded={drawioExportOpen}
                  >
                    <AppIcon
                      name={drawioExporting ? 'progress_activity' : 'download'}
                      size={19}
                      className={drawioExporting ? 'animate-spin' : ''}
                    />
                  </button>
                  {drawioExportOpen && (
                    <div
                      role="menu"
                      className="liquid-glass-menu absolute right-0 top-full z-dropdown mt-1 min-w-[132px] rounded-xl py-1.5 text-body text-text-primary"
                    >
                      {(Object.keys(DRAWIO_EXPORT_FORMATS) as DrawioExportFormat[]).map((format) => (
                        <button
                          key={format}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setDrawioExportOpen(false)
                            void drawioPreviewRef.current?.exportAs(format)
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                        >
                          <AppIcon
                            name={DRAWIO_EXPORT_FORMAT_ICONS[format]}
                            size={16}
                            className="shrink-0 text-text-secondary"
                          />
                          {format.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className={`h-4 w-px ${headerLight ? 'bg-black/10' : 'bg-white/10'}`} />
              </>
            )}
            <div className={segmentedTrackClass}>
              {isDrawioFile ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleModeClick('preview')}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      viewMode === 'preview' ? viewActiveClass : viewIdleClass
                    }`}
                    title="draw.io 图表（可直接编辑）"
                  >
                    图表
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleModeClick('source')}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      viewMode === 'source'
                        ? 'bg-blue-600 text-white font-medium'
                        : viewIdleClass
                    }`}
                    title={`源码编辑模式（${modShortcutLabel('s')} 保存）`}
                  >
                    源码
                  </button>
                </>
              ) : isHtmlFile ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleModeClick('render')}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      viewMode === 'render'
                        ? viewActiveClass
                        : viewIdleClass
                    }`}
                    title="浏览器渲染预览（磁盘已保存版本）"
                  >
                    渲染
                  </button>
                  <button
                    type="button"
                    disabled={!activeFileUrl || activeFileReadOnly || saveStatus === 'saving'}
                    onClick={() => void handleModeClick('edit')}
                    className={`px-2 py-0.5 rounded text-body transition-colors disabled:cursor-default disabled:opacity-40 ${
                      viewMode === 'edit'
                        ? 'bg-primary-fill text-white font-medium'
                        : viewIdleClass
                    }`}
                    title={
                      activeFileReadOnly
                        ? '只读模式，无法启用可视化编辑'
                        : !activeFileUrl
                          ? '文件超过 50MB，无法启用可视化编辑'
                          : '直接在渲染结果上修改文字与结构'
                    }
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleModeClick('source')}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      viewMode === 'source'
                        ? 'bg-blue-600 text-white font-medium'
                        : viewIdleClass
                    }`}
                    title={`源码编辑模式（${modShortcutLabel('s')} 保存）`}
                  >
                    源码
                  </button>
                </>
              ) : (
                <>
                  {isCsvFile ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleModeClick('table')}
                        className={`px-2 py-0.5 rounded text-body transition-colors ${
                          viewMode === 'table'
                            ? viewActiveClass
                            : viewIdleClass
                        }`}
                        title="结构化表格视图"
                      >
                        表格
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleModeClick('source')}
                        className={`px-2 py-0.5 rounded text-body transition-colors ${
                          viewMode === 'source'
                            ? 'bg-blue-600 text-white font-medium'
                            : viewIdleClass
                        }`}
                        title={`源码编辑模式（${modShortcutLabel('s')} 保存）`}
                      >
                        源码
                      </button>
                    </>
                  ) : (
                    <>
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      !isEditing
                        ? viewActiveClass
                        : viewIdleClass
                    }`}
                    title="只读代码高亮视图"
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditing(true)}
                    className={`px-2 py-0.5 rounded text-body transition-colors ${
                      isEditing
                        ? 'bg-blue-600 text-white font-medium'
                        : viewIdleClass
                    }`}
                    title="代码编辑模式 (可保存)"
                  >
                    编辑
                  </button>
                    </>
                  )}
                </>
              )}
            </div>

            <button
              type="button"
              disabled={activeFileOversized && !isVisualEditing}
              onClick={() => void handleCopy()}
              className={`${headerActionClass} disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent`}
              title={
                activeFileOversized && !isVisualEditing
                  ? '文件超出 5MB 源码加载上限，无法直接复制源码'
                  : '复制代码全文'
              }
            >
              <AppIcon name={copied ? 'check' : 'content_copy'} size={19} />
            </button>

            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
              className={headerActionClass}
              title="在系统默认编辑器中打开 (如 VSCode)"
            >
              <AppIcon name="open_in_new" size={19} />
            </button>

            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void revealFile(activeFilePath)
              }}
              className={headerActionClass}
              title="在资源管理器中显示"
            >
              <AppIcon name="folder_open" size={19} />
            </button>
          </>
        }
      />

      <div className="flex-1 flex overflow-hidden relative">
        {isDrawioFile && viewMode === 'preview' ? (
          <WorkbenchDrawioPreview
            ref={drawioPreviewRef}
            filePath={activeFilePath || ''}
            content={activeFileContent}
            isActive={isActive}
            workspacePath={workspacePath || ''}
            theme={readerTheme.mode}
            onScaleChange={setPreviewZoom}
            onExportingChange={setDrawioExporting}
            onHistoryChange={setDrawioHistory}
          />
        ) : isHtmlFile && viewMode === 'render' ? (
          /* HTML 浏览器渲染预览：走 workbench-file:// 白名单协议，
             sandbox 允许脚本执行但禁止弹窗/顶层导航/同源特权访问；
             标注高亮与评论卡在宿主层叠加，不占用正文宽度。 */
          <ReaderCanvasProvider theme={{ mode: 'light', surface: 'paper' }}>
            <div
              className="reader-canvas-surface flex-1 h-full relative"
              data-reader-scope=""
              data-reader-theme="light"
              data-reader-canvas="paper"
            >
            {activeFileUrl ? (
              <WorkbenchHtmlAnnotationPreview
                key={`${activeFilePath}-${activeFileUrl}-${previewReloadKey}`}
                filePath={activeFilePath || ''}
                fileUrl={activeFileUrl}
                zoom={previewZoom}
                onZoomStep={handlePreviewZoomStep}
                onZoomReset={handlePreviewZoomReset}
              />
            ) : activeFileOversized ? (
              <PreviewFallbackState
                theme="light"
                icon={
                  <div className="w-16 h-16 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-400 mb-4">
                    <AppIcon name="code" size={24} />
                  </div>
                }
                title="HTML 文件超出渲染上限"
                description={
                  <>
                    当前文件大小为 <span className="font-semibold text-slate-200">{formattedSize}</span>，超出工作台 50MB HTML 预览与可视化编辑保护上限。建议在本地系统默认浏览器或编辑器中打开查看。
                  </>
                }
                actionLabel="在系统编辑器中打开"
                onAction={() => {
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
              />
            ) : (
              <div className="reader-canvas-surface w-full h-full flex flex-col items-center justify-center p-8 text-center text-text-secondary">
                <AppIcon name="error" size={24} className="mb-3" />
                <p className="text-body">未能生成预览地址</p>
              </div>
            )}
            {isDirty && (
              <div className="absolute top-3 right-3 z-10 px-2.5 py-1 rounded-lg border border-amber-500/25 bg-white/90 dark:bg-amber-950/80 reader-dark:bg-amber-950/80 text-label text-amber-700 dark:text-amber-300 reader-dark:text-amber-300 shadow-sm backdrop-blur-sm select-none">
                预览为磁盘已保存版本，有未保存修改
              </div>
            )}
            </div>
          </ReaderCanvasProvider>
        ) : isVisualEditing && activeFileUrl ? (
          <WorkbenchHtmlVisualEditor
            key={`${activeFilePath || 'html-visual-editor'}-${activeFileUrl}-${editSession}`}
            ref={visualEditorRef}
            filePath={activeFilePath || ''}
            fileUrl={activeFileUrl}
            onDirtyChange={handleVisualDirtyChange}
            onHistoryStateChange={setVisualHistory}
            onRequestSave={() => {
              if (visualEditorRef.current?.hasChanges()) void handleVisualSave()
            }}
          />
        ) : isCsvFile && viewMode === 'table' ? (
          /* CSV 表格预览：activeFileContent 已是 debounce 同步后的最新文本；
             切换瞬间 handleModeClick 先 flush 掉 pending 同步，网格即用户当下编辑态 */
          <CsvTableView key={activeFilePath || 'csv'} isActive={isActive} editable={csvTableEditable} hostRef={csvGridHostRef} />
        ) : activeFileOversized ? (
          <PreviewFallbackState
            theme="dark"
            icon={
              <div className="w-16 h-16 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-400 mb-4">
                <AppIcon name="code" size={24} />
              </div>
            }
            title="代码文件超出直接加载上限"
            description={
              isHtmlFile && activeFileUrl ? (
                <>
                  当前文件大小为 <span className="font-semibold text-slate-200">{formattedSize}</span>，超出工作台 5MB 源码直读保护上限。可在顶部切换至「渲染」或「编辑」模式预览与修改，或使用本地系统默认编辑器查看源码。
                </>
              ) : (
                <>
                  当前文件大小为 <span className="font-semibold text-slate-200">{formattedSize}</span>，超出工作台 5MB 文本直接加载与渲染保护上限。建议在本地系统默认关联的代码编辑器（如 VSCode）中全速打开查看。
                </>
              )
            }
            actionLabel="在系统编辑器中打开"
            onAction={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
          />
        ) : (
          <div
            ref={cmHostRef}
            className="flex-1 h-full overflow-hidden"
          />
        )}

        {/* 编辑器内查找替换（Ctrl+F / Ctrl+H）；只读/渲染预览下禁用替换 */}
        <WorkbenchFindReplaceBar
          open={
            findOpen &&
            !activeFileOversized &&
            !isVisualEditing &&
            !(isCsvFile && viewMode === 'table') &&
            !(isDrawioFile && viewMode === 'preview')
          }
          replaceFocus={findReplaceFocus}
          onClose={() => setFindOpen(false)}
          canReplace={isEditable && !(isHtmlFile && viewMode === 'render')}
          onRevealMatch={
            showCodeEditor
              ? (start, end) => revealRangeInCodeMirror(start, end)
              : undefined
          }
        />
      </div>

      {leaveDialogOpen && (
        <WorkbenchHtmlEditLeaveDialog
          busy={leaveBusy}
          onSave={() => void handleConfirmSaveAndLeave()}
          onDiscard={handleDiscardAndLeave}
          onCancel={handleCancelLeave}
        />
      )}
    </div>
  )
}
