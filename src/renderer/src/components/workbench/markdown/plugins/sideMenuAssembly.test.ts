/**
 * 侧菜单（拖拽手柄 + `+`）装配契约钉死（headless）—— F-3 修复的验收。
 *
 * 拖拽手柄与 `+` 菜单的实际 DOM 交互（悬停显隐/浮动定位/HTML5 拖拽/落点光标）
 * 超出 headless 覆盖范围，归 CDP 验收；本文件钉死的是契约正确性：
 * - SideMenuExtension 在编辑器扩展注册表中存在，且暴露自定义组件消费的全部 API
 *   （blockDragStart/blockDragEnd/freezeMenu/unfreezeMenu/setMenuElement/store）；
 * - SuggestionMenuExtension 暴露 openSuggestionMenu（`+` 按钮唤起 slash 菜单的通道）；
 * - SideMenu 的状态 store 形态（show/block）与菜单冻结机制；
 * - 自定义组件渲染所需的导出形态（见 slashMenuAssembly.test.ts 的装配断言）。
 *
 * 修复前的失败形态：BlockNoteViewRaw sideMenu={true} 依赖 ComponentsContext（皮肤），
 * 未注入时 defaultUIProps 计算恒 false——侧菜单 controller 根本不挂载，手柄/`+` 全灭。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { SuggestionMenu, SideMenuExtension } from '@blocknote/core/extensions'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'

const schema = createMarkdownBnSchema()

function boot(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      { type: 'paragraph', content: [{ type: 'text', text: 'a', styles: {} }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'b', styles: {} }] }
    ] as never,
    disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts']
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface SideMenuExtApi {
  blockDragStart: (event: { dataTransfer: DataTransfer | null; clientY: number }, block: unknown) => void
  blockDragEnd: () => void
  freezeMenu: () => void
  unfreezeMenu: () => void
  hideMenuIfNotFrozen: () => void
  setMenuElement: (element: HTMLElement | undefined) => void
  menuFrozen: boolean
  store: {
    setState: (state: unknown) => void
    getState?: () => unknown
  }
}

function sideMenuExt(editor: BlockNoteEditor): SideMenuExtApi {
  return (editor as unknown as { getExtension: (factory: unknown) => unknown }).getExtension(
    SideMenuExtension
  ) as SideMenuExtApi
}

describe('侧菜单扩展契约（F-3 钉死）', () => {
  it('SideMenuExtension 存在于编辑器扩展注册表并暴露完整 API 面', () => {
    const editor = boot()
    const ext = sideMenuExt(editor)
    expect(ext).toBeDefined()
    // 自定义拖拽手柄消费的 API
    expect(typeof ext.blockDragStart).toBe('function')
    expect(typeof ext.blockDragEnd).toBe('function')
    // Controller 定位/悬停意图管线消费的 API
    expect(typeof ext.setMenuElement).toBe('function')
    expect(typeof ext.freezeMenu).toBe('function')
    expect(typeof ext.unfreezeMenu).toBe('function')
    expect(typeof ext.hideMenuIfNotFrozen).toBe('function')
    // 状态 store（show/block 订阅源）
    expect(ext.store).toBeDefined()
    expect(typeof ext.store.setState).toBe('function')
  })

  it('菜单冻结机制：freezeMenu 后 menuFrozen 为 true（unfreezeMenu 依赖编辑器 DOM 挂载，headless 不测）', () => {
    const editor = boot()
    const ext = sideMenuExt(editor)
    expect(ext.menuFrozen).toBe(false)
    ext.freezeMenu()
    expect(ext.menuFrozen).toBe(true)
  })

  it('SuggestionMenu 暴露 openSuggestionMenu（`+` 按钮唤起 slash 菜单的通道）', () => {
    const editor = boot()
    const ext = (editor as unknown as { getExtension: (factory: unknown) => unknown }).getExtension(SuggestionMenu) as {
      openSuggestionMenu: unknown
      addSuggestionMenu: unknown
      closeMenu: unknown
    }
    expect(ext).toBeDefined()
    expect(typeof ext.openSuggestionMenu).toBe('function')
    expect(typeof ext.addSuggestionMenu).toBe('function')
    expect(typeof ext.closeMenu).toBe('function')
  })

  it('`+` 按钮插入语义实证：insertBlocks before/after + setTextCursorPosition 可用', () => {
    const editor = boot()
    const doc = editor.document as Array<{ type: string; content?: unknown }>
    const target = doc[0]
    // after：原版默认（非空块下方插入）
    const insertedAfter = editor.insertBlocks([{ type: 'paragraph' }] as never, target as never, 'after')[0]
    expect(insertedAfter).toBeDefined()
    expect((editor.document as unknown[]).length).toBe(3)
    editor.setTextCursorPosition(insertedAfter as never)
    // before：Alt+点击（上方插入）
    const insertedBefore = editor.insertBlocks([{ type: 'paragraph' }] as never, target as never, 'before')[0]
    expect((editor.document as unknown[]).length).toBe(4)
    expect(insertedBefore).toBeDefined()
  })
})
