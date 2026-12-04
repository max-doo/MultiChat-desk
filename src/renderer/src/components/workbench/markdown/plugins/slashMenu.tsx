/**
 * slash 菜单 + 侧菜单（拖拽手柄/块操作菜单）—— slash 为本项目新增交互，
 * 侧菜单为飞书式交互形态。
 *
 * 装配形态的关键实证（BN 0.57）：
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
 * 项集基于 getDefaultSlashMenuItems（BN 原生插入语义），覆盖项：
 * - 中文标题（正文段落/标题 N/表格/有序列表/无序列表/待办清单/引用/
 *   代码块/分割线/公式块），`aliases` 含中英文关键词，图标为
 *   AppIcon 同名映射（notes/title/table_chart/…）；
 * - 表格项覆盖 onItemClick（3×3 含表头行）；
 * - 公式项先弹 LaTeX 编辑层再插入（唯一延迟插入项）；
 * - 不在覆盖表中的默认项（emoji/toggle/标题 4-6/媒体系）不出现。
 *
 * 侧菜单按飞书交互复刻：
 * - 类型 chip（非段落块显示当前块类型的紧凑图标指示）+ 拖拽手柄同簇；
 * - 手柄保持 HTML5 拖拽（blockDragStart/blockDragEnd），点击弹出块操作菜单：
 *   顶部块类型转换图标网格（当前类型高亮，inline 系原地转换保留内容，
 *   结构系=表格/分割线/公式块 插入），下部 复制/剪切/删除/
 *   在上方/下方添加（空块原位开 slash）；
 * - 菜单打开期间 freezeMenu 保持侧菜单常驻（否则指针移出即隐藏）；
 * - 垂直定位：BN 原生 Wr 偏移表按 BN 默认大字号硬编码（h1 39/h2 27/h3 18.5），
 *   本主题的小字号下必然错位——经 floatingUIOptions 注入自绘 offset
 *   中间件，实测首行 line box 居中 24px 菜单（首行中心对齐折叠箭头同口径）；
 * - 只读态整体不渲染。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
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
import { bnBlockToIr, bnContentToPlainText, plainTextToBnInlines } from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'
import { MC_MARKDOWN_BLOCK_MIME, endMarkdownBlockDrag, startMarkdownBlockDrag } from '../blockDragState'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

/**
 * 侧菜单块操作菜单的 AI 功能接线契约（装配层注入，本文件不依赖 store/companion 模块——
 * headless 单测在 Node 环境加载本模块，store 链模块加载期即触达 window 会崩）。
 * - entries：菜单 AI 区条目（legacy=划词菜单同表；自由工作台=单条「AI 伴读」）；空数组不渲染 AI 区；
 * - onSelect(action, text, anchorRect, blockId)：点击条目回调，action 为条目的 action 字段，
 *   text 为整块 markdown 序列化（空串时已拦截不进回调），blockId 供导图 headingPath 推导；
 *   'companion' 动作时装配层负责在自身（常驻）树下渲染伴读注入菜单——侧菜单随悬停
 *   隐藏卸载不影响菜单存活，故本组件树不承担其生命周期。
 */
export interface MarkdownSideMenuAiWiring {
  entries: ReadonlyArray<{ action: string; label: string; icon: string; color?: string }>
  onSelect: (action: string, text: string, anchorRect: DOMRect, blockId: string | undefined) => void
  /**
   * 自由工作台伴读注入接线（filePane 模式装配层提供；legacy 缺省——目标选择无意义）。
   * 多目标时 AI 行变为 hover 展开二级目标菜单（行为与选区伴读菜单一致：选目标注入，不自动发送）；
   * 单目标/零目标点击时直接走 resolveAction（零目标=新建面板并注入）。
   */
  companion?: {
    /** 实时收集布局内 AI/Agent 注入目标（hover 判定与点击判定共用同一份快照语义） */
    getTargets: () => ReadonlyArray<{ paneId: string; label: string; sublabel: string; logo?: string; kind: 'ai' | 'agent' }>
    /** 目标 ≤1 时的点击行为：单目标直接注入；零目标新建 AI 面板并注入。返回是否已处理（多目标时返回 false——应走二级菜单） */
    resolveAction: (action: string, text: string) => boolean
    /** 二级菜单中选定目标后的注入执行 */
    injectTo: (paneId: string, action: string, text: string) => void
    /** 注入动作发生时联动高亮目标面板（hover 行时调用，null 取消） */
    hoverPane?: (paneId: string | null) => void
    /** 「填入统一发送栏」执行器；存在且目标中网页 AI ≥2 时二级菜单展示该行 */
    fillUnified?: (action: string, text: string) => void
  }
}

/** wiring 为 null（未注入，如 headless 装配测试）时 AI 区不渲染 */
const SideMenuAiWiringContext = createContext<MarkdownSideMenuAiWiring | null>(null)

/** `+` 菜单关键词表 + 图标映射 */
const SLASH_ITEM_OVERRIDES: Record<string, { title: string; keywords: string[]; icon: string }> = {
  paragraph: { title: '正文段落', keywords: ['paragraph', 'p', 'text', '正文', '段落'], icon: 'text_fields' },
  heading: { title: '标题 1', keywords: ['heading', 'header', 'h1', '标题1'], icon: 'format_h1' },
  heading_2: { title: '标题 2', keywords: ['heading', 'header', 'h2', '标题2'], icon: 'format_h2' },
  heading_3: { title: '标题 3', keywords: ['heading', 'header', 'h3', '标题3'], icon: 'format_h3' },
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

/** 构建 slash 项集（纯逻辑，headless 可测）：默认项按覆盖表中文化+图标+表格语义，公式项末尾追加 */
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
      // 表格语义：3×3 且首行为表头（BN 默认 2×3 无表头——覆盖点击行为对齐）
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
  // 高亮块（GFM alert/飞书高亮块）：非 BN 默认项，插入「引用」之后（同族相邻）。
  // 键入默认 note 类型，块内点击图标可切换五种类型（与飞书类型弹层同语义）。
  const quoteIndex = result.findIndex((item) => item.key === 'quote')
  result.splice(quoteIndex >= 0 ? quoteIndex + 1 : result.length, 0, {
    key: 'callout',
    title: '高亮块',
    aliases: ['callout', 'alert', 'note', 'highlight', '高亮', '高亮块', '提示', '警告', '注意'],
    icon: <AppIcon name="info" size={18} className="text-text-secondary shrink-0" />,
    group: result[0]?.group,
    onItemClick: () => {
      insertOrUpdateBlockForSlashMenu(editor as never, {
        type: 'callout',
        props: { alertType: 'note' }
      } as never)
    }
  })
  result.push({
    key: 'equation_block',
    title: '公式块',
    aliases: ['equation', 'formula', 'latex', 'katex', 'math', '公式', '数学'],
    icon: <AppIcon name="function" size={18} className="text-text-secondary shrink-0" />,
    group: result[0]?.group,
    onItemClick: onEquationPick
  })
  result.push({
    key: 'mermaid',
    title: 'Mermaid 图表',
    aliases: ['mermaid', 'diagram', 'flowchart', 'sequence', 'chart', '图表', '流程图', '时序图'],
    icon: <AppIcon name="diagram_flow_horizontal" size={18} className="text-text-secondary shrink-0" />,
    group: result[0]?.group,
    onItemClick: () => {
      insertOrUpdateBlockForSlashMenu(editor as never, {
        type: 'codeBlock',
        props: { language: 'mermaid' },
        content: 'flowchart TD\n  A[开始] --> B[处理]\n  B --> C[结束]'
      } as never)
    }
  })
  return result
}

/**
 * slash 菜单组件（自定义 suggestionMenuComponent）—— picker 视觉：
 * 图标 + 中文标题的列表项、选中高亮、空态提示。
 * 模块级稳定引用：React 按组件类型复用，避免每渲染重建组件树。
 */
export function SlashMenuBody({ items, selectedIndex, onItemClick }: SuggestionMenuProps<SlashItem>): JSX.Element {
  // slash 面板 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()
  return (
    <div className={`md-solid-menu min-w-[220px] max-w-[300px] max-h-[320px] overflow-y-auto rounded-xl p-1.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}>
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
              <span className={`flex-1 min-w-0 text-body truncate ${active ? 'font-medium' : ''}`}>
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
// icon 为 AppIcon 名：正文=Type（T 线稿）、标题=Heading1/2/3（H+N 造型线稿），
// 其余沿用既有语义图标。
export interface BlockConversionItem {
  key: string
  label: string
  icon?: string
  targetType?: string
  targetProps?: Record<string, unknown>
}

export const BLOCK_CONVERSIONS: readonly BlockConversionItem[] = [
  { key: 'paragraph', label: '正文', icon: 'text_fields', targetType: 'paragraph' },
  { key: 'heading1', label: '标题 1', icon: 'format_h1', targetType: 'heading', targetProps: { level: 1 } },
  { key: 'heading2', label: '标题 2', icon: 'format_h2', targetType: 'heading', targetProps: { level: 2 } },
  { key: 'heading3', label: '标题 3', icon: 'format_h3', targetType: 'heading', targetProps: { level: 3 } },
  { key: 'numberedListItem', label: '有序列表', icon: 'format_list_numbered', targetType: 'numberedListItem' },
  { key: 'bulletListItem', label: '无序列表', icon: 'format_list_bulleted', targetType: 'bulletListItem' },
  { key: 'checkListItem', label: '待办清单', icon: 'checklist', targetType: 'checkListItem' },
  { key: 'quote', label: '引用', icon: 'format_quote', targetType: 'quote' },
  { key: 'callout', label: '高亮块', icon: 'info', targetType: 'callout', targetProps: { alertType: 'note' } },
  { key: 'codeBlock', label: '代码块', icon: 'code', targetType: 'codeBlock' }
]

/** 块 → 当前转换目录 key（目录外类型=图片/表格/公式块/脚注定义/htmlTable 返回 null——无转换入口）。
 *  标题 4-6 不在转换目录内，但属于可转换来源——key 返回 null 使网格不高亮，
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

/** 块类型的紧凑图标指示（chip 与转换网格共用）：标题按 level 映射 H1-H6 线稿，
 *  其余查转换目录的 icon；未知类型 null */
export function blockTypeGlyph(block: { type?: string; props?: Record<string, unknown> }): string | null {
  if (!block.type) return null
  if (block.type === 'heading') {
    const level = typeof block.props?.level === 'number' ? block.props.level : 1
    const clamped = Math.min(Math.max(Math.round(level), 1), 6)
    return `format_h${clamped}`
  }
  // 高亮块块内图标为 emoji，侧菜单 chip 无 emoji 字形位，统一用圆形 info 线性图标
  if (block.type === 'callout') {
    return 'info'
  }
  const item = BLOCK_CONVERSIONS.find((entry) => entry.key === block.type)
  return item?.icon ?? null
}

/**
 * 块类型转换执行（纯逻辑，headless 可测）：原地 updateBlock，
 * inline 内容随行携带（段落↔标题/列表/引用/代码）。同类型转换为 no-op。
 *
 * 2026-12-03 修正：inline→plain（转代码块）与 plain→inline（代码转回文字）
 * 必须显式搬运换行——BN 原生 updateBlock 类型转换会把 lineBreak 原子与文本内
 * 原始 \n 全部丢弃（多行合并为单行，实证 bug）。此处按目标 content 形态
 * 重新组装 content：目标 plain → 换行保留纯文本串；目标 inline 且来源 plain →
 * \n 拆分为 lineBreak 原子序列；inline↔inline 不干预（原生搬运无损）。
 */
export function convertBlockToType(editor: BlockNoteEditor, block: MenuBlock, conversionKey: string): void {
  const item = BLOCK_CONVERSIONS.find((entry) => entry.key === conversionKey)
  if (!item || !block.id) return
  if (blockConversionKey(block) === conversionKey) return
  const bnEditor = editor as unknown as {
    updateBlock: (block: unknown, update: Record<string, unknown>) => void
  }
  const update: Record<string, unknown> = {
    type: item.targetType,
    props: item.targetProps ?? {}
  }
  const sourceIsPlain = block.type === 'codeBlock' || block.type === 'equationBlock'
  const targetIsPlain = item.targetType === 'codeBlock'
  if (targetIsPlain && !sourceIsPlain) {
    update.content = bnContentToPlainText(block.content)
  } else if (!targetIsPlain && sourceIsPlain) {
    const text = bnContentToPlainText(block.content)
    // markdown 行内重解释（2026-12-03 用户裁定）：`**`/`` ` `` 等符号还原为
    // 对应格式而非字面文本——字面搬运的导出转义（\*\*）是用户可见的噪音，
    // 业界惯例（Notion）转回正文即恢复富文本语义
    update.content = plainTextToBnInlines(text)
  }
  bnEditor.updateBlock(block, update as never)
}

/** 块 → markdown 序列化（复用同步链的 IR 通道；空/不可序列化块返回空串） */
export function serializeBlockToMarkdown(block: unknown): string {
  try {
    return serializeIrBlock(bnBlockToIr(block as never)).trim()
  } catch {
    return ''
  }
}

/** BN inline content 树 → 纯文本（递归样式/链接包装；非字符串节点忽略） */
export function extractInlinePlainText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((item) => extractInlinePlainText(item)).join('')
  if (content && typeof content === 'object') {
    const node = content as { text?: unknown; content?: unknown }
    if (typeof node.text === 'string') return node.text
    if (node.content !== undefined) return extractInlinePlainText(node.content)
  }
  return ''
}

/** 块 markdown 序列化；空串回退 inline 纯文本（标题/列表等带标记前缀的场景 AI 输入用后者兜底） */
export function blockTextForAi(block: { content?: unknown } & Record<string, unknown>): string {
  const markdown = serializeBlockToMarkdown(block)
  if (markdown) return markdown
  return extractInlinePlainText(block.content).trim()
}

/**
 * 文档中目标块的上级标题链（导图 selection scope 的 headingPath 契约）。
 * markdown 语义按扁平文档序扫描（BN 嵌套 children 先序展开）：标题栈在
 * 平级遍历中持续积累，遇到 level 不更深的标题时回退同级/更深栈项再压入——
 * 这样「第二章」之后的目标块不会再携带「第一章」。
 * 目标块本身是标题时标题自身不入链（与选区版「所在位置之前」语义一致）。
 */
export function headingPathForBlock(
  documentBlocks: Array<{ id?: string; type?: string; props?: Record<string, unknown>; content?: unknown; children?: unknown[] }>,
  targetId: string
): string[] {
  // 先序扁平化（嵌套列表/引用的 children 在其父块之后、后续兄弟之前——与文档视觉序一致）
  const flat: typeof documentBlocks = []
  const walk = (blocks: typeof documentBlocks): void => {
    for (const block of blocks) {
      flat.push(block)
      if (Array.isArray(block.children)) walk(block.children as typeof documentBlocks)
    }
  }
  walk(documentBlocks)
  const stack: Array<{ level: number; text: string }> = []
  for (const block of flat) {
    if (block.type === 'heading') {
      const level = typeof block.props?.level === 'number' ? block.props.level : 1
      // 回退先应用于命中检查：目标是标题时，它「终结」的同级/更深小节不应出现在其上下文中
      // （「第二章」不是「第一章」的后代——两章是平级兄弟）
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
      if (block.id === targetId) return stack.map((item) => item.text)
      stack.push({ level, text: extractInlinePlainText(block.content).trim() })
      continue
    }
    if (block.id === targetId) return stack.map((item) => item.text)
  }
  return []
}

// —— 定位中间件（替代 BN 硬编码 Wr 表） ——
// 横向：floating-ui left placement 的中间件输入 x 已是「菜单右缘贴块左缘」的最终
// 左坐标（宽度减算已完成），再左移 24px 使菜单右缘落在折叠箭头占位带的左边界
// （箭头占 blockStart-24~-4）——chip+手柄簇与箭头无缝衔接、零重叠；
// 纵向：实测首行字形 rect 的中心（首个文本节点 Range rect 的 top+height/2），
// 菜单 24px 高居中于该中心——只测高度不测 top 会把行距上留白算丢（实证偏差 ≈2px，
// 视觉上 chip 悬在首行字形中线上方）。
// 测不到文本节点（atom 块：hr/图片/公式）改测渲染内容元素的中心（hr 线条、
// 图片本体），高内容封顶 8px——再高就贴顶侧，避免高图的 chip 坠到图片半腰。
const SIDE_MENU_HEIGHT = 24
const ATOM_CROSS_AXIS_CAP = 8

function measureFirstLineRect(referenceEl: HTMLElement): { top: number; height: number } | null {
  const doc = referenceEl.ownerDocument
  const walker = doc.createTreeWalker(referenceEl, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    if ((node.nodeValue ?? '').length > 0) {
      const range = doc.createRange()
      range.selectNodeContents(node)
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
      return rect && rect.height > 0 ? { top: rect.top, height: rect.height } : null
    }
    node = walker.nextNode()
  }
  return null
}

/**
 * atom 块（hr/图片/公式等无文本节点）的视觉内容中心测量：
 * 取本块 .bn-block-content 的首个元素子节点（:scope 限定，防嵌套块命中内层）；
 * blockEl 可能是 .bn-block-outer 或 .bn-block 两级，两形都覆盖。
 */
function measureAtomContentRect(blockEl: HTMLElement): { top: number; height: number } | null {
  const content =
    blockEl.querySelector(':scope > .bn-block > .bn-block-content') ??
    blockEl.querySelector(':scope > .bn-block-content')
  const target = content?.firstElementChild ?? content
  if (!(target instanceof HTMLElement)) return null
  const rect = target.getBoundingClientRect()
  return rect.height > 0 ? { top: rect.top, height: rect.height } : null
}

/**
 * 自绘 floating-ui offset 中间件（placement 恒为 left-start）：
 * - left-start 下 x 为菜单右缘贴块左缘的坐标，再减去一个横向间隔：
 *   标题块留 24px（折叠箭头占 blockStart-24~-4，两者无缝衔接、零重叠）；
 *   非标题块没有折叠箭头，24px 会变成悬空的空白带——收紧到 4px 贴内容缘；
 * - 纵向对齐「第一行文字高度的中心」：left-start 下 args.y 即引用块顶，
 *   crossAxis = 首行字形中心到块顶的距离 - 菜单半高。
 *   atom 块（无文本）退化为对齐渲染内容中心，crossAxis 封顶 ATOM_CROSS_AXIS_CAP
 *   （内容再高也贴顶侧，与文本块观感一致）；hr 这类矮内容则正中于线条。
 *   注意坐标系陷阱（2026-11-30 实证回归）：args.x/y 是 floating-ui 的
 *   offsetParent 坐标系，而 getClientRects 是视口坐标系——编辑器容器一滚动
 *   两者相差整个 scrollTop，直接相减 chip 会飞出目标块数百像素。
 *   因此这里只做同坐标系的差值测量（lineRect.top - outerRect.top，两个
 *   视口坐标相减得纯距离），再与 args.y 相加，绝不跨系混算。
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
      // 块信息通道（2026-11-30 修正）：reference 经 refs.setPositionReference 包装为
      // 虚拟元素，但 0.57 的虚拟元素保留 contextElement 指向真实 DOM——优先经它
      // 直上 .bn-block-outer（无 id 反查、无坐标系参与）；拿不到再回退 chip 的
      // data 属性反查（覆盖 reference 无 contextElement 的异常路径）。
      // 坐标系陷阱（实证回归）：args.x/y 是 floating-ui 的 offsetParent 坐标系，
      // getClientRects/getBoundingClientRect 是视口坐标系——编辑器容器一滚动两者
      // 相差整个 scrollTop，跨系相减 chip 会飞出目标块数百像素。此处纵向只做
      // 同系差值测量（lineRect.top - blockEl 顶，两个视口坐标相减得纯距离）。
      const floatingEl = args.elements?.floating instanceof HTMLElement ? args.elements.floating : null
      const chip = floatingEl?.querySelector('[data-mc-block-type]') ?? null
      const contentType = chip?.getAttribute('data-mc-block-type')
      const blockId = chip?.getAttribute('data-mc-block-id')
      const reference = args.elements?.reference as { contextElement?: unknown } | null | undefined
      const contextEl = reference?.contextElement instanceof HTMLElement ? reference.contextElement : null
      const doc = floatingEl?.ownerDocument ?? contextEl?.ownerDocument ?? null
      const blockEl =
        contextEl?.closest('.bn-block-outer') ??
        contextEl?.closest('.bn-block') ??
        (blockId && doc ? doc.querySelector(`.bn-block-outer[data-id="${blockId}"], .bn-block[data-id="${blockId}"]`) : null)
      const firstLine = blockEl instanceof HTMLElement ? measureFirstLineRect(blockEl) : null
      // atom 块（hr/图片/公式）无文本节点，退化为渲染内容元素的中心；
      // 高内容封顶 ATOM_CROSS_AXIS_CAP 贴顶侧（高图 chip 不坠半腰），
      // hr 这类矮内容（10px）不受封顶影响，chip 正中于线条。
      const atomContent = firstLine === null && blockEl instanceof HTMLElement ? measureAtomContentRect(blockEl) : null
      const measured = firstLine ?? atomContent
      // 纵向基线是 floating-ui 实际引用的元素（contextEl）顶——left-start 下 args.y
      // 即该矩形顶；拿不到时回退块容器顶（两者在 BN 布局中通常同顶，误差 ≤1px）。
      const baseEl = contextEl ?? (blockEl instanceof HTMLElement ? blockEl : null)
      let crossAxis = 0
      if (measured !== null && baseEl !== null) {
        crossAxis = measured.top - baseEl.getBoundingClientRect().top + measured.height / 2 - SIDE_MENU_HEIGHT / 2
        if (atomContent !== null) {
          crossAxis = Math.min(crossAxis, ATOM_CROSS_AXIS_CAP)
        }
      }
      const gap = contentType === 'heading' ? 24 : 4
      return {
        x: args.x - gap,
        y: args.y + crossAxis
      }
    }
  }
}

// —— 块操作菜单（飞书式弹层） ——

// 宽度按 5 列转换网格最坏行（4 字标签 + 图标）标定：264 时 12px 标签会折行
const MENU_WIDTH = 288
const MENU_GAP = 4
const VIEWPORT_MARGIN = 8
// 菜单估算高度用于下方放不下时的上翻（网格两行+操作行+AI 区五行+padding ≈ 430px）
const MENU_ESTIMATED_HEIGHT = 430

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
  /** AI 功能区条目（块内容作为输入）；空数组不渲染该区 */
  aiEntries?: ReadonlyArray<{ action: string; label: string; icon: string; color?: string }>
  onSelectAi?: (action: string) => void
  /** 自由工作台伴读注入接线（二级目标菜单）；缺省时 AI 行一律直接 onSelectAi */
  companion?: MarkdownSideMenuAiWiring['companion']
  /** 当前块内容的 AI 输入文本（二级菜单注入用） */
  getAiText?: () => string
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
  aiEntries,
  onSelectAi,
  companion,
  getAiText,
  onClose
}: BlockActionMenuProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const [aiSubmenu, setAiSubmenu] = useState<{ action: string; top: number; targets: ReadonlyArray<{ paneId: string; label: string; sublabel: string; logo?: string; kind: 'ai' | 'agent' }> } | null>(null)
  const position = useMemo(() => computeMenuPosition(anchorRect), [anchorRect])
  const currentKey = blockConversionKey(block)
  const convertible = blockConvertible(block)
  // 菜单 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      if (submenuRef.current?.contains(event.target as Node)) return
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
    'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left text-body text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors'

  const runAndClose = (action: () => void) => () => {
    action()
    onClose()
  }

  // 二级目标菜单定位：贴行右侧，右缘放不下时翻转到菜单左侧；宽度与伴读菜单同级 224px
  const SUBMENU_WIDTH = 224
  const submenuLeft =
    position.left + MENU_WIDTH + 6 + SUBMENU_WIDTH <= window.innerWidth
      ? position.left + MENU_WIDTH + 4
      : Math.max(VIEWPORT_MARGIN, position.left - SUBMENU_WIDTH - 4)

  // 非 AI 行 hover 时收回二级菜单（AI 行间切换由各自行 hover 覆盖）
  const dismissSubmenu = (): void => {
    if (aiSubmenu) setAiSubmenu(null)
  }

  const menuContent = (
    <>
      <div
        ref={menuRef}
        role="menu"
        style={{ left: position.left, top: position.top, width: MENU_WIDTH }}
        className={`md-solid-menu fixed z-[95] rounded-xl p-1.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}
        // 菜单内按下不抢编辑器焦点（命令自身驱动编辑器语义）
        onMouseDown={(event) => event.preventDefault()}
      >
        {convertible && (
          /* 5 列 grid 自然流成两行（9 项 → 上行 5 / 下行 4），图标+文字组合保持可扫读 */
          <div className="grid grid-cols-5 gap-1 pb-1.5 mb-1.5 border-b border-black/5 dark:border-white/10" onMouseEnter={dismissSubmenu}>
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
                {item.icon && <AppIcon name={item.icon} size={17} />}
                <span className={`text-label leading-tight whitespace-nowrap ${active ? 'font-medium' : ''}`}>{item.label}</span>
              </button>
            )
          })}
        </div>
      )}
      {/* AI 功能区：整块内容作为输入，平铺在复制/剪切/删除之前（对齐划词右键菜单项集） */}
      {aiEntries && aiEntries.length > 0 && (
        <>
          {convertible && <div className="my-1 border-t border-black/5 dark:border-white/10" />}
          {aiEntries.map((item) => {
            // 自由工作台多目标：hover 展开二级目标菜单（点击不直接执行，避免目标歧义）；
            // 单/零目标或 legacy：点击直走 onSelectAi。判定在事件时实时取数（布局可变）。
            const multiTarget = companion ? companion.getTargets().length >= 2 : false
            return (
              <button
                key={item.action}
                type="button"
                role="menuitem"
                className={`${rowClass} ${aiSubmenu?.action === item.action ? 'bg-black/5 dark:bg-white/10' : ''}`}
                onMouseEnter={(event) => {
                  if (!companion) return
                  const targets = companion.getTargets()
                  if (targets.length >= 2) {
                    const rowRect = event.currentTarget.getBoundingClientRect()
                    setAiSubmenu({ action: item.action, top: rowRect.top, targets })
                  } else if (aiSubmenu) {
                    setAiSubmenu(null)
                  }
                }}
                onClick={() => {
                  if (!companion) {
                    onSelectAi?.(item.action)
                    onClose()
                    return
                  }
                  const text = getAiText?.() ?? ''
                  if (!text) { onClose(); return }
                  // 多目标：点击等同 hover（展开/保持二级菜单），真正注入在二级菜单行；
                  // 单/零目标：直接注入（零目标=新建面板并注入）
                  if (companion.getTargets().length >= 2) return
                  if (companion.resolveAction(item.action, text)) onClose()
                }}
              >
                <AppIcon name={item.icon} size={16} className={item.color ?? 'text-text-secondary'} />
                <span className="flex-1">{item.label}</span>
                {multiTarget && <AppIcon name="chevron_right" size={13} className="text-text-secondary shrink-0" />}
              </button>
            )
          })}
          <div className="my-1 border-t border-black/5 dark:border-white/10" />
        </>
      )}
        <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onCopy)} onMouseEnter={dismissSubmenu}>
          <AppIcon name="content_copy" size={16} className="text-text-secondary" />
          <span className="flex-1">复制</span>
        </button>
        <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onCut)} onMouseEnter={dismissSubmenu}>
          <AppIcon name="content_cut" size={16} className="text-text-secondary" />
          <span className="flex-1">剪切</span>
        </button>
        <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(onDelete)} onMouseEnter={dismissSubmenu}>
          <AppIcon name="delete" size={16} className="text-text-secondary" />
          <span className="flex-1">删除</span>
        </button>
        <div className="my-1 border-t border-black/5 dark:border-white/10" />
        <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(() => onInsert(true))} onMouseEnter={dismissSubmenu}>
          <AppIcon name="arrow_up_to_line" size={16} className="text-text-secondary" />
          <span className="flex-1">在上方添加块</span>
        </button>
        <button type="button" role="menuitem" className={rowClass} onClick={runAndClose(() => onInsert(false))} onMouseEnter={dismissSubmenu}>
          <AppIcon name="arrow_down_to_line" size={16} className="text-text-secondary" />
          <span className="flex-1">在下方添加块</span>
        </button>
      </div>
      {/* 二级注入目标菜单（自由工作台 ≥2 目标时 hover AI 行展开）。
          视觉沿用伴读菜单的 sublabel 两行结构，行为契约一致：只注入不自动发送 */}
      {aiSubmenu && (
        <div
          ref={submenuRef}
          role="menu"
          style={{ left: submenuLeft, top: Math.max(VIEWPORT_MARGIN, Math.min(aiSubmenu.top - 4, window.innerHeight - (aiSubmenu.targets.length * 44 + 60))) }}
          className={`md-solid-menu fixed z-[96] rounded-xl p-1.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
        >
          <div style={{ width: SUBMENU_WIDTH }}>
            {aiSubmenu.targets.map((target) => (
              <button
                key={target.paneId}
                type="button"
                role="menuitem"
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                onMouseEnter={() => companion?.hoverPane?.(target.paneId)}
                onMouseLeave={() => companion?.hoverPane?.(null)}
                onClick={() => {
                  const text = getAiText?.() ?? ''
                  if (text) companion?.injectTo(target.paneId, aiSubmenu.action, text)
                  onClose()
                }}
              >
                {target.logo ? (
                  <img src={target.logo} alt="" className="w-4 h-4 rounded object-contain shrink-0" />
                ) : (
                  <span className="w-4 h-4 rounded bg-indigo-600 text-white flex items-center justify-center shrink-0">
                    <AppIcon name="smart_toy" size={10} />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-label font-medium text-text-primary truncate">{target.label}</span>
                  <span className="block text-caption text-text-secondary truncate">{target.sublabel}</span>
                </span>
              </button>
            ))}
            {companion?.fillUnified && aiSubmenu.targets.filter((t) => t.kind === 'ai').length >= 2 && (
              <>
                <div className="my-1 border-t border-black/5 dark:border-white/10" />
                <button
                  type="button"
                  role="menuitem"
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  onClick={() => {
                    const text = getAiText?.() ?? ''
                    if (text) companion.fillUnified?.(aiSubmenu.action, text)
                    onClose()
                  }}
                >
                  <AppIcon name="arrow_downward" size={15} />
                  <span className="flex-1 text-label font-medium">填入统一发送栏</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )

  return createPortal(menuContent, document.body)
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

  // —— AI 功能区（对齐划词右键菜单 WORKBENCH_AI_SELECTION_ACTIONS，输入为整块内容） ——
  // legacy 工作台：askAi 注入侧边 AI 输入框 / 导图走 pendingMindmapSelection+右侧栏；
  // 自由工作台文件面板：与选区菜单同一契约——收口为伴读注入菜单（绝不自动发送），
  // 无导图表面故不暴露「生成思维导图」。
  // 行为实现全部由装配层经 Context 注入（本模块不依赖 store——headless 测试约束）。
  const aiWiring = useContext(SideMenuAiWiringContext)

  const blockAiText = useCallback((): string => {
    if (!block) return ''
    return blockTextForAi(block as never)
  }, [block])

  const handleSelectAi = useCallback(
    (action: string): void => {
      if (!block || !aiWiring) return
      const text = blockAiText()
      if (!text) return
      const rect = handleRef.current?.getBoundingClientRect()
      if (!rect) return
      aiWiring.onSelect(action, text, rect, block.id)
    },
    [block, blockAiText, aiWiring]
  )

  // 只读态整体不渲染
  if (!block || !isEditable) return null

  const glyph = blockTypeGlyph(block)

  return (
    <>
      {/* 飞书式单 chip：块类型指示 + 拖拽手柄包在同一圆角容器内。
          静止态即带背景描边（沿 MindmapSourceChip 的 chip 语言：白底/细边/轻影），
          hover 底色转实、描边加深，菜单打开期间保持深底深边；
          类型指示仅图标带主色（无底块），与手柄拼合成完整 chip；
          整块 chip 统一交互：点击任意处开菜单、按住任意处拖拽（飞书同形态）；
          类型指示非装饰——菜单打开时即当前块类型，与转换网格高亮项呼应。
          注意：不得在 chip 的 mousedown 上 preventDefault——Chromium 对
          draggable 元素的 mousedown preventDefault 会抑制整个 HTML5 拖拽启动
          （CDP 实证：dragstart 完全不发）；防误选文本由 select-none 承担，
          点击后编辑器失焦由 unfreezeMenu 的聚焦回退覆盖（对齐 BN 原生手柄
          DragHandleButton——同样不做 mousedown 拦截） */}
      <div
        ref={handleRef}
        role="button"
        aria-label="块操作菜单，按住拖拽调整段落位置"
        title="点击打开块操作菜单，按住拖拽调整位置"
        draggable
        data-mc-block-type={block.type ?? ''}
        data-mc-block-id={block.id ?? ''}
        className={`h-6 flex items-center rounded-md border shadow-sm backdrop-blur-sm transition-colors select-none ${
          menuOpen
            ? 'border-black/[0.16] bg-black/[0.06] dark:border-white/25 dark:bg-white/10'
            : 'border-black/[0.08] bg-white/90 hover:border-black/[0.14] hover:bg-white dark:border-white/10 dark:bg-gray-800/90 dark:hover:border-white/20 dark:hover:bg-gray-800'
        } cursor-grab active:cursor-grabbing`}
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
          // 块拖拽 → AI/Agent 输入框注入（w-dragdrop）：
          // BN 自己的 text/plain 来自 turndown（html→md），对项目自定义块
          // （callout/footnote/wikiLink/公式…）会退化丢标记；这里用项目 IR 通道
          // 重新序列化覆写，与块菜单复制/剪切同源同输出。
          // text/html / blocknote/html 不动——编辑器内块重排仍依赖 BN 原生数据。
          const markdown = serializeBlockToMarkdown(block)
          if (markdown) {
            event.dataTransfer.setData('text/plain', markdown)
            event.dataTransfer.setData(MC_MARKDOWN_BLOCK_MIME, '1')
            startMarkdownBlockDrag({ text: markdown, blockType: block.type ?? '' })
          }
        }}
        onDragEnd={() => {
          endMarkdownBlockDrag()
          sideMenuExt.blockDragEnd()
        }}
      >
        {glyph && (
          <span className="h-6 pl-1.5 pr-0.5 flex items-center justify-center">
            <AppIcon name={glyph} size={14} className="text-primary" />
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
          aiEntries={aiWiring && blockAiText() ? aiWiring.entries : []}
          onSelectAi={handleSelectAi}
          companion={aiWiring?.companion}
          getAiText={blockAiText}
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

/** 侧菜单 AI 接线注入点：装配层（MarkdownEditor）提供 wiring 与伴读菜单渲染宿主 */
export function MarkdownSideMenuAiWiringProvider({
  wiring,
  children
}: {
  wiring: MarkdownSideMenuAiWiring | null
  children: React.ReactNode
}): JSX.Element {
  return <SideMenuAiWiringContext.Provider value={wiring}>{children}</SideMenuAiWiringContext.Provider>
}
