/**
 * 块 key → 渲染 DOM 元素 的解析器（消费方共享器件）。
 *
 * 门面按设计不暴露 DOM（getBoundingClientRect/scrollspy 属视图层），
 * 消费方在这里做一次「内核贴边」：经 prosemirrorView.dom 查询 data-id 属性。
 * BlockNote 给每个块容器渲染 data-id=<nativeId>（facade revealBlock 实证同款依据）；
 * 本模块把 key→nativeId 的映射维护收敛为一个惰性缓存，随编辑器 DOM 结构变化失效。
 *
 * headless 环境（无 prosemirrorView.dom）返回 null，消费方降级即可。
 */

import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'

export interface BlockElementResolver {
  /** 按 facade 块 key 查渲染 DOM；未挂载/headless/块不存在时返回 null */
  resolveElement: (key: string) => HTMLElement | null
  /** 编辑器根 DOM（contextmenu 等事件监听挂点）；headless 为 null */
  rootDom: () => HTMLElement | null
  /** 手动失效（文档外部重载后调用；常规编辑由 MutationObserver 自动失效） */
  invalidate: () => void
  dispose: () => void
}

/** 从编辑器实例取渲染根 DOM（tiptap editorView.dom 即 contenteditable 根） */
function readRootDom(editor: BlockNoteEditor): HTMLElement | null {
  try {
    const view = (editor as { prosemirrorView?: { dom?: HTMLElement } }).prosemirrorView
    return view?.dom ?? null
  } catch {
    return null
  }
}

export function createBlockElementResolver(
  editor: BlockNoteEditor,
  facade: MarkdownEditorFacade
): BlockElementResolver {
  let keyToId: Map<string, string> | null = null
  let observer: MutationObserver | null = null

  const rebuild = (): Map<string, string> => {
    const map = new Map<string, string>()
    for (const block of facade.walkBlocks()) {
      // 后写不覆盖：重复 key 不可能存在（binding key 规则唯一），nativeId 可重复但 key 不重复
      map.set(block.key, block.nativeId)
    }
    keyToId = map
    return map
  }

  const invalidate = (): void => {
    keyToId = null
  }

  const ensureObserver = (): void => {
    if (observer || typeof MutationObserver === 'undefined') return
    const root = readRootDom(editor)
    if (!root) return
    observer = new MutationObserver(() => {
      // 结构/属性任何变化都使映射失效——重建成本 O(块数) 且发生在下次查询时
      invalidate()
    })
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-id'] })
  }

  const resolveElement = (key: string): HTMLElement | null => {
    const root = readRootDom(editor)
    if (!root) return null
    ensureObserver()
    const map = keyToId ?? rebuild()
    const nativeId = map.get(key)
    if (!nativeId) return null
    // data-id 是 BN 渲染块的稳定属性；嵌套块同样携带
    const hit = root.querySelector(`[data-id="${CSS.escape(nativeId)}"]`)
    return hit instanceof HTMLElement ? hit : null
  }

  return {
    resolveElement,
    rootDom: () => readRootDom(editor),
    invalidate,
    dispose: () => {
      observer?.disconnect()
      observer = null
      keyToId = null
    }
  }
}