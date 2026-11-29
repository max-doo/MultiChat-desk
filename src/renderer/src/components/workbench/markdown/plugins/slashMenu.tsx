/**
 * slash 菜单 + 侧菜单（拖拽手柄/`+`）—— 本项目的新增交互（原版 Lexical 没有 slash
 * 菜单，侧菜单为原版拖拽手柄 `+` 菜单的等价物）。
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
 * 侧菜单对齐原版 WorkbenchDraggableBlockPlugin 的两按钮形态：
 * - `+`：空块原位打开 slash 菜单；非空块在其后插入空段落再打开；Alt+点击在上方插入
 *   （原版 "点击下方插入新内容（Alt+点击在上方插入）"）；
 * - 拖拽手柄：原生 HTML5 拖拽接 SideMenuExtension.blockDragStart/blockDragEnd
 *   （BN 原生多块拖拽/落点光标管线），无下拉菜单（原版手柄亦无，对齐而非简化）。
 * - 只读态整体不渲染（对齐原版 useLexicalEditable 语义）。
 */
import { useCallback, useMemo, useState } from 'react'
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

// —————————————————————————————— 侧菜单（拖拽手柄 + `+`） ——————————————————————————————

interface SideMenuExt {
  blockDragStart: (event: { dataTransfer: DataTransfer | null; clientY: number }, block: unknown) => void
  blockDragEnd: () => void
}

interface SuggestionMenuExt {
  openSuggestionMenu: (triggerCharacter: string, pluginState?: { deleteTriggerCharacter?: boolean }) => void
}

/**
 * 自定义侧菜单组件（SideMenuController 的 sideMenu prop）—— 两按钮复刻原版形态。
 * 定位/显隐/悬停意图管线全部由 BN 原生 SideMenuController + SideMenuExtension 承担。
 */
function MarkdownSideMenu(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const sideMenuExt = useExtension(SideMenuExtension as never) as unknown as SideMenuExt
  const suggestionMenuExt = useExtension(SuggestionMenu as never) as unknown as SuggestionMenuExt
  const block = useExtensionState(SideMenuExtension as never, {
    selector: (state: { block?: unknown } | undefined) => state?.block
  } as never) as { type?: string; content?: unknown } | undefined
  const isEditable = useEditorState({
    editor: editor as never,
    selector: (snapshot: { editor?: { isEditable?: boolean } | null }) => snapshot.editor?.isEditable ?? false
  } as never) as boolean

  const openInsertMenu = useCallback(
    (insertBefore: boolean): void => {
      if (!block) return
      const content = (block as { content?: unknown }).content
      // 空块原位复用仅限 inline 内容块（空数组）；atom 块（hr/图片/公式，content 为
      // undefined）不可承载光标——对齐 BN AddBlockButton 语义，在其下方插入新段落
      const isEmpty = Array.isArray(content) && content.length === 0
      const bnEditor = editor as unknown as BlockNoteEditor
      if (!insertBefore && isEmpty) {
        // 空块：原位打开 slash 菜单（BN AddBlockButton 语义，无冗余段落产生）
        bnEditor.setTextCursorPosition(block as never)
        suggestionMenuExt.openSuggestionMenu('/')
        return
      }
      // 非空块默认在下方插入新段落；Alt+点击在上方插入（原版语义）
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

  // 只读态整体不渲染（对齐原版 useLexicalEditable 语义）
  if (!block || !isEditable) return null

  const buttonClass =
    'w-7 h-7 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10 transition-colors'

  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        title="点击下方插入新内容（Alt+点击在上方插入）"
        className={buttonClass}
        // mousedown 阻止默认行为保编辑器焦点（菜单组件的通行做法）
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => openInsertMenu(event.altKey)}
      >
        <AppIcon name="add" size={19} />
      </button>
      <div
        role="button"
        aria-label="按住拖拽调整段落位置"
        title="按住拖拽调整段落位置"
        draggable
        className={`${buttonClass} cursor-grab active:cursor-grabbing`}
        onDragStart={(event) => {
          sideMenuExt.blockDragStart({ dataTransfer: event.dataTransfer, clientY: event.clientY }, block)
        }}
        onDragEnd={() => sideMenuExt.blockDragEnd()}
      >
        <AppIcon name="drag_indicator" size={19} />
      </div>
    </div>
  )
}

/** 侧菜单挂接：BN 原生 Controller（悬停显隐/浮动定位/拖拽落点管线）+ 自定义两按钮组件 */
export function MarkdownSideMenuController(): JSX.Element {
  return <SideMenuController sideMenu={MarkdownSideMenu} />
}
