/**
 * Word 式紧凑工具栏（DESIGN.md token 体系，单行高密度，非 Office ribbon）。
 *
 * 分组（对齐 Word 常用操作集）：
 *   撤销/重做 | 字体族 字号 | 粗 斜 下划线 删除线 | 颜色 高亮 | 对齐×4 | 行距 | 缩进± | 列表（禁用态）
 * 段落格式操作（对齐/缩进/行距）走 rawPPr 合并语义（patchFormat → worker mergePPrFormat）。
 * 列表按钮 v1 不提供"新建列表"（需新建 numId，引擎链未验证）：非列表段落禁用。
 *
 * 折叠光标处的字符格式（字体/字号/颜色/高亮）：拆分哨兵机制——
 * 在光标处切分原 run 并插入继承其载荷的空哨兵节点，补丁落在哨兵上，
 * 用户随后键入的字符落入哨兵即带格式；光标前的既有字符永远不被触碰。
 * 未键入就离开时哨兵是零文本 run，保存链 mergeRuns 丢弃，不产生空 <w:r> 噪声。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  $createTextNode,
  $getSelection,
  $isRangeSelection,
  $isTabNode,
  $isLineBreakNode,
  $isTextNode,
  FORMAT_TEXT_COMMAND,
  type LexicalEditor,
  type TextNode
} from 'lexical'
import {
  $isDocxParagraphNode,
  $patchRunData,
  $getRunPayload,
  $setRunPayload,
  type DocxParagraphNode
} from './docxNodes'
import { runStyleOf } from './docxBlockMapping'
import type { DocxSelectionSnapshot } from './DocxBehaviorPlugin'
import { AppIcon } from '../../icons/AppIcon'

const FORMAT_BOLD = 1
const FORMAT_ITALIC = 2
const FORMAT_STRIKETHROUGH = 4
const FORMAT_UNDERLINE = 8

const FONT_FAMILIES = [
  { label: '宋体', value: '宋体' },
  { label: '微软雅黑', value: '微软雅黑' },
  { label: '黑体', value: '黑体' },
  { label: '仿宋', value: '仿宋' },
  { label: '楷体', value: '楷体' },
  { label: 'Times New Roman', value: 'Times New Roman' },
  { label: 'Arial', value: 'Arial' },
  { label: 'Calibri', value: 'Calibri' },
  { label: 'Georgia', value: 'Georgia' },
  { label: 'Courier New', value: 'Courier New' }
]

const FONT_SIZES_PT = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]

const TEXT_COLORS = [
  { label: '自动', value: null },
  { label: '黑', value: '000000' },
  { label: '灰', value: '808080' },
  { label: '红', value: 'FF0000' },
  { label: '橙', value: 'ED7D31' },
  { label: '黄', value: 'FFC000' },
  { label: '绿', value: '00B050' },
  { label: '蓝', value: '0070C0' },
  { label: '紫', value: '7030A0' }
]

const HIGHLIGHTS = [
  { label: '无', value: null },
  { label: '黄', value: 'yellow' },
  { label: '绿', value: 'green' },
  { label: '青', value: 'cyan' },
  { label: '粉', value: 'magenta' },
  { label: '红', value: 'red' },
  { label: '蓝', value: 'blue' }
]

const LINE_SPACINGS = [
  { label: '单倍', value: 1 },
  { label: '1.15', value: 1.15 },
  { label: '1.5', value: 1.5 },
  { label: '2', value: 2 },
  { label: '2.5', value: 2.5 },
  { label: '3', value: 3 }
]

const INDENT_STEP_TWIPS = 720

interface ToolbarProps {
  editor: LexicalEditor
  snapshot: DocxSelectionSnapshot | null
  onUndo: () => void
  onRedo: () => void
}

/** 折叠光标处的 run 补丁：哨兵机制（补丁只作用于之后键入的字符） */
function armSentinelAtCaret(patch: Record<string, unknown>): void {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return
  const anchorNode = selection.anchor.getNode()
  // 空段落的光标锚在段落元素上：直接布哨兵为首个子节点（空段不再有占位文本节点）
  if ($isDocxParagraphNode(anchorNode) && anchorNode.getChildrenSize() === 0) {
    const sentinel = $createTextNode('')
    $setRunPayload(sentinel, { runRef: -1, data: {} })
    $patchRunData(sentinel, patch)
    sentinel.setStyle(runStyleOf($getRunPayload(sentinel).data ?? null))
    anchorNode.append(sentinel)
    sentinel.select(0, 0)
    return
  }
  // tab/换行节点是原子不可拆分，放弃布哨兵（用户可选中再设）
  if (!$isTextNode(anchorNode) || $isTabNode(anchorNode) || $isLineBreakNode(anchorNode)) return
  const caretNode = anchorNode as TextNode
  const textLen = caretNode.getTextContentSize()
  const caretOffset = selection.anchor.type === 'text' ? selection.anchor.offset : textLen
  const sourcePayload = $getRunPayload(caretNode)
  const inheritedData = sourcePayload.data ? { ...sourcePayload.data } : null

  const para = caretNode.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined
  const onlyChildEmpty =
    para &&
    para.getChildrenSize() === 1 &&
    para.getFirstChild() === caretNode &&
    textLen === 0

  let sentinel: TextNode
  if (onlyChildEmpty) {
    // 空段落唯一占位节点本身就是哨兵位
    sentinel = caretNode
  } else {
    sentinel = $createTextNode('')
    if (inheritedData) {
      $setRunPayload(sentinel, { runRef: sourcePayload.runRef, data: inheritedData })
    }
    if (caretOffset === 0) {
      caretNode.insertBefore(sentinel)
    } else if (caretOffset >= textLen) {
      caretNode.insertAfter(sentinel)
    } else {
      const parts = caretNode.splitText(caretOffset)
      const trailing = parts[parts.length - 1]
      trailing.insertBefore(sentinel)
    }
  }
  if (!inheritedData) {
    $setRunPayload(sentinel, { runRef: sourcePayload.runRef, data: {} })
  }
  $patchRunData(sentinel, patch)
  sentinel.setStyle(runStyleOf($getRunPayload(sentinel).data ?? null))
  sentinel.select(0, 0)
}

/** 对选区/光标应用 runData 补丁 */
function applyRunPatch(editor: LexicalEditor, patch: Record<string, unknown>): void {
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    if (selection.isCollapsed()) {
      armSentinelAtCaret(patch)
      return
    }
    const nodes = selection.extract().filter((node) => node.getType() === 'text' || node.getType() === 'tab')
    for (const node of nodes) {
      $patchRunData(node, patch)
      const payload = $getRunPayload(node)
      if ('setStyle' in node && typeof node.setStyle === 'function') {
        (node as { setStyle: (style: string) => void }).setStyle(runStyleOf(payload.data ?? null))
      }
    }
  })
}

/** 对选区覆盖的全部可编辑段落应用格式补丁（rawPPr 合并语义） */
function patchSelectedParagraphs(editor: LexicalEditor, patch: Record<string, unknown>): void {
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    const seen = new Set<string>()
    for (const node of selection.getNodes()) {
      const para = $isDocxParagraphNode(node)
        ? node
        : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)
      if (!para || seen.has(para.getKey())) continue
      seen.add(para.getKey())
      para.patchFormat(patch)
    }
  })
}

function readParagraphIndent(editor: LexicalEditor): { indentLeft: number; indentFirstLine: number } {
  let result = { indentLeft: 0, indentFirstLine: 0 }
  editor.getEditorState().read(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    for (const node of selection.getNodes()) {
      const para = $isDocxParagraphNode(node)
        ? node
        : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)
      if (!para) continue
      const meta = para.getMeta()
      const merged = { ...(meta.format ?? {}), ...(meta.formatPatch ?? {}) }
      result = {
        indentLeft: typeof merged.indentLeft === 'number' ? merged.indentLeft : 0,
        indentFirstLine: typeof merged.indentFirstLine === 'number' ? merged.indentFirstLine : 0
      }
      return
    }
  })
  return result
}

export function DocxToolbar({ editor, snapshot, onUndo, onRedo }: ToolbarProps): JSX.Element {
  const [openMenu, setOpenMenu] = useState<'font' | 'size' | 'color' | 'highlight' | 'spacing' | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!openMenu) return
    const onDown = (event: MouseEvent): void => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenMenu(null)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [openMenu])

  const applyBitFormat = useCallback(
    (bit: number) => {
      editor.dispatchCommand(
        FORMAT_TEXT_COMMAND,
        bit === FORMAT_BOLD ? 'bold' : bit === FORMAT_ITALIC ? 'italic' : bit === FORMAT_UNDERLINE ? 'underline' : 'strikethrough'
      )
    },
    [editor]
  )

  const applyFontFamily = useCallback(
    (value: string) => {
      applyRunPatch(editor, { font: value, fontAscii: value, eastAsiaFont: value })
      setOpenMenu(null)
    },
    [editor]
  )

  const applyFontSize = useCallback(
    (pt: number) => {
      applyRunPatch(editor, { sizeHalfPoints: Math.round(pt * 2) })
      setOpenMenu(null)
    },
    [editor]
  )

  const applyColor = useCallback(
    (value: string | null) => {
      applyRunPatch(editor, { color: value ?? 'auto' })
      setOpenMenu(null)
    },
    [editor]
  )

  const applyHighlight = useCallback(
    (value: string | null) => {
      applyRunPatch(editor, { highlight: value ?? 'none' })
      setOpenMenu(null)
    },
    [editor]
  )

  const applyAlign = useCallback(
    (align: 'left' | 'center' | 'right' | 'justify') => {
      patchSelectedParagraphs(editor, { align })
    },
    [editor]
  )

  const applyIndent = useCallback(
    (delta: number) => {
      const current = readParagraphIndent(editor)
      const next = Math.max(0, current.indentLeft + delta)
      patchSelectedParagraphs(editor, { indentLeft: next })
    },
    [editor]
  )

  const applyLineSpacing = useCallback(
    (multiple: number) => {
      patchSelectedParagraphs(editor, { lineSpacing: multiple, lineRule: 'auto' })
      setOpenMenu(null)
    },
    [editor]
  )

  const sizeLabel = snapshot?.fontSizePt != null ? String(snapshot.fontSizePt).replace(/\.0$/, '') : ''
  const fontLabel = snapshot?.fontFamily ?? ''

  return (
    <div
    ref={barRef}
    className="docx-toolbar"
    role="toolbar"
    aria-label="格式"
    onMouseDown={(event) => {
      // 工具栏控件不抢占编辑器焦点：选区丢失会让格式命令落空（Word ribbon 同语义）；
      // 下拉面板内的按钮依赖 click 触发，preventDefault 不影响 click 链路
      event.preventDefault()
    }}
  >
      <div className="docx-toolbar-group">
        <button type="button" className="docx-tool-btn" title="撤销 (Ctrl+Z)" onClick={onUndo}>
          <AppIcon name="undo" size={15} />
        </button>
        <button type="button" className="docx-tool-btn" title="重做 (Ctrl+Y)" onClick={onRedo}>
          <AppIcon name="redo" size={15} />
        </button>
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group docx-dropdown-wrap">
        <button
          type="button"
          className="docx-tool-select"
          title="字体"
          onClick={() => setOpenMenu(openMenu === 'font' ? null : 'font')}
        >
          <span className="docx-tool-select-label" style={{ fontFamily: fontLabel || undefined }}>{fontLabel || '字体'}</span>
          <AppIcon name="expand_more" size={13} />
        </button>
        {openMenu === 'font' && (
          <div className="docx-dropdown">
            {FONT_FAMILIES.map((font) => (
              <button
                key={font.value}
                type="button"
                className="docx-dropdown-item"
                style={{ fontFamily: font.value }}
                onClick={() => applyFontFamily(font.value)}
              >
                {font.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="docx-toolbar-group docx-dropdown-wrap">
        <button
          type="button"
          className="docx-tool-select docx-tool-select-narrow"
          title="字号"
          onClick={() => setOpenMenu(openMenu === 'size' ? null : 'size')}
        >
          <span className="docx-tool-select-label">{sizeLabel || '字号'}</span>
          <AppIcon name="expand_more" size={13} />
        </button>
        {openMenu === 'size' && (
          <div className="docx-dropdown docx-dropdown-scroll">
            {FONT_SIZES_PT.map((size) => (
              <button key={size} type="button" className="docx-dropdown-item" onClick={() => applyFontSize(size)}>
                {size}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group">
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.bold ? ' active' : ''}`}
          title="加粗 (Ctrl+B)"
          onClick={() => applyBitFormat(FORMAT_BOLD)}
        >
          <span className="docx-tool-glyph docx-glyph-bold">B</span>
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.italic ? ' active' : ''}`}
          title="倾斜 (Ctrl+I)"
          onClick={() => applyBitFormat(FORMAT_ITALIC)}
        >
          <span className="docx-tool-glyph docx-glyph-italic">I</span>
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.underline ? ' active' : ''}`}
          title="下划线 (Ctrl+U)"
          onClick={() => applyBitFormat(FORMAT_UNDERLINE)}
        >
          <span className="docx-tool-glyph docx-glyph-underline">U</span>
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.strike ? ' active' : ''}`}
          title="删除线"
          onClick={() => applyBitFormat(FORMAT_STRIKETHROUGH)}
        >
          <span className="docx-tool-glyph docx-glyph-strike">S</span>
        </button>
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group docx-dropdown-wrap">
        <button
          type="button"
          className="docx-tool-btn docx-tool-swatch"
          title="字体颜色"
          onClick={() => setOpenMenu(openMenu === 'color' ? null : 'color')}
        >
          <span className="docx-tool-glyph">A</span>
          <span
            className="docx-swatch-bar"
            style={{ backgroundColor: snapshot?.color && snapshot.color !== 'auto' ? `#${snapshot.color}` : '#000000' }}
          />
        </button>
        {openMenu === 'color' && (
          <div className="docx-dropdown">
            {TEXT_COLORS.map((color) => (
              <button
                key={color.label}
                type="button"
                className="docx-dropdown-item docx-dropdown-swatch"
                onClick={() => applyColor(color.value)}
              >
                <span
                  className="docx-swatch-dot"
                  style={{ backgroundColor: color.value ? `#${color.value}` : 'transparent' }}
                />
                {color.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="docx-toolbar-group docx-dropdown-wrap">
        <button
          type="button"
          className="docx-tool-btn"
          title="文本突出显示颜色"
          onClick={() => setOpenMenu(openMenu === 'highlight' ? null : 'highlight')}
        >
          <AppIcon name="ink_highlighter" size={15} />
        </button>
        {openMenu === 'highlight' && (
          <div className="docx-dropdown">
            {HIGHLIGHTS.map((item) => (
              <button
                key={item.label}
                type="button"
                className="docx-dropdown-item docx-dropdown-swatch"
                onClick={() => applyHighlight(item.value)}
              >
                <span className="docx-swatch-dot" style={{ backgroundColor: item.value ?? 'transparent' }} />
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group">
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.align === 'left' ? ' active' : ''}`}
          title="左对齐"
          onClick={() => applyAlign('left')}
        >
          <AppIcon name="format_align_left" size={15} />
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.align === 'center' ? ' active' : ''}`}
          title="居中"
          onClick={() => applyAlign('center')}
        >
          <AppIcon name="format_align_center" size={15} />
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.align === 'right' ? ' active' : ''}`}
          title="右对齐"
          onClick={() => applyAlign('right')}
        >
          <AppIcon name="format_align_right" size={15} />
        </button>
        <button
          type="button"
          className={`docx-tool-btn docx-tool-toggle${snapshot?.align === 'justify' ? ' active' : ''}`}
          title="两端对齐"
          onClick={() => applyAlign('justify')}
        >
          <AppIcon name="format_align_justify" size={15} />
        </button>
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group docx-dropdown-wrap">
        <button
          type="button"
          className="docx-tool-btn"
          title="行距"
          onClick={() => setOpenMenu(openMenu === 'spacing' ? null : 'spacing')}
        >
          <AppIcon name="unfold_more" size={15} />
        </button>
        {openMenu === 'spacing' && (
          <div className="docx-dropdown">
            {LINE_SPACINGS.map((item) => (
              <button key={item.label} type="button" className="docx-dropdown-item" onClick={() => applyLineSpacing(item.value)}>
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="docx-toolbar-group">
        <button type="button" className="docx-tool-btn" title="减少缩进" onClick={() => applyIndent(-INDENT_STEP_TWIPS)}>
          <AppIcon name="format_indent_decrease" size={15} />
        </button>
        <button type="button" className="docx-tool-btn" title="增加缩进" onClick={() => applyIndent(INDENT_STEP_TWIPS)}>
          <AppIcon name="format_indent_increase" size={15} />
        </button>
      </div>

      <div className="docx-toolbar-divider" />

      <div className="docx-toolbar-group">
        <button
          type="button"
          className={`docx-tool-btn${snapshot?.listKind === 'bullet' ? ' active' : ''}`}
          title={snapshot?.isList ? '项目符号（编辑中不支持新建列表）' : '项目符号（仅既有列表可编辑）'}
          disabled={!snapshot?.isList}
          onClick={() => undefined}
        >
          <AppIcon name="format_list_bulleted" size={15} />
        </button>
        <button
          type="button"
          className={`docx-tool-btn${snapshot?.listKind === 'ordered' ? ' active' : ''}`}
          title={snapshot?.isList ? '编号（编辑中不支持新建列表）' : '编号（仅既有列表可编辑）'}
          disabled={!snapshot?.isList}
          onClick={() => undefined}
        >
          <AppIcon name="format_list_numbered" size={15} />
        </button>
      </div>
    </div>
  )
}