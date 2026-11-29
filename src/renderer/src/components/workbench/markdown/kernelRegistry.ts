/**
 * 活动 markdown 内核注册表 —— 装配缝（consumer 波次的统一消费入口）。
 *
 * 语义（w8 第四阶段时序裁决）：
 * - editor 与 facade 成对换绑为同一快照对象（useSyncExternalStore 引用稳定语义）；
 * - 编辑器随文件切换重建时快照原子换绑并通知——消费方（工具栏/大纲/gutter/划词菜单）
 *   经 subscribe+getSnapshot 做 state 化跟随，绝不做一次性读取（首帧必为 null）；
 * - **按 pane 分键**：绑定以 pane store api 对象为键——自由工作台多文件面板并存时
 *   各 pane 编辑器/消费方严格隔离（对照 Lexical 版 composer context 的 per-pane 语义）；
 *   legacy 单编辑器路径走 legacy store api 键，语义与旧全局单例一致；
 * - 监听器集合独立于绑定生命周期（编辑器未挂载前订阅不丢失，文件切换换绑通知必达）；
 * - 独立成模块：WorkbenchEditor 与 MarkdownEditor 共享而不经组件文件中转，
 *   headless 可直接实证注册语义。
 */
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from './api/editorFacade'
import type { AnnotationBridge } from './annotations/annotationBridge'

/** 活动内核快照（editor + facade 成对；引用即身份） */
export interface ActiveMarkdownKernel {
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  /** 批注桥，w8 装配链；旁注栏/导出等消费方经快照取用，随快照换绑自然失效 */
  bridge?: AnnotationBridge
}

/** pane 标识键（useWorkbenchPaneStoreApi() 返回值——结构自由，仅作身份引用） */
export type MarkdownKernelScopeKey = object

interface KernelEntry {
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  bridge: AnnotationBridge | undefined
  snapshot: ActiveMarkdownKernel
}

const entries = new WeakMap<MarkdownKernelScopeKey, KernelEntry>()
const listenersByKey = new WeakMap<MarkdownKernelScopeKey, Set<() => void>>()

function listenersFor(key: MarkdownKernelScopeKey): Set<() => void> {
  let listeners = listenersByKey.get(key)
  if (!listeners) {
    listeners = new Set()
    listenersByKey.set(key, listeners)
  }
  return listeners
}

function notify(key: MarkdownKernelScopeKey): void {
  listenersByKey.get(key)?.forEach((listener) => listener())
}

// —— DEV 调试辅助：装配侧 bind/unbind 同步最新快照引用（仅验收用，不参与生产逻辑） ——
let debugLatestSnapshot: ActiveMarkdownKernel | null = null

/** 装配侧（MarkdownEditor）绑定 */
export function bindActiveMarkdownKernel(
  key: MarkdownKernelScopeKey,
  editor: BlockNoteEditor,
  facade: MarkdownEditorFacade,
  bridge?: AnnotationBridge
): void {
  entries.set(key, { editor, facade, bridge, snapshot: { editor, facade, ...(bridge ? { bridge } : {}) } })
  debugLatestSnapshot = entries.get(key)?.snapshot ?? null
  notify(key)
}

/** 装配侧解绑；仅当解绑的是当前绑定实例时生效（防旧实例清理误伤新绑定） */
export function unbindActiveMarkdownKernel(key: MarkdownKernelScopeKey, editor: BlockNoteEditor): void {
  const entry = entries.get(key)
  if (!entry || entry.editor !== editor) return
  entries.delete(key)
  debugLatestSnapshot = null
  notify(key)
}

/** useSyncExternalStore 的 subscribe 端（按 pane 键；编辑器未挂载前订阅同样保留） */
export function subscribeActiveMarkdownKernel(key: MarkdownKernelScopeKey, listener: () => void): () => void {
  const listeners = listenersFor(key)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** useSyncExternalStore 的 getSnapshot 端；未挂载/已解绑时为 null */
export function getActiveMarkdownKernelSnapshot(key: MarkdownKernelScopeKey): ActiveMarkdownKernel | null {
  return entries.get(key)?.snapshot ?? null
}

/** 活动 markdown 编辑器实例；未挂载时返回 null（一次性读取仅供调试，消费方用订阅） */
export function getActiveMarkdownBnEditor(key: MarkdownKernelScopeKey): BlockNoteEditor | null {
  return entries.get(key)?.editor ?? null
}

/** 活动编辑器门面（w6 契约）；未挂载时返回 null */
export function getActiveMarkdownEditorFacade(key: MarkdownKernelScopeKey): MarkdownEditorFacade | null {
  return entries.get(key)?.facade ?? null
}

// 开发态调试/验收钩子：CDP 行为验证必须经由应用真实加载路径暴露的同一实例
// （vite 下裸 import() 拿到的是幻影模块副本，与 workbenchStore 的既有钩子同一模式）。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const win = window as unknown as {
    __markdownKernel?: {
      getSnapshot: typeof getActiveMarkdownKernelSnapshot
      getAnySnapshot: () => ActiveMarkdownKernel | null
    }
  }
  win.__markdownKernel = {
    getSnapshot: getActiveMarkdownKernelSnapshot,
    /** CDP 调试用：WeakMap 不可枚举，返回首个活绑定的快照（单编辑器场景唯一解） */
    getAnySnapshot: (): ActiveMarkdownKernel | null => debugLatestSnapshot
  }
}
