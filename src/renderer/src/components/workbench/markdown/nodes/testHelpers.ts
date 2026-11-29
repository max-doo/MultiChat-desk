/**
 * 测试共享 helper —— 复刻 scratch/spike-blocknote/helpers.ts 的 enablePlugins 补丁。
 * headless 状态下 tiptap v3 的初始 EditorState 不含任何 PM 插件
 * （插件在 createView/mount 时才 reconfigure 进 state，详见 blocknote-spike-report 发现 B），
 * 该补丁手动把 extensionManager.plugins 装进 state，模拟生产环境插件齐全的语义。
 */
import { BlockNoteEditor } from '@blocknote/core'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试 helper 接受任意 schema 的编辑器
export function enablePlugins(editor: BlockNoteEditor<any, any, any>): void {
  const tt = editor._tiptapEditor as unknown as {
    extensionManager: { plugins: unknown[] }
    state: { reconfigure: (opts: { plugins: unknown[] }) => object }
  }
  const plugins = tt.extensionManager.plugins
  const reconfigured = tt.state.reconfigure({ plugins })
  editor.prosemirrorView.updateState(reconfigured as never)
}

/** 快捷创建编辑器并激活插件 */
export function createTestEditor(...args: Parameters<typeof BlockNoteEditor.create>) {
  const editor = BlockNoteEditor.create(...args)
  enablePlugins(editor)
  return editor
}
