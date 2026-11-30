// [multichat-adaptation] 提取自上游 ai/tools.ts 的文档基线簿记（纯编辑机制，无 AI 依赖）。
// 上游 tools.ts 已排除（AI 执行器）；pending-sections 的分相装载流与本模块共享同一 WeakMap。
import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

const docBaseline = new WeakMap<Editor, ProseMirrorNode>()

export function markDocSeen(editor: Editor): void {
  docBaseline.set(editor, editor.state.doc)
}

/** A streamed load tail is not a user edit: appending at the end keeps every block index valid. */
export function carryDocSeen(editor: Editor, before: ProseMirrorNode): void {
  if (docBaseline.get(editor) === before) docBaseline.set(editor, editor.state.doc)
}
