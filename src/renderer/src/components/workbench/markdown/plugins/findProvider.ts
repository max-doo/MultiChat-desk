/**
 * 查找替换对接 —— markdown 富文本模式的 provider（对应 Lexical 版
 * WorkbenchFindHighlightPlugin）。共享器件 WorkbenchFindReplaceBar 不依赖
 * 编辑器内核，匹配在 markdown 原文上进行；本模块把命中区间 [start, end)
 * 映射为编辑器选区并滚动定位。
 *
 * 映射经 w6_api 门面 revealMarkdownRange —— markdownOffsetMap 的转义感知/
 * 换行容错/逐字符对应表精确映射（替代 Lexical 版朴素 indexOf 启发式，
 * 是明确的语义升级而非偏差）。门面实例由本模块自建（无状态、走查缓存
 * 随 PM doc 引用失效），getMarkdownSource 由注册方注入（通常
 * store.activeFileContent）。
 *
 * 折叠联动留 registerCollapsedRevealHook 注入点（折叠插件后续波次）：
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

let activeProvider: ActiveProvider | null = null
let activeCollapsedReveal: RevealCollapsedRange | null = null

/** 注册命中折叠区的联动（折叠插件波次调用；返回注销函数） */
export function registerCollapsedRevealHook(hook: RevealCollapsedRange | null): () => void {
  activeCollapsedReveal = hook
  return () => {
    if (activeCollapsedReveal === hook) activeCollapsedReveal = null
  }
}

/**
 * 富文本模式下选中 markdown 区间 [start, end)（provider 注册制的活动实现）。
 * 非富文本态（无注册编辑器）返回 false——与原版 revealRangeInLexical 契约一致。
 */
export function revealRangeInMarkdownEditor(start: number, end: number): boolean {
  if (!activeProvider) return false
  try {
    activeCollapsedReveal?.(start, end)
    return activeProvider.facade.revealMarkdownRange(start, end, activeProvider.getMarkdown())
  } catch {
    return false
  }
}

/**
 * 为编辑器实例创建 reveal 实现并登记为活动 provider；返回注销函数。
 * 同一工作台同时只有一个富文本实例（对齐原版 activeEditor 单例语义）。
 */
export function registerMarkdownFindProvider(
  editor: BlockNoteEditor,
  getMarkdown: () => string
): () => void {
  const facade = createMarkdownEditorFacade(editor, { getMarkdownSource: getMarkdown })
  activeProvider = { facade, getMarkdown }
  return () => {
    if (activeProvider?.facade === facade) activeProvider = null
  }
}
