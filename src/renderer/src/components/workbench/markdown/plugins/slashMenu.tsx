/**
 * slash 菜单 —— 本项目的新增交互（原版 Lexical 没有 slash 菜单，只有拖拽手柄 `+` 菜单）。
 *
 * 按 BlockNote 默认形态启用并中文化（架构契约 §8.7 + 清单 §5.2 借鉴结论）：
 * - 项集基于 getDefaultSlashMenuItems（BN 原生插入语义），按原版 `+` 菜单逐项覆盖：
 *   中文标题逐字对齐原版（正文段落/标题 N/表格/有序列表/无序列表/待办清单/引用/
 *   代码块/分割线/公式块），`aliases` 移植原版关键词表（中英文）；
 * - 公式项先弹 LaTeX 编辑层再插入（原版 `+` 菜单唯一延迟插入项的语义）；
 * - slash 触发与 markdown 输入规则无冲突（`/` 不是任何 transformer 的触发字符，
 *   BN 菜单只在敲下 `/` 时开一次会话）。
 *
 * 侧菜单：BN 默认 SideMenu（拖拽手柄 + 加号）由装配层开启（见交付报告挂接清单），
 * 中文文案经 zh dictionary；加号菜单项即 slash 同一套字典项，无需重复注册。
 */
import { useCallback, useMemo, useState } from 'react'
import { useBlockNoteEditor, SuggestionMenuController } from '@blocknote/react'
import type { DefaultReactSuggestionItem } from '@blocknote/react'
import { filterSuggestionItems, getDefaultSlashMenuItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core/extensions'
import type { BlockNoteEditor } from '@blocknote/core'
import { MarkdownEquationEditor } from './equationInteractions'

/** 原版 `+` 菜单关键词表（逐字移植 WorkbenchDraggableBlockPlugin） */
const SLASH_ITEM_OVERRIDES: Record<string, { title: string; keywords: string[] }> = {
  paragraph: { title: '正文段落', keywords: ['paragraph', 'p', 'text', '正文', '段落'] },
  heading: { title: '标题 1', keywords: ['heading', 'header', 'h1', '标题1'] },
  heading_2: { title: '标题 2', keywords: ['heading', 'header', 'h2', '标题2'] },
  heading_3: { title: '标题 3', keywords: ['heading', 'header', 'h3', '标题3'] },
  table: { title: '表格', keywords: ['table', 'grid', 'spreadsheet', 'rows', 'columns', '表格'] },
  numbered_list: { title: '有序列表', keywords: ['numbered list', 'ordered list', 'ol', '有序'] },
  bullet_list: { title: '无序列表', keywords: ['bulleted list', 'unordered list', 'ul', '无序'] },
  check_list: { title: '待办清单', keywords: ['check list', 'todo list', '待办'] },
  quote: { title: '引用', keywords: ['block quote', 'quote', '引用'] },
  code_block: { title: '代码块', keywords: ['javascript', 'python', 'js', 'codeblock', '代码'] },
  divider: { title: '分割线', keywords: ['horizontal rule', 'divider', 'hr', '分割线'] }
}

type SlashItem = DefaultReactSuggestionItem & { key?: string }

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

export function MarkdownSlashMenu(): JSX.Element {
  const editor = useBlockNoteEditor()
  const [equationEdit, setEquationEdit] = useState<{ anchorRect: DOMRect } | null>(null)
  const items = useMemo<SlashItem[]>(() => {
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
      result.push({
        ...item,
        title: override.title,
        aliases: override.keywords
      })
    }
    result.push({
      key: 'equation_block',
      title: '公式块',
      aliases: ['equation', 'formula', 'latex', 'katex', 'math', '公式', '数学'],
      group: result[0]?.group,
      onItemClick: () => {
        setEquationEdit({ anchorRect: selectionAnchorRect(editor as unknown as BlockNoteEditor) })
      }
    })
    return result
  }, [editor])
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
      <SuggestionMenuController triggerCharacter="/" getItems={getItems} />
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
