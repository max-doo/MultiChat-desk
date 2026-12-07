/**
 * Workbench Markdown 工具栏。
 *
 * 要点：
 * - 渲染结构/类名/图标/下拉用法/右侧主题宽度与模式切换沿用既定视觉规格（视觉第一优先级）；
 * - 控件语义走门面：undo/redo、块类型转换（含 toggle 回原）、格式族 toggle 与回显、
 *   对齐、表格/水平线/图片插入、插入链接（`mc:link-edit` 弹层事件契约）；
 * - 门面未覆盖的三处内核贴边集中在 toolbarLogic.ts（headless 可测）：
 *   sup/sub styled inline 原子 toggle、脚注插入管线（选区 ref 原子 + 文末带内容定义块）、
 *   行内原子插入原语；
 * - WorkbenchModeToggle 占位并入本栏右侧（预览/源码切换 + 2MB 禁切守卫）。
 *
 * 已知限制：门面 insertBlocksAtCursor 无 includeHeaders 参数——表格插入无表头行；
 * 块级公式原位拆分插入（facade insertContentAt 语义），贴近光标直觉。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { AppIcon } from '../../../icons/AppIcon'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import WorkbenchDropDown, {
  WorkbenchDropDownItem,
  WorkbenchDropDownDivider
} from '../../WorkbenchDropDown'
import WorkbenchEquationEditor from '../../WorkbenchEquationEditor'
import WorkbenchFootnotePopover from '../../WorkbenchFootnotePopover'
import WorkbenchReaderThemePicker from '../../WorkbenchReaderThemePicker'
import { useSurfaceActive, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { WYSIWYG_HARD_LIMIT_BYTES } from '../largeDocument'
import { openMarkdownLinkEditor } from '../plugins/linkInteractions'
import { modShortcutLabel, redoShortcutLabel, undoShortcutLabel } from '../../../../utils/shortcutLabels'
import { collectFootnoteState, type FootnoteUsageSnapshot } from '../consumers/footnoteState'
import { createBlockElementResolver } from '../consumers/domResolver'
import { isKeyboardEventOwnedByEditor } from '../core/blockSelection'
import {
  decideBlockConversion,
  insertFootnoteAtSelection,
  isStyledInlineActive,
  mapBlockTypeInfo,
  toggleStyledInline,
  type FootnoteInsertMode,
  type ToolbarBlockType
} from './toolbarLogic'

const BLOCK_TYPE_LABELS: Record<ToolbarBlockType, string> = {
  paragraph: '正文段落',
  h1: '一级标题',
  h2: '二级标题',
  h3: '三级标题',
  h4: '四级标题',
  h5: '五级标题',
  h6: '六级标题',
  bullet: '无序列表',
  number: '有序列表',
  check: '待办清单',
  quote: '引用区块',
  callout: '高亮块',
  code: '代码区块'
}

const ELEMENT_FORMATS: { format: 'left' | 'center' | 'right' | 'justify'; icon: string; label: string }[] = [
  { format: 'left', icon: 'format_align_left', label: '左对齐' },
  { format: 'center', icon: 'format_align_center', label: '居中对齐' },
  { format: 'right', icon: 'format_align_right', label: '右对齐' },
  { format: 'justify', icon: 'format_align_justify', label: '两端对齐' }
]

interface Props {
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
}

export default function WorkbenchToolbar({ editor, facade }: Props): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const editorMode = useWorkbenchStore((s) => s.editorMode)
  const setEditorMode = useWorkbenchStore((s) => s.setEditorMode)
  const contentWidth = useWorkbenchStore((s) => s.contentWidth)
  const setContentWidth = useWorkbenchStore((s) => s.setContentWidth)
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const setMarkdownBackgroundTheme = useWorkbenchStore((s) => s.setMarkdownBackgroundTheme)
  const isDark = markdownBackgroundTheme === 'dark'
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const largeDocument = (activeFileSize ?? 0) > WYSIWYG_HARD_LIMIT_BYTES

  // 选区状态回显（工具栏回显子集）
  const [blockType, setBlockType] = useState<ToolbarBlockType>('paragraph')
  const [elementFormat, setElementFormat] = useState<'left' | 'center' | 'right' | 'justify'>('left')
  const [isLink, setIsLink] = useState(false)
  const [isBold, setIsBold] = useState(false)
  const [isItalic, setIsItalic] = useState(false)
  const [isUnderline, setIsUnderline] = useState(false)
  const [isStrikethrough, setIsStrikethrough] = useState(false)
  const [isHighlight, setIsHighlight] = useState(false)
  const [isCode, setIsCode] = useState(false)
  const [isSuperscript, setIsSuperscript] = useState(false)
  const [isSubscript, setIsSubscript] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [isEditable, setIsEditable] = useState(() => editor.isEditable)
  const equationButtonRef = useRef<HTMLSpanElement | null>(null)
  const footnoteButtonRef = useRef<HTMLButtonElement | null>(null)
  const [equationEditor, setEquationEditor] = useState<{
    anchorRect: DOMRect
    inline: boolean
  } | null>(null)
  const [footnoteEditor, setFootnoteEditor] = useState<{
    anchorRect: DOMRect
    snapshot: FootnoteUsageSnapshot
  } | null>(null)

  // resolver 跟随 editor/facade 身份换绑（文件切换即重建编辑器）——
  // useRef 一次性捕获会让链接编辑弹层锚定到首个编辑器已 detached 的 DOM。
  const resolver = useMemo(() => createBlockElementResolver(editor, facade), [editor, facade])
  useEffect(() => () => resolver.dispose(), [resolver])

  // 工具栏回显逻辑：随选区/文档变化刷新块类型 / 行内格式 / 链接 / 对齐 / 历史
  const updateToolbar = useCallback(() => {
    const typeInfo = facade.getBlockTypeInfo()
    const mapped = mapBlockTypeInfo(typeInfo)
    // 未识别的块类型保持前次回显（不重置）
    if (mapped) setBlockType(mapped)
    if (typeInfo) {
      setElementFormat(typeInfo.textAlignment ?? 'left')
    }

    const formats = facade.getInlineFormatState()
    setIsBold(formats.bold)
    setIsItalic(formats.italic)
    setIsUnderline(formats.underline)
    setIsStrikethrough(formats.strike)
    setIsHighlight(formats.highlight)
    setIsCode(formats.code)
    setIsSuperscript(isStyledInlineActive(editor, 'sup'))
    setIsSubscript(isStyledInlineActive(editor, 'sub'))

    setIsLink(facade.getActiveLink() !== null)
    setCanUndo(facade.canUndo())
    setCanRedo(facade.canRedo())
    setIsEditable(editor.isEditable)
  }, [editor, facade])

  useEffect(() => {
    updateToolbar()
    // facade.onSelectionChange 内部同时挂 selection 与 document 变化双通道
    const unsubSel = facade.onSelectionChange(() => updateToolbar())
    const unsubDoc = facade.onDocumentChange(() => updateToolbar())
    return () => {
      unsubSel()
      unsubDoc()
    }
  }, [facade, updateToolbar])

  // —— 段落格式：选中当前类型再次点击切回正文段落 ——
  const applyBlockTypeTarget = useCallback(
    (target: ToolbarBlockType) => {
      facade.applyBlockType(decideBlockConversion(blockType, target))
    },
    [blockType, facade]
  )

  const formatParagraph = useCallback(() => applyBlockTypeTarget('paragraph'), [applyBlockTypeTarget])
  const formatQuote = useCallback(() => applyBlockTypeTarget('quote'), [applyBlockTypeTarget])
  const formatCallout = useCallback(() => applyBlockTypeTarget('callout'), [applyBlockTypeTarget])
  const formatCodeBlock = useCallback(() => applyBlockTypeTarget('code'), [applyBlockTypeTarget])
  const formatBulletList = useCallback(() => applyBlockTypeTarget('bullet'), [applyBlockTypeTarget])
  const formatNumberedList = useCallback(() => applyBlockTypeTarget('number'), [applyBlockTypeTarget])
  const formatCheckList = useCallback(() => applyBlockTypeTarget('check'), [applyBlockTypeTarget])

  const applyFormat = useCallback(
    (format: 'bold' | 'italic' | 'underline' | 'strikethrough' | 'code' | 'highlight') => {
      facade.toggleInlineFormat(format === 'strikethrough' ? 'strike' : format)
    },
    [facade]
  )

  const applySuperscript = useCallback(() => {
    toggleStyledInline(editor, 'sup')
  }, [editor])
  const applySubscript = useCallback(() => {
    toggleStyledInline(editor, 'sub')
  }, [editor])

  // Ctrl+. 上标 / Ctrl+, 下标（对齐 Google Docs / Word 约定）。
  // 保活门控（2.5）：window 级无目标判别的快捷键在隐藏期仍会触发——
  // 上/下标直接改写编辑器文档，隐藏视图必须不注册。
  const surfaceActive = useSurfaceActive()
  useEffect(() => {
    if (!surfaceActive) return
    const handler = (e: KeyboardEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      if (e.altKey || e.isComposing) return
      if (!isKeyboardEventOwnedByEditor(editor, e)) return
      if (e.key === '.') {
        e.preventDefault()
        applySuperscript()
      } else if (e.key === ',') {
        e.preventDefault()
        applySubscript()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [applySuperscript, applySubscript, editor, surfaceActive])

  const applyAlign = useCallback(
    (align: 'left' | 'center' | 'right' | 'justify') => {
      facade.setTextAlignment(align)
    },
    [facade]
  )

  const applyInsertTable = useCallback(() => {
    facade.insertBlocksAtCursor([{ kind: 'table', rows: 3, cols: 3 }])
  }, [facade])

  const applyHorizontalRule = useCallback(() => {
    facade.insertBlocksAtCursor([{ kind: 'hr' }])
  }, [facade])

  // 在光标处插入公式：打开弹层收集 latex（行内/块级两态下拉）
  const insertEquation = useCallback((inline: boolean) => {
    const button = equationButtonRef.current
    if (!button) return
    setEquationEditor({ anchorRect: button.getBoundingClientRect(), inline })
  }, [])

  // 插入脚注：扫描当前文档内所有引用与定义，计算不冲突的自增编号
  const openFootnoteEditor = useCallback(() => {
    const button = footnoteButtonRef.current
    if (!button) return
    const snapshot = collectFootnoteState(editor)
    setFootnoteEditor({
      anchorRect: button.getBoundingClientRect(),
      snapshot
    })
  }, [editor])

  const applyFootnote = useCallback(
    (payload: { id: string; content: string; mode: FootnoteInsertMode }) => {
      const snapshot = collectFootnoteState(editor)
      insertFootnoteAtSelection(editor, payload, snapshot.defIds.has(payload.id.trim()))
    },
    [editor]
  )

  const applyEquation = useCallback(
    (equation: string) => {
      const inline = equationEditor?.inline ?? false
      if (inline) {
        // 行内公式：inlineEquation 原子插入当前选区
        editor.insertInlineContent(
          [{ type: 'inlineEquation', props: { latex: equation } } as never],
          { updateSelection: true }
        )
      } else {
        // 块级公式：facade 段中拆分插入（更贴近光标直觉）
        facade.insertBlocksAtCursor([{ kind: 'equationBlock', latex: equation }])
      }
      editor.focus()
    },
    [editor, facade, equationEditor]
  )

  // 插入/编辑链接：分发弹层事件契约（MarkdownLinkInteractions 在编辑器根响应）
  const openLinkEditor = useCallback(() => {
    openMarkdownLinkEditor(resolver.rootDom())
  }, [resolver])

  const insertImage = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.multiple = true
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      if (!files.length) return
      // 通过隐藏 input 选择本地文件，转成 File 对象走 dataUrl 通道
      // （input 拿到的 file.path 在沙盒渲染进程可能为空，统一用 FileReader）
      void (async () => {
        const workspacePath = wbStoreApi.getState().workspacePath
        const activeFilePath = wbStoreApi.getState().activeFilePath
        if (!workspacePath || !activeFilePath) return

        const results: { src: string; altText?: string }[] = []
        for (const file of files) {
          try {
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const r = new FileReader()
              r.onload = () => resolve(r.result as string)
              r.onerror = reject
              r.readAsDataURL(file)
            })
            const res = await window.api.workbench.saveImage(workspacePath, activeFilePath, {
              dataUrl,
              fileName: file.name
            })
            if (res.success && res.data) {
              results.push({ src: res.data.relativePath, altText: file.name })
            }
          } catch (err) {
            console.error('[WorkbenchImage] 工具栏插入图片失败:', err)
          }
        }
        if (results.length) {
          facade.insertBlocksAtCursor(
            results.map((r) => ({ kind: 'image', src: r.src, alt: r.altText ?? '' }))
          )
          void wbStoreApi.getState().loadFileTree()
        }
      })()
    }
    input.click()
  }, [facade, wbStoreApi])

  const handleUndo = useCallback(() => {
    facade.undo()
  }, [facade])

  const handleRedo = useCallback(() => {
    facade.redo()
  }, [facade])

  const itemClass = (active: boolean) =>
    `w-full text-left px-3 py-1.5 flex items-center gap-2 transition-colors ${
      active
        ? 'bg-primary/10 text-primary font-medium'
        : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/5'
    }`

  const iconBtnClass = (active: boolean) =>
    `w-8 h-8 flex items-center justify-center rounded-md transition-colors ${
      active
        ? 'bg-primary/15 text-primary'
        : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
    }`

  return (
    <>
      <div
        data-reader-toolbar={isDark ? 'dark' : 'light'}
        className={`h-12 px-3 backdrop-blur-md border-b flex items-center justify-between gap-2 shrink-0 select-none text-body ${
          isDark
            ? 'bg-[#262626]/95 border-white/[0.08]'
            : 'bg-white/70 dark:bg-gray-800/70 border-black/5 dark:border-white/5'
        }`}
      >
      <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
        {/* 撤销 / 重做：按 canUndo/canRedo 动态禁用 */}
        <button
          type="button"
          onClick={handleUndo}
          disabled={!canUndo || !isEditable}
          className="w-8 h-8 flex items-center justify-center rounded-md text-text-primary hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent transition-colors"
          title={`撤销 (${undoShortcutLabel()})`}
        >
          <AppIcon name="undo" size={20} />
        </button>
        <button
          type="button"
          onClick={handleRedo}
          disabled={!canRedo || !isEditable}
          className="w-8 h-8 flex items-center justify-center rounded-md text-text-primary hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent transition-colors"
          title={`重做 (${redoShortcutLabel()})`}
        >
          <AppIcon name="redo" size={20} />
        </button>

        <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0" />

        {/* 段落类型下拉：portal 渲染到 body，按钮回显当前块类型 */}
        <WorkbenchDropDown
          isDark={isDark}
          buttonAriaLabel="段落格式选项"
          buttonTitle="段落格式"
          buttonClassName="h-8 px-2.5 flex items-center gap-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-text-primary transition-colors font-medium text-body"
          buttonContent={
            <>
              <span className="min-w-[3.5rem] text-left">{BLOCK_TYPE_LABELS[blockType]}</span>
              <AppIcon name="arrow_drop_down" size={19} />
            </>
          }
        >
          <WorkbenchDropDownItem className={itemClass(blockType === 'paragraph')} onClick={formatParagraph}>
            <AppIcon name="notes" size={19} className="text-text-secondary" />
            <span>正文段落</span>
          </WorkbenchDropDownItem>
          {(['h1', 'h2', 'h3', 'h4'] as const).map((level) => (
            <WorkbenchDropDownItem
              key={level}
              className={itemClass(blockType === level)}
              onClick={() => applyBlockTypeTarget(level)}
            >
              <span className="text-label font-mono text-text-secondary w-5">{level.toUpperCase()}</span>
              <span className={level === 'h1' ? 'font-bold' : level === 'h2' ? 'font-semibold' : ''}>
                {BLOCK_TYPE_LABELS[level]}
              </span>
            </WorkbenchDropDownItem>
          ))}
          <WorkbenchDropDownDivider />
          <WorkbenchDropDownItem className={itemClass(blockType === 'bullet')} onClick={formatBulletList}>
            <AppIcon name="format_list_bulleted" size={19} className="text-text-secondary" />
            <span>无序列表</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem className={itemClass(blockType === 'number')} onClick={formatNumberedList}>
            <AppIcon name="format_list_numbered" size={19} className="text-text-secondary" />
            <span>有序列表</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem className={itemClass(blockType === 'check')} onClick={formatCheckList}>
            <AppIcon name="checklist" size={19} className="text-text-secondary" />
            <span>待办清单</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownDivider />
          <WorkbenchDropDownItem className={itemClass(blockType === 'quote')} onClick={formatQuote}>
            <AppIcon name="format_quote" size={19} className="text-text-secondary" />
            <span>引用区块</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem className={itemClass(blockType === 'callout')} onClick={formatCallout}>
            <AppIcon name="info" size={19} className="text-text-secondary" />
            <span>高亮块</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem className={itemClass(blockType === 'code')} onClick={formatCodeBlock}>
            <AppIcon name="terminal" size={19} className="text-text-secondary" />
            <span>代码区块</span>
          </WorkbenchDropDownItem>
        </WorkbenchDropDown>

        <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0" />

        <button
          type="button"
          onClick={() => applyFormat('bold')}
          className={iconBtnClass(isBold)}
          title={`粗体 (${modShortcutLabel('b')})`}
          aria-label="粗体"
        >
          <AppIcon name="format_bold" size={20} />
        </button>
        <button
          type="button"
          onClick={() => applyFormat('italic')}
          className={iconBtnClass(isItalic)}
          title={`斜体 (${modShortcutLabel('i')})`}
          aria-label="斜体"
        >
          <AppIcon name="format_italic" size={20} />
        </button>
        <button
          type="button"
          onClick={() => applyFormat('underline')}
          className={iconBtnClass(isUnderline)}
          title={`下划线 (${modShortcutLabel('u')})`}
          aria-label="下划线"
        >
          <AppIcon name="format_underlined" size={20} />
        </button>
        <button
          type="button"
          onClick={() => applyFormat('strikethrough')}
          className={iconBtnClass(isStrikethrough)}
          title="删除线"
          aria-label="删除线"
        >
          <AppIcon name="format_strikethrough" size={20} />
        </button>
        <button
          type="button"
          onClick={() => applyFormat('code')}
          className={iconBtnClass(isCode)}
          title="行内代码"
          aria-label="行内代码"
        >
          <AppIcon name="code" size={20} />
        </button>
        <button
          type="button"
          onClick={() => applyFormat('highlight')}
          className={iconBtnClass(isHighlight)}
          title="高亮"
          aria-label="高亮"
        >
          <AppIcon name="ink_highlighter" size={20} />
        </button>

        {/* 上标 / 下标：styled inline 原子 toggle，Word 式紧凑下拉 */}
        <WorkbenchDropDown
          isDark={isDark}
          buttonAriaLabel="上下标"
          buttonTitle={`上下标 (${modShortcutLabel('.')} / ${modShortcutLabel(',')})`}
          buttonClassName={`h-8 px-1.5 flex items-center justify-center rounded-md transition-colors font-medium ${
            isSuperscript || isSubscript
              ? 'bg-primary/15 text-primary'
              : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
          }`}
          buttonContent={
            <span className="text-body leading-none">
              x{isSubscript ? '₂' : '²'}
            </span>
          }
        >
          <WorkbenchDropDownItem
            className={itemClass(isSuperscript)}
            onClick={applySuperscript}
          >
            <AppIcon name="format_superscript" size={19} className="text-text-secondary" />
            <span>上标</span>
            <span className="ml-auto text-label text-text-secondary">{modShortcutLabel('.')}</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem
            className={itemClass(isSubscript)}
            onClick={applySubscript}
          >
            <AppIcon name="format_subscript" size={19} className="text-text-secondary" />
            <span>下标</span>
            <span className="ml-auto text-label text-text-secondary">{modShortcutLabel(',')}</span>
          </WorkbenchDropDownItem>
        </WorkbenchDropDown>

        <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0" />

        <button
          type="button"
          onClick={formatBulletList}
          className={iconBtnClass(blockType === 'bullet')}
          title="无序列表"
        >
          <AppIcon name="format_list_bulleted" size={20} />
        </button>
        <button
          type="button"
          onClick={formatNumberedList}
          className={iconBtnClass(blockType === 'number')}
          title="有序列表"
        >
          <AppIcon name="format_list_numbered" size={20} />
        </button>
        <button
          type="button"
          onClick={formatCheckList}
          className={iconBtnClass(blockType === 'check')}
          title="待办清单 (Checklist)"
        >
          <AppIcon name="checklist" size={20} />
        </button>
        <button
          type="button"
          onClick={formatQuote}
          className={iconBtnClass(blockType === 'quote')}
          title="引用区块"
        >
          <AppIcon name="format_quote" size={20} />
        </button>
        <button
          type="button"
          onClick={formatCallout}
          className={iconBtnClass(blockType === 'callout')}
          title="高亮块"
        >
          <AppIcon name="info" size={20} />
        </button>

        <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0" />

        <button
          type="button"
          onClick={applyInsertTable}
          className={iconBtnClass(false)}
          title="插入表格 (3x3)"
        >
          <AppIcon name="table_chart" size={20} />
        </button>
        <button
          type="button"
          onClick={applyHorizontalRule}
          className={iconBtnClass(false)}
          title="插入水平分割线"
        >
          <AppIcon name="horizontal_rule" size={20} />
        </button>
        <button
          type="button"
          onClick={openLinkEditor}
          className={iconBtnClass(isLink)}
          title={isLink ? '编辑链接' : '插入超链接'}
        >
          <AppIcon name="link" size={20} />
        </button>
        <button
          type="button"
          onClick={insertImage}
          className={iconBtnClass(false)}
          title="插入图片"
        >
          <AppIcon name="image" size={20} />
        </button>

        <WorkbenchDropDown
          isDark={isDark}
          buttonAriaLabel="插入公式"
          buttonTitle="插入公式"
          buttonClassName="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-text-primary transition-colors"
          buttonContent={
            <span ref={equationButtonRef} className="flex items-center justify-center">
              <AppIcon name="function" size={20} />
            </span>
          }
        >
          <WorkbenchDropDownItem className={itemClass(false)} onClick={() => insertEquation(true)}>
            <AppIcon name="function" size={19} className="text-text-secondary" />
            <span>行内公式</span>
          </WorkbenchDropDownItem>
          <WorkbenchDropDownItem className={itemClass(false)} onClick={() => insertEquation(false)}>
            <AppIcon name="function" size={19} className="text-text-secondary" />
            <span>块级公式</span>
          </WorkbenchDropDownItem>
        </WorkbenchDropDown>

        {/* 插入脚注：编号 [^id] 引用插到光标处，定义行追加到文末 */}
        <button
          ref={footnoteButtonRef}
          type="button"
          onClick={openFootnoteEditor}
          className={iconBtnClass(false)}
          title="插入脚注"
          aria-label="插入脚注"
        >
          <AppIcon name="footnote" size={20} />
        </button>

        <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0" />

        {/* 对齐方式下拉：portal + 当前对齐回显 */}
        <WorkbenchDropDown
          isDark={isDark}
          buttonAriaLabel="对齐方式"
          buttonTitle="对齐方式"
          buttonClassName="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-text-primary transition-colors"
          buttonContent={
            <AppIcon name={ELEMENT_FORMATS.find((f) => f.format === elementFormat)?.icon ?? 'format_align_left'} size={20} />
          }
        >
          <div className="flex items-center gap-1 px-1.5 py-0.5">
            {ELEMENT_FORMATS.map(({ format, icon, label }) => (
              <button
                key={format}
                type="button"
                onClick={() => applyAlign(format)}
                className={`w-7 h-7 flex items-center justify-center rounded transition-colors ${
                  elementFormat === format
                    ? 'bg-primary/15 text-primary'
                    : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
                }`}
                title={label}
              >
                <AppIcon name={icon} size={20} />
              </button>
            ))}
          </div>
        </WorkbenchDropDown>
      </div>

      <div className="flex items-center gap-2 text-text-secondary text-body shrink-0">
        <div className="flex items-center gap-1">
          <WorkbenchReaderThemePicker
            value={markdownBackgroundTheme}
            onChange={setMarkdownBackgroundTheme}
          />
          <WorkbenchDropDown
            isDark={isDark}
            buttonAriaLabel="正文宽度选项"
            buttonTitle="正文宽度"
            buttonClassName="h-8 px-2.5 flex items-center gap-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 text-text-secondary transition-colors text-body"
            buttonContent={
              <>
                <span>
                  {contentWidth === 'narrow' ? '窄' : contentWidth === 'wide' ? '宽' : '中'}
                </span>
                <AppIcon name="arrow_drop_down" size={16} />
              </>
            }
          >
            {(
              [
                { value: 'narrow', label: '窄', hint: '640px' },
                { value: 'medium', label: '中', hint: '720px' },
                { value: 'wide', label: '宽', hint: '880px' }
              ] as const
            ).map((item) => (
              <WorkbenchDropDownItem
                key={item.value}
                className={itemClass(contentWidth === item.value)}
                onClick={() => setContentWidth(item.value)}
              >
                <span className="w-6">{item.label}</span>
                <span className="text-label text-text-secondary">{item.hint}</span>
              </WorkbenchDropDownItem>
            ))}
          </WorkbenchDropDown>
          </div>
        <div className="flex items-center p-0.5 bg-black/5 dark:bg-white/10 rounded-lg border border-black/5 dark:border-white/10">
          <button
            type="button"
            disabled={largeDocument}
            onClick={() => setEditorMode('wysiwyg')}
            className={`px-2.5 py-1 rounded-md text-body font-medium transition-all ${
              editorMode === 'wysiwyg'
                ? 'bg-white dark:bg-[#323232] text-primary dark:text-blue-300 shadow-sm'
                : 'text-text-secondary hover:text-text-primary'
            } disabled:cursor-not-allowed disabled:opacity-40`}
            title={largeDocument ? '超过 2MB 的文档固定使用源码模式' : '预览模式'}
          >
            预览
          </button>
          <button
            type="button"
            onClick={() => setEditorMode('source')}
            className={`px-2.5 py-1 rounded-md text-body font-medium transition-all ${
              editorMode === 'source'
                ? 'bg-white dark:bg-[#323232] text-primary dark:text-blue-300 shadow-sm'
                : 'text-text-secondary hover:text-text-primary'
            }`}
            title="原始 Markdown 源码模式"
          >
            源码
          </button>
        </div>
      </div>
      </div>
      {equationEditor && (
        <WorkbenchEquationEditor
          anchorRect={equationEditor.anchorRect}
          initialEquation=""
          inline={equationEditor.inline}
          onApply={applyEquation}
          onClose={() => setEquationEditor(null)}
        />
      )}
      {footnoteEditor && (
        <WorkbenchFootnotePopover
          anchorRect={footnoteEditor.anchorRect}
          defaultId={footnoteEditor.snapshot.nextId}
          existingDefinitions={footnoteEditor.snapshot.definitions}
          usedIds={footnoteEditor.snapshot.usedIds}
          onApply={applyFootnote}
          onClose={() => setFootnoteEditor(null)}
        />
      )}
    </>
  )
}
