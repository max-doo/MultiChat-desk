/**
 * SuggestionMenu 触发链路端到端钉死（headless 全真）—— F-0 修复的核心验收。
 *
 * 链路：`/`/`[[`/`@` 键入 → mcInputRules 放行（return false）→ BN SuggestionMenu
 * 插件的 handleTextInput 捕获触发符（插入字符 + setMeta 开启会话）→ 插件状态机
 * apply 接收 meta 建立 session（triggerCharacter/query 空/deleteTriggerCharacter）。
 *
 * headless 覆盖边界：React 侧 Controller 注册（addSuggestionMenu）在测试中手动调用
 * ——与生产 useEffect 注册等价；菜单 UI 的浮动定位/渲染属 DOM 交互，归 CDP 验收。
 * 修复前这组用例全部失败（mcInputRules 全字符接管短路，插件状态机永远收不到 meta）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { SuggestionMenu } from '@blocknote/core/extensions'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import { markdownInputRulesExtension } from './inputRules'

const schema = createMarkdownBnSchema()

function boot(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [{ type: 'paragraph', content: [] }] as never,
    disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts'],
    _tiptapOptions: { extensions: [markdownInputRulesExtension] }
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface SuggestionMenuExtApi {
  addSuggestionMenu: (options: { triggerCharacter: string; shouldOpen?: (tr: unknown) => boolean }) => void
}

function suggestionExt(editor: BlockNoteEditor): SuggestionMenuExtApi {
  return (editor as unknown as { getExtension: (factory: unknown) => unknown }).getExtension(
    SuggestionMenu
  ) as SuggestionMenuExtApi
}

function setCaret(editor: BlockNoteEditor, pos: number): void {
  editor.transact((tr) => {
    (tr as unknown as { setSelection: (s: unknown) => void }).setSelection(
      TextSelection.near((tr as unknown as { doc: { resolve: (p: number) => never } }).doc.resolve(pos) as never, -1)
    )
  })
}

function simulateType(editor: BlockNoteEditor, char: string): void {
  const view = editor.prosemirrorView as unknown as {
    state: { plugins: Array<{ props?: Record<string, unknown> }>; selection: { from: number; to: number } }
    dispatch: (tr: unknown) => void
  }
  const { from, to } = view.state.selection
  let handled = false
  for (const plugin of view.state.plugins) {
    const handler = plugin.props?.handleTextInput as ((v: unknown, f: number, t: number, text: string) => boolean) | undefined
    if (!handler) continue
    if (handler(view, from, to, char)) {
      handled = true
      break
    }
  }
  if (!handled) {
    editor.transact((tr) => {
      (tr as unknown as { insertText: (t: string, f: number, tt: number) => void }).insertText(char, from, to)
    })
  }
}

interface SuggestionPluginStateSnapshot {
  triggerCharacter: string
  deleteTriggerCharacter: boolean
  query: string
}

/** 读取 SuggestionMenuPlugin 的会话状态（undefined = 无活动会话） */
function readSuggestionState(editor: BlockNoteEditor): SuggestionPluginStateSnapshot | undefined {
  const view = editor.prosemirrorView as unknown as {
    state: { plugins: Array<{ key?: string }> }
  }
  for (const plugin of view.state.plugins) {
    if (plugin.key?.startsWith('SuggestionMenuPlugin')) {
      return (plugin as unknown as { getState: (s: unknown) => SuggestionPluginStateSnapshot | undefined }).getState(view.state)
    }
  }
  return undefined
}

function docText(editor: BlockNoteEditor): string {
  const doc = editor.document as Array<{ content?: unknown }>
  const content = doc[0]?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return (content as Array<{ text?: string }>).map((inline) => inline.text ?? '').join('')
  }
  return ''
}

describe('SuggestionMenu 触发链路（F-0 端到端钉死）', () => {
  it('`/` 键入 → 会话开启（triggerCharacter="/"、空查询、触发符入文）', () => {
    const editor = boot()
    suggestionExt(editor).addSuggestionMenu({ triggerCharacter: '/' })
    setCaret(editor, 2)
    simulateType(editor, '/')
    const state = readSuggestionState(editor)
    expect(state).toBeDefined()
    expect(state?.triggerCharacter).toBe('/')
    expect(state?.query).toBe('')
    expect(state?.deleteTriggerCharacter).toBe(true)
    // 触发符照常入文（关闭时删除，deleteTriggerCharacter 语义）
    expect(docText(editor)).toBe('/')
  })

  it('`[[` 键入 → 第二个 `[` 键开启会话（最长匹配优先的多字符触发）', () => {
    const editor = boot()
    suggestionExt(editor).addSuggestionMenu({ triggerCharacter: '[[' })
    setCaret(editor, 2)
    simulateType(editor, '[')
    // 首个 `[`：未构成触发符，无会话
    expect(readSuggestionState(editor)).toBeUndefined()
    expect(docText(editor)).toBe('[')
    simulateType(editor, '[')
    const state = readSuggestionState(editor)
    expect(state).toBeDefined()
    expect(state?.triggerCharacter).toBe('[[')
    expect(docText(editor)).toBe('[[')
  })

  it('`@` 键入 → 会话开启（双链 typeahead 的 @ 触发）', () => {
    const editor = boot()
    suggestionExt(editor).addSuggestionMenu({ triggerCharacter: '@' })
    setCaret(editor, 2)
    simulateType(editor, '@')
    const state = readSuggestionState(editor)
    expect(state).toBeDefined()
    expect(state?.triggerCharacter).toBe('@')
    expect(docText(editor)).toBe('@')
  })

  it('多触发符共存：/ 与 [[ 与 @ 各自独立开启（生产三控制器并存的注册形态）', () => {
    const editor = boot()
    const ext = suggestionExt(editor)
    ext.addSuggestionMenu({ triggerCharacter: '/' })
    ext.addSuggestionMenu({ triggerCharacter: '[[' })
    ext.addSuggestionMenu({ triggerCharacter: '@' })
    setCaret(editor, 2)
    simulateType(editor, '/')
    expect(readSuggestionState(editor)?.triggerCharacter).toBe('/')
  })

  it('未注册触发符的普通字符不开启会话', () => {
    const editor = boot()
    suggestionExt(editor).addSuggestionMenu({ triggerCharacter: '/' })
    setCaret(editor, 2)
    simulateType(editor, 'a')
    expect(readSuggestionState(editor)).toBeUndefined()
    expect(docText(editor)).toBe('a')
  })

  it('触发后继续键入 → 查询随文本累积（会话存续）', () => {
    const editor = boot()
    suggestionExt(editor).addSuggestionMenu({ triggerCharacter: '/' })
    setCaret(editor, 2)
    simulateType(editor, '/')
    expect(readSuggestionState(editor)).toBeDefined()
    simulateType(editor, 'h')
    const state = readSuggestionState(editor)
    expect(state).toBeDefined()
    expect(state?.query).toBe('h')
  })
})
