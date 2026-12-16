/**
 * 查找替换对接 —— markdown 富文本模式的 provider。
 * 共享器件 WorkbenchFindReplaceBar 不依赖
 * 编辑器内核，匹配在 markdown 原文上进行；本模块把命中区间 [start, end)
 * 映射为编辑器选区并滚动定位。
 *
 * 映射经门面 revealMarkdownRange —— markdownOffsetMap 的转义感知/
 * 换行容错/逐字符对应表精确映射。门面实例由本模块自建（无状态、走查缓存
 * 随 PM doc 引用失效），getMarkdownSource 由注册方注入（通常
 * store.activeFileContent）。
 *
 * 折叠联动走 registerCollapsedRevealHook 注入点：
 * reveal 前以 markdown 偏移区间回调注入者，折叠插件借此展开命中区。
 */
import type { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from '../api/editorFacade'

/** 折叠联动注入点：折叠插件就位后提供回调，命中折叠区在 reveal 前自动展开 */
export type RevealCollapsedRange = (mdStart: number, mdEnd: number) => void

interface ActiveProvider {
  facade: MarkdownEditorFacade
  getMarkdown: () => string
}

const providers = new WeakMap<BlockNoteEditor, ActiveProvider>()
const collapsedRevealHooks = new WeakMap<BlockNoteEditor, RevealCollapsedRange>()

/** 注册命中折叠区的联动（折叠插件波次调用；返回注销函数） */
export function registerCollapsedRevealHook(editor: BlockNoteEditor, hook: RevealCollapsedRange): () => void {
  collapsedRevealHooks.set(editor, hook)
  return () => {
    if (collapsedRevealHooks.get(editor) === hook) collapsedRevealHooks.delete(editor)
  }
}

/**
 * 富文本模式下选中 markdown 区间 [start, end)（provider 注册制的活动实现）。
 * 非富文本态（无注册编辑器）返回 false。
 */
export function revealRangeInMarkdownEditor(editor: BlockNoteEditor, start: number, end: number): boolean {
  const provider = providers.get(editor)
  if (!provider) return false
  try {
    const markdown = provider.getMarkdown()
    collapsedRevealHooks.get(editor)?.(start, end)
    return provider.facade.revealMarkdownRange(start, end, markdown)
  } catch {
    return false
  }
}

/**
 * 为编辑器实例登记独立的 reveal 实现；返回注销函数。
 */
export function registerMarkdownFindProvider(
  editor: BlockNoteEditor,
  getMarkdown: () => string
): () => void {
  const facade = createMarkdownEditorFacade(editor, { getMarkdownSource: getMarkdown })
  providers.set(editor, { facade, getMarkdown })
  return () => {
    if (providers.get(editor)?.facade === facade) providers.delete(editor)
  }
}
