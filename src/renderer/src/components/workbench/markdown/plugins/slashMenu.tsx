/**
 * slash 菜单 + 侧菜单（拖拽手柄/块操作菜单）—— 本项目的新增交互（原版 Lexical 没有 slash
 * 菜单，侧菜单为原版拖拽手柄 `+` 菜单的飞书式演进）。
 *
 * 装配形态的关键实证（0.57，钉死依据见 headless 测试与交付报告）：
 * - 0.57 无 `BlockNoteView` 导出，主组件为 `BlockNoteViewRaw`；其内部
 *   `defaultUIProps` 仅在 `ComponentsContext` 被外部皮肤（@blocknote/mantine 等）
 *   提供时才透传——项目不引皮肤包（无 mantine 设计体系、避免生产依赖），故
 *   `BlockNoteViewRaw` 的 `slashMenu/sideMenu` 布尔开关实际全灭，且默认 UI 组件
 *   （Ai/SideMenu 等）读 `useComponentsContext().XXX` 即抛错崩溃。
 * - 正确路径与 wiki typeahead 同一模式：children 挂 `SuggestionMenuController`/
 *   `SideMenuController` + 自定义组件（定位/显隐/拖拽管线全部由 BN 原生
 *   Controller+Extension 承担，只有叶子 UI 自绘）——功能最全、维护最少、且
 *   样式天然是 DESIGN.md token 而非 mantine 观感。
 * - slash 触发依赖 mcInputRules 的放行修复（未命中项目规则的字符 return false
 *   下行），否则 `/`/`[[`/`@` 在 priority 1000 处被短路。
 *
 * 项集基于 getDefaultSlashMenuItems（BN 原生插入语义），按原版 `+` 菜单逐项覆盖：
 * - 中文标题逐字对齐原版（正文段落/标题 N/表格/有序列表/无序列表/待办清单/引用/
 *   代码块/分割线/公式块），`aliases` 移植原版关键词表（中英文），图标为原版
 *   AppIcon 同名映射（notes/title/table_chart/…）；
 * - 表格项覆盖 onItemClick 为原版语义（3×3 含表头行）；
 * - 公式项先弹 LaTeX 编辑层再插入（原版 `+` 菜单唯一延迟插入项的语义）；
 * - 不在覆盖表中的默认项（emoji/toggle/标题 4-6/媒体系）与原版 `+` 菜单一致地不出现。
 *
 * 侧菜单按飞书交互复刻（用户指定参照，替代原 `+`+手柄两按钮形态）：
 * - 类型 chip（非段落块显示当前块类型的紧凑图标指示）+ 拖拽手柄同簇；
 * - 手柄保持 HTML5 拖拽（blockDragStart/blockDragEnd），点击弹出块操作菜单：
 *   顶部块类型转换图标网格（当前类型高亮，inline 系原地转换保留内容，
 *   结构系=表格/分割线/公式块 按原 `+` 菜单语义插入），下部 复制/剪切/删除/
 *   在上方/下方添加（原 `+` 按钮语义迁入，空块原位开 slash）；
 * - 菜单打开期间 freezeMenu 保持侧菜单常驻（否则指针移出即隐藏）；
 * - 垂直定位：BN 原生 Wr 偏移表按 BN 默认大字号硬编码（h1 39/h2 27/h3 18.5），
 *   本主题恢复原版小字号后必然错位——经 floatingUIOptions 注入自绘 offset
 *   中间件，实测首行 line box 居中 24px 菜单（首行中心对齐折叠箭头同口径）；
 * - 只读态整体不渲染（对齐原版 useLexicalEditable 语义）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  useBlockNoteEditor,
  useEditorState,
  useExtension,
  useExtensionState,
  SuggestionMenuController,
  SideMenuController
} from '@blocknote/react'
import type { DefaultReactSuggestionItem, SuggestionMenuProps } from '@blocknote/react'
import {
  filterSuggestionItems,
  getDefaultSlashMenuItems,
  insertOrUpdateBlockForSlashMenu,
  SuggestionMenu,
  SideMenuExtension
} from '@blocknote/core/extensions'
import type { BlockNoteEditor } from '@blocknote/core'
import { AppIcon } from '../../../icons/AppIcon'
import { MarkdownEquationEditor } from './equationInteractions'
import { bnBlockToIr } from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'

/** 原版 `+` 菜单关键词表（逐字移植 WorkbenchDraggableBlockPlugin）+ 图标映射 */
const SLASH_ITEM_OVERRIDES: Record<string, { title: string; keywords: string[]; icon: string }> = {
  paragraph: { title: '正文段落', keywords: ['paragraph', 'p', 'text', '正文', '段落'], icon: 'notes' },
  heading: { title: '标题 1', keywords: ['heading', 'header', 'h1', '标题1'], icon: 'title' },
  heading_2: { title: '标题 2', keywords: ['heading', 'header', 'h2', '标题2'], icon: 'title' },
  heading_3: { title: '标题 3', keywords: ['heading', 'header', 'h3', '标题3'], icon: 'title' },
  table: { title: '表格', keywords: ['table', 'grid', 'spreadsheet', 'rows', 'columns', '表格'], icon: 'table_chart' },
  numbered_list: { title: '有序列表', keywords: ['numbered list', 'ordered list', 'ol', '有序'], icon: 'format_list_numbered' },
  bullet_list: { title: '无序列表', keywords: ['bulleted list', 'unordered list', 'ul', '无序'], icon: 'format_list_bulleted' },
  check_list: { title: '待办清单', keywords: ['check list', 'todo list', '待办'], icon: 'checklist' },
  quote: { title: '引用', keywords: ['block quote', 'quote', '引用'], icon: 'format_quote' },
  code_block: { title: '代码块', keywords: ['javascript', 'python', 'js', 'codeblock', '代码'], icon: 'code' },
  divider: { title: '分割线', keywords: ['horizontal rule', 'divider', 'hr', '分割线'], icon: 'horizontal_rule' }
}

export type SlashItem = DefaultReactSuggestionItem & { key?: string }

function selectionAnchorRect(editor: BlockNoteEditor): DOMRect {
  try {
    const tt = editor._tiptapEditor as unknown as {
      view: {
        state: { selection: { from: number } }
        coordsAtPos: (pos: number) => { left: number; right: number; top: number; bottom: number }
      }
    }
    const coords = tt.view.coordsAtPos(tt.view.state.selection.from)
    return new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top)
  } catch {
    return new DOMRect(8, 8, 0, 0)
  }
}

/** 构建 slash 项集（纯逻辑，headless 可测）：默认项按覆盖表中文化+图标+原版表格语义，公式项末尾追加 */
export function buildSlashMenuItems(
  editor: BlockNoteEditor,
  onEquationPick: () => void
): SlashItem[] {
  const defaults = getDefaultSlashMenuItems(editor as never) as unknown as Array<{
    key?: string
    title: string
    group?: string
    subtext?: string
    badge?: string
    aliases?: readonly string[]
    onItemClick: () => void
  }>
  const result: SlashItem[] = []
  for (const item of defaults) {
    const override = item.key ? SLASH_ITEM_OVERRIDES[item.key] : undefined
    if (!override) continue
    const next: SlashItem = {
      ...item,
      title: override.title,
      aliases: override.keywords,
      icon: <AppIcon name={override.icon} size={18} className="text-text-secondary shrink-0" />
    }
    if (item.key === 'table') {
      // 原版 `+` 菜单表格语义：3×3 且首行为表头（BN 默认 2×3 无表头——覆盖点击行为对齐原版）
      next.onItemClick = () => {
        insertOrUpdateBlockForSlashMenu(editor as never, {
          type: 'table',
          content: {
            type: 'tableContent',
            headerRows: 1,
            rows: [
              { cells: ['', '', ''] },
              { cells: ['', '', ''] },
              { cells: ['', '', ''] }
            ]
          }
        } as never)
      }
    }
    result.push(next)
  }
  result.push({
    key: 'equation_block',
    title: '公式块',
    aliases: ['equation', 'formula', 'latex', 'katex', 'math', '公式', '数学'],
    icon: <AppIcon name="function" size={18} className="text-text-secondary shrink-0" />,
    group: result[0]?.group,
    onItemClick: onEquationPick
  })
  return result
}

/**
 * slash 菜单组件（自定义 suggestionMenuComponent）—— 逐字复刻原版 picker 视觉：
 * 图标 + 中文标题的列表项、选中高亮、空态提示。
 * 模块级稳定引用：React 按组件类型复用，避免每渲染重建组件树。
 */
export function SlashMenuBody({ items, selectedIndex, onItemClick }: SuggestionMenuProps<SlashItem>): JSX.Element {
  return (
    <div className="min-w-[220px] max-w-[300px] max-h-[320px] overflow-y-auto rounded-xl border border-black/10 dark:border-white/15 bg-white/95 dark:bg-gray-900/95 shadow-float backdrop-blur-xl p-1.5 select-none context-menu-animate">
      {items.length === 0 ? (
        <div className="py-6 text-center text-label text-text-secondary">未找到匹配项</div>
      ) : (
        items.map((item, index) => {
          const active = index === selectedIndex
          return (
            <button
              key={item.key ?? item.title}
              type="button"
              role="option"
              aria-selected={active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onItemClick?.(item)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                active
                  ? 'bg-primary/10 text-primary'
                  : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              {item.icon}
              <span className={`flex-1 min-w-0 text-label truncate ${active ? 'font-medium' : ''}`}>
                {item.title}
              </span>
            </button>
          )
        })
      )}
    </div>
  )
}

export function MarkdownSlashMenu(): JSX.Element {
  const editor = useBlockNoteEditor()
  const [equationEdit, setEquationEdit] = useState<{ anchorRect: DOMRect } | null>(null)
  const items = useMemo<SlashItem[]>(
    () =>
      buildSlashMenuItems(editor as unknown as BlockNoteEditor, () => {
        setEquationEdit({ anchorRect: selectionAnchorRect(editor as unknown as BlockNoteEditor) })
      }),
    [editor]
  )
  const getItems = useCallback(
    async (query: string): Promise<SlashItem[]> => filterSuggestionItems(items, query) as SlashItem[],
    [items]
  )
  const applyEquation = useCallback(
    (latex: string): void => {
      insertOrUpdateBlockForSlashMenu(editor as never, {
        type: 'equationBlock',
        content: latex
      } as never)
      editor.focus()
    },
    [editor]
  )
  return (
    <>
      <SuggestionMenuController triggerCharacter="/" getItems={getItems} suggestionMenuComponent={SlashMenuBody} />
      {equationEdit && (
        <MarkdownEquationEditor
          anchorRect={equationEdit.anchorRect}
          initialEquation=""
          inline={false}
          onApply={applyEquation}
          onClose={() => setEquationEdit(null)}
        />
      )}
    </>
  )
}

// —————————————————————————————— 侧菜单（飞书式：类型 chip + 拖拽手柄 + 块操作菜单） ——————————————————————————————

interface SideMenuExt {
  blockDragStart: (event: { dataTransfer: DataTransfer | null; clientY: number }, block: unknown) => void
  blockDragEnd: () => void
  freezeMenu: () => void
  unfreezeMenu: () => void
}

interface SuggestionMenuExt {
  openSuggestionMenu: (triggerCharacter: string, pluginState?: { deleteTriggerCharacter?: boolean }) => void
}

type MenuBlock = {
  id?: string
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: MenuBlock[]
}

// —— 块类型转换目录（飞书式转换网格的唯一数据源） ——
// 只收 inline 内容系块类型（原地 updateBlock 转换，文字内容随行携带）。
// 表格/公式块/分割线等结构系不提供转换入口——文字不可能无损变成公式块或分割线，
// 网格只展示「能够改变」的项（用户验收裁定，2026-11-30）。
// glyph 为文字字形（正文=T、标题=H1/H2/H3，飞书同形态）；icon 为 AppIcon 名。
export interface BlockConversionItem {
  key: string
  label: string
  glyphText?: string
  icon?: string
  targetType?: string
  targetProps?: Record<string, unknown>
}

export const BLOCK_CONVERSIONS: readonly BlockConversionItem[] = [
  { key: 'paragraph', label: '正文', glyphText: 'T', targetType: 'paragraph' },
  { key: 'heading1', label: '标题 1', glyphText: 'H1', targetType: 'heading', targetProps: { level: 1 } },
  { key: 'heading2', label: '标题 2', glyphText: 'H2', targetType: 'heading', targetProps: { level: 2 } },
  { key: 'heading3', label: '标题 3', glyphText: 'H3', targetType: 'heading', targetProps: { level: 3 } },
  { key: 'numberedListItem', label: '有序列表', icon: 'format_list_numbered', targetType: 'numberedListItem' },
  { key: 'bulletListItem', label: '无序列表', icon: 'format_list_bulleted', targetType: 'bulletListItem' },
  { key: 'checkListItem', label: '待办清单', icon: 'checklist', targetType: 'checkListItem' },
  { key: 'quote', label: '引用', icon: 'format_quote', targetType: 'quote' },
  { key: 'codeBlock', label: '代码块', icon: 'code', targetType: 'codeBlock' }
]

/** 块 → 当前转换目录 key（目录外类型=图片/表格/公式块/脚注定义/htmlTable 返回 null——无转换入口）。
 *  标题 4-6 不在转换目录内（原版 `+` 菜单同），但属于可转换来源——key 返回 null 使网格不高亮，
 *  网格本身的显隐由 blockConvertible 判定。 */
export function blockConversionKey(block: { type?: string; props?: Record<string, unknown> }): string | null {
  if (!block.type) return null
  if (block.type === 'heading') {
    const level = typeof block.props?.level === 'number' ? block.props.level : 1
    if (level > 3) return null
    return `heading${level}`
  }
  return BLOCK_CONVERSIONS.some((item) => item.key === block.type) ? block.type : null
}

/** 块是否属于 inline 内容系可转换来源（转换网格的显隐判据） */
export function blockConvertible(block: { type?: string }): boolean {
  if (!block.type) return false
  if (block.type === 'heading') return true
  return BLOCK_CONVERSIONS.some((item) => item.key === block.type)
}

export interface TypeGlyph {
  kind: 'text' | 'icon'
  text?: string
  icon?: string
}

/** 块类型的紧凑字形指示（chip 与转换网格共用）：正文 T、标题 H1-H6、其余图标；未知类型 null */
export function blockTypeGlyph(block: { type?: string; props?: Record<string, unknown> }): TypeGlyph | null {
  if (!block.type) return null
  if (block.type === 'heading') {
    const level = typeof block.props?.level === 'number' ? block.props.level : 1
    return { kind: 'text', text: `H${level}` }
  }
  const item = BLOCK_CONVERSIONS.find((entry) => entry.key === block.type)
  if (!item) return null
  if (item.glyphText) return { kind: 'text', text: item.glyphText }
  if (item.icon) return { kind: 'icon', icon: item.icon }
  return null
}

/**
 * 块类型转换执行（纯逻辑，headless 可测）：原地 updateBlock，
 * inline 内容随行携带（段落↔标题/列表/引用/代码）。同类型转换为 no-op。
 */
export function convertBlockToType(editor: BlockNoteEditor, block: MenuBlock, conversionKey: string): void {
  const item = BLOCK_CONVERSIONS.find((entry) => entry.key === conversionKey)
  if (!item || !block.id) return
  if (blockConversionKey(block) === conversionKey) return
  const bnEditor = editor as unknown as {
    updateBlock: (block: unknown, update: Record<string, unknown>) => void
  }
  bnEditor.updateBlock(block, {
    type: item.targetType,
    props: item.targetProps ?? {}
  } as never)
}

/** 块 → markdown 序列化（复用同步链的 IR 通道；空/不可序列化块返回空串） */
export function serializeBlockToMarkdown(block: unknown): string {
  try {
    return serializeIrBlock(bnBlockToIr(block as never)).trim()
  } catch {
    return ''
  }
}

// —— 定位中间件（替代 BN 硬编码 Wr 表） ——
// 横向：floating-ui left placement 的中间件输入 x 已是「菜单右缘贴块左缘」的最终
// 左坐标（宽度减算已完成），再左移 24px 使菜单右缘落在折叠箭头占位带的左边界
// （箭头占 blockStart-24~-4）——chip+手柄簇与箭头无缝衔接、零重叠；
// 纵向：实测首行 line box（首个文本节点 Range rect），
// 菜单 24px 高居中于首行——与折叠箭头 (lineHeight-20)/2 + w-5 h-5 的几何同口径。
// 测不到文本节点（atom 块/图片）回退 crossAxis 0。
const SIDE_MENU_HEIGHT = 24

function measureFirstLineHeight(referenceEl: HTMLElement): number | null {
  const doc = referenceEl.ownerDocument
  const walker = doc.createTreeWalker(referenceEl, NodeFilter.SHOW_TEXT)
  const first = walker.nextNode()
  if (!first || !(first.nodeValue ?? '').length) {
    // 首个文本节点为空串时继续找（BN 行内结构可能有空文本哨兵）
    let node = first
    while (node) {
      if ((node.nodeValue ?? '').length > 0) {
        const range = doc.createRange()
        range.selectNodeContents(node)
        const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
        return rect && rect.height > 0 ? rect.height : null
      }
      node = walker.nextNode()
    }
    return null
  }
  const range = doc.createRange()
  range.selectNodeContents(first)
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
  return rect && rect.height > 0 ? rect.height : null
}

/**
 * 自绘 floating-ui offset 中间件（placement 恒为 left-start）：
 * - left-start 下 x 为菜单右缘贴块左缘的坐标，x - floatingWidth - 24 使菜单右缘
 *   落在箭头带左边界（箭头占 blockStart-24~-4，两者无缝衔接、零重叠）；
 * - crossAxis = (firstLineHeight - menuHeight) / 2 使菜单垂直居中于首行文本。
 */
function createSideMenuOffset() {
  return {
    name: 'mcSideMenuOffset',
    fn: (args: {
      x: number
      y: number
      placement: string
      elements?: { reference?: unknown; floating?: unknown }
    }) => {
      const referenceEl = args.elements?.reference instanceof HTMLElement ? args.elements.reference : null
      const firstLineHeight = referenceEl ? measureFirstLineHeight(referenceEl) : null
      const crossAxis = firstLineHeight !== null ? Math.max(0, (firstLineHeight - SIDE_MENU_HEIGHT) / 2) : 0
      return {
        x: args.x - 24,
        y: args.y + crossAxis
      }
    }
  }
}

// —— 块操作菜单（飞书式弹层） ——

const MENU_WIDTH = 232
const MENU_GAP = 4
const VIEWPORT_MARGIN = 8
// 菜单估算高度用于下方放不下时的上翻（网格两行+操作行+padding ≈ 300px）
const MENU_ESTIMATED_HEIGHT = 310

interface BlockMenuPosition {
  left: number
  top: number
}

function computeMenuPosition(anchorRect: DOMRect): BlockMenuPosition {
  const left = Math.min(
    Math.max(anchorRect.left, VIEWPORT_MARGIN),
    window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN
  )
  const below = anchorRect.bottom + MENU_GAP
  const top =
    below + MENU_ESTIMATED_HEIGHT <= window.innerHeight - VIEWPORT_MARGIN
      ? below
      : Math.max(anchorRect.top - MENU_ESTIMATED_HEIGHT - MENU_GAP, VIEWPORT_MARGIN)
  return { left, top }
}

interface BlockActionMenuProps {
  anchorRect: DOMRect
  block: MenuBlock
  /** 手柄元素：其内部 pointerdown 不视为外点（点击手柄自身的开关切换由手柄 click 处理） */
  handleRef: React.RefObject<HTMLElement | null>
  onConvert: (key: string) => void
  onCopy: () => void
  onCut: () => void
  onDelete: () => void
  onInsert: (before: boolean) => void
  onClose: () => void
}

/**
 * 飞书式块操作菜单：顶部块类型转换网格（当前类型高亮）+ 下部操作行。
 * 视觉沿用 slash 菜单浮层语言（rounded-xl/border/blur/shadow-float），
 * 交互模式沿用 MarkdownEquationEditor（pointerdown capture 外点关闭/Esc 关闭）。
 *
 * 定位实证（2026-11-30 CDP 实证）：本组件最初直接渲染在 SideMenuController 的
 * 浮层容器内——该容器带 transform（floating-ui 的定位方式），position:fixed 被
 * 包含块劫持，inline 坐标正确却渲染在两倍偏移处（「菜单离得十万八千里」）。
 * 故菜单本体必须 createPortal 到 document.body，fixed 坐标相对视口才成立。
 * 转换网格只对 inline 内容系块显示（表格/图片/公式块等无转换入口）。
 */
function BlockActionMenu({
  anchorRect,
  block,
  handleRef,
  onConvert,
  onCopy,
  onCut,
  onDelete,
  onInsert,
  onClose
}: BlockActionMenuProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const position = useMemo(() => computeMenuPosition(anchorRect), [anchorRect])
  const currentKey = blockConversionKey(block)
  const convertible = blockConvertible(block)

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      if (handleRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    // 滚动即关闭：菜单按锚点矩形一次性定位，滚动后与手柄错位
    const handleScroll = (): void => {
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('scroll', handleScroll, true)
    }
  }, [onClose, handleRef])

  const rowClass =
    'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left text-label text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors'

  const runAndClose = (action: () => void) => () => {
    action()
    onClose()
  }

  const glyphOf = (item: BlockConversionItem): JSX.Element | null => {
    if (item.glyphText) {
      return <span className="text-[13px] font-semibold leading-none">{item.glyphText}</span>
    }
    if (item.icon) {
      return <AppIcon name={item.icon} size={15} />
    }
    return null
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{ left: position.left, top: position.top, width: MENU_WIDTH }}
      className="fixed z-[95] rounded-xl border border-black/10 dark:border-white/15 bg-white/95 dark:bg-gray-900/95 shadow-float backdrop-blur-xl p-1.5 select-none context-menu-animate"
      // 菜单内按下不抢编辑器焦点（命令自身驱动编辑器语义）
      onMouseDown={(event) => event.preventDefault()}
    >
      {convertible && (
        <div className="grid grid-cols-3 gap-1 pb-1.5 mb-1.5 border-b border-black/5 dark:border-white/10">
          {BLOCK_CONVERSIONS.map((item) => {
            const active = item.key === currentKey
            return (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                title={`转换为${item.label}`}
                onClick={runAndClose(() => onConvert(item.key))}
                className={`flex flex-col items-center justify-center gap-1 py-1.5 rounded-lg transition-colors ${
                  active
                    ? 'bg-primary/10 text-primary'
                    : 'text-text-secondary hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary'
                }`}
              >
                {glyphOf(item)}
                <span className={`text-[10px] leading-none ${active ? 'font-medium' : ''}`}>{item.label}</span>
              </button>
            )
          })}
        </div>
      )}
      <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onCopy)}>
        <AppIcon name="content_copy" size={15} className="text-text-secondary" />
        <span className="flex-1">复制</span>
      </button>
      <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onCut)}>
        <AppIcon name="content_cut" size={15} className="text-text-secondary" />
        <span className="flex-1">剪切</span>
      </button>
      <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onDelete)}>
        <AppIcon name="delete" size={15} className="text-text-secondary" />
        <span className="flex-1">删除</span>
      </button>
      <div className="my-1 border-t border-black/5 dark:border-white/10" />
      <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(() => onInsert(true))}>
        <AppIcon name="arrow_upward" size={15} className="text-text-secondary" />
        <span className="flex-1">在上方添加块</span>
      </button>
      <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(() => onInsert(false))}>
        <AppIcon name="arrow_downward" size={15} className="text-text-secondary" />
        <span className="flex-1">在下方添加块</span>
      </button>
    </div>,
    document.body
  )
}

/**
 * 自定义侧菜单组件（SideMenuController 的 sideMenu prop）—— 飞书式形态。
 * 定位/显隐/悬停意图管线全部由 BN 原生 SideMenuController + SideMenuExtension 承担。
 */
function MarkdownSideMenu(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const sideMenuExt = useExtension(SideMenuExtension as never) as unknown as SideMenuExt
  const suggestionMenuExt = useExtension(SuggestionMenu as never) as unknown as SuggestionMenuExt
  const block = useExtensionState(SideMenuExtension as never, {
    selector: (state: { block?: unknown } | undefined) => state?.block
  } as never) as MenuBlock | undefined
  const isEditable = useEditorState({
    editor: editor as never,
    selector: (snapshot: { editor?: { isEditable?: boolean } | null }) => snapshot.editor?.isEditable ?? false
  } as never) as boolean

  const [menuOpen, setMenuOpen] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<DOMRect | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)

  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
    setMenuAnchor(null)
  }, [])

  // 菜单开闭与侧菜单冻结联动：开菜单期间指针移出块时侧菜单不得隐藏
  useEffect(() => {
    if (!menuOpen) return
    sideMenuExt.freezeMenu()
    return () => {
      sideMenuExt.unfreezeMenu()
    }
  }, [menuOpen, sideMenuExt])

  // 悬停块变化时关闭菜单（BN 在 freeze 期间 block 不变，此处兜 unfreeze 后的正常切换）
  const blockId = block?.id
  useEffect(() => {
    closeMenu()
  }, [blockId, closeMenu])

  const openInsertMenu = useCallback(
    (insertBefore: boolean): void => {
      if (!block) return
      // 空块原位复用仅限 inline 内容块（空数组）；atom 块（hr/图片/公式，content 为
      // undefined）不可承载光标——对齐 BN AddBlockButton 语义，在其下方插入新段落
      const isEmpty = Array.isArray(block.content) && block.content.length === 0
      const bnEditor = editor as unknown as BlockNoteEditor
      if (!insertBefore && isEmpty) {
        // 空块：原位打开 slash 菜单（无冗余段落产生）
        bnEditor.setTextCursorPosition(block as never)
        suggestionMenuExt.openSuggestionMenu('/')
        return
      }
      const inserted = bnEditor.insertBlocks(
        [{ type: 'paragraph' }] as never,
        block as never,
        insertBefore ? 'before' : 'after'
      )[0]
      bnEditor.setTextCursorPosition(inserted as never)
      suggestionMenuExt.openSuggestionMenu('/')
    },
    [editor, block, suggestionMenuExt]
  )

  const copyBlockMarkdown = useCallback((): void => {
    if (!block) return
    const markdown = serializeBlockToMarkdown(block)
    if (markdown) {
      void navigator.clipboard.writeText(markdown)
    }
  }, [block])

  const deleteBlock = useCallback((): void => {
    if (!block) return
    ;(editor as unknown as BlockNoteEditor).removeBlocks([block as never])
  }, [editor, block])

  const cutBlock = useCallback((): void => {
    if (!block) return
    copyBlockMarkdown()
    deleteBlock()
  }, [copyBlockMarkdown, deleteBlock])

  const convertBlock = useCallback(
    (key: string): void => {
      if (!block) return
      convertBlockToType(editor as unknown as BlockNoteEditor, block, key)
    },
    [editor, block]
  )

  // 只读态整体不渲染（对齐原版 useLexicalEditable 语义）
  if (!block || !isEditable) return null

  const glyph = blockTypeGlyph(block)

  return (
    <>
      {/* 飞书式单 chip：块类型指示（高亮主色底/字）+ 拖拽手柄包在同一圆角容器内。
          整块 chip 统一交互：点击任意处开菜单、按住任意处拖拽（飞书同形态）；
          类型指示非装饰——菜单打开时即当前块类型，与转换网格高亮项呼应 */}
      <div
        ref={handleRef}
        role="button"
        aria-label="块操作菜单，按住拖拽调整段落位置"
        title="点击打开块操作菜单，按住拖拽调整位置"
        draggable
        className={`h-6 flex items-center rounded-md transition-colors ${
          menuOpen ? 'bg-black/10 dark:bg-white/15' : 'bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.07] dark:hover:bg-white/10'
        } cursor-grab active:cursor-grabbing`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (menuOpen) {
            closeMenu()
            return
          }
          const rect = handleRef.current?.getBoundingClientRect()
          if (rect) {
            setMenuAnchor(rect)
            setMenuOpen(true)
          }
        }}
        onDragStart={(event) => {
          closeMenu()
          sideMenuExt.blockDragStart({ dataTransfer: event.dataTransfer, clientY: event.clientY }, block)
        }}
        onDragEnd={() => sideMenuExt.blockDragEnd()}
      >
        {glyph && (
          <span className="h-6 pl-1.5 pr-1 flex items-center justify-center rounded-l-md bg-primary/15">
            {glyph.kind === 'text' ? (
              <span className="text-[11px] font-semibold leading-none tracking-tight text-primary">
                {glyph.text}
              </span>
            ) : (
              <AppIcon name={glyph.icon ?? 'notes'} size={13} className="text-primary" />
            )}
          </span>
        )}
        <div
          className="w-5 h-6 flex items-center justify-center cursor-grab active:cursor-grabbing text-text-secondary hover:text-text-primary transition-colors"
        >
          <AppIcon name="drag_indicator" size={18} />
        </div>
      </div>
      {menuOpen && menuAnchor && (
        <BlockActionMenu
          anchorRect={menuAnchor}
          block={block}
          handleRef={handleRef}
          onConvert={convertBlock}
          onCopy={copyBlockMarkdown}
          onCut={cutBlock}
          onDelete={deleteBlock}
          onInsert={openInsertMenu}
          onClose={closeMenu}
        />
      )}
    </>
  )
}

/** 侧菜单挂接：BN 原生 Controller（悬停显隐/浮动定位/拖拽落点管线）+ 自定义组件 */
export function MarkdownSideMenuController(): JSX.Element {
  // floatingUIOptions.useFloatingOptions.middleware 整体覆盖 BN 默认
  // （默认 [offset({crossAxis: Wr(...)})] 的硬编码大字号偏移表在本主题小字号下必然错位，
  //  自绘中间件实测首行 line box 居中——详见 createSideMenuOffset 注释）
  const floatingUIOptions = useMemo(
    () => ({
      useFloatingOptions: {
        middleware: [createSideMenuOffset()]
      }
    }),
    []
  )
  return <SideMenuController sideMenu={MarkdownSideMenu} floatingUIOptions={floatingUIOptions as never} />
}
