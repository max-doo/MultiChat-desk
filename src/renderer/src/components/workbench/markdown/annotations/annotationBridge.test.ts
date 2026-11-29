/**
 * annotationBridge 集成实证 —— DI 假 store/api 的最小闭环：
 * - 加载管线：listDocument 到达后投影登记；
 * - 选区创建：createAnnotationFromSelection 捕获 quote/anchor 并登记投影；
 * - 编辑 → reconcileNow → 回灌触发重投影；
 * - discardDraft / deleteAnnotation 移除投影；
 * - persistResolutions 对账载荷携带 baseAnchorRevision；
 * - notifyDocumentReplaced 全量重建。
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../nodes/testHelpers'
import { createAnnotationExtension, getAnnotationPluginState } from './annotationDecorations'
import { buildAnnotationTextModel, type PmDocLike } from './pmTextModel'
import { createAnnotationBridge, type AnnotationBridge, type AnnotationApiLike } from './annotationBridge'
import { buildAnchorAt } from '../../../../../../shared/utils/annotationAnchors'
import type { Annotation } from '../../../../../../shared/types/annotations'

const schema = createMarkdownBnSchema()

function createEditor(blocks: unknown[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never,
    _tiptapOptions: { extensions: [createAnnotationExtension()] } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function textInline(text: string) {
  return { type: 'text', text, styles: {} }
}

// —————————————————————————————— 假 store/api ——————————————————————————————

function makeAnnotation(id: string, quote: string, docText: string): Annotation {
  const start = docText.indexOf(quote)
  const now = Date.now()
  return {
    id,
    scope: 'document',
    quote,
    originalQuote: quote,
    anchor: buildAnchorAt(docText, start, start + quote.length),
    anchorState: 'anchored',
    anchorRevision: 1,
    comment: 'test comment',
    createdAt: now,
    updatedAt: now
  }
}

interface FakeAnnState {
  workspaceRoot: string | null
  relativePath: string | null
  documentAnnotations: Annotation[]
  sourceAnnotations: Annotation[]
  token: number
  resolutionById: Record<string, { state: string }>
  pendingReveal: null
}

function createFakeAnnotationStore() {
  let state: FakeAnnState = {
    workspaceRoot: null,
    relativePath: null,
    documentAnnotations: [],
    sourceAnnotations: [],
    token: 0,
    resolutionById: {},
    pendingReveal: null
  }
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((l) => l())
  const actions = {
    setDocumentAnnotations: (items: Annotation[], token: number) => {
      if (token !== state.token) return
      state = { ...state, documentAnnotations: items }
      notify()
    },
    setSourceAnnotations: (items: Annotation[], token: number) => {
      if (token !== state.token) return
      state = { ...state, sourceAnnotations: items }
      notify()
    },
    setResolutions: (entries: Array<{ id: string; state: string }>, token?: number) => {
      if (typeof token === 'number' && token !== state.token) return
      const resolutionById = { ...state.resolutionById }
      for (const entry of entries) resolutionById[entry.id] = { state: entry.state }
      state = { ...state, resolutionById }
      notify()
    },
    upsertLocal: (annotation: Annotation) => {
      const bucket = annotation.scope === 'document' ? 'documentAnnotations' : 'sourceAnnotations'
      const items = state[bucket]
      const exists = items.some((item) => item.id === annotation.id)
      state = {
        ...state,
        [bucket]: exists ? items.map((item) => (item.id === annotation.id ? annotation : item)) : [...items, annotation]
      }
      notify()
    },
    removeLocal: (id: string) => {
      state = {
        ...state,
        documentAnnotations: state.documentAnnotations.filter((item) => item.id !== id),
        sourceAnnotations: state.sourceAnnotations.filter((item) => item.id !== id)
      }
      notify()
    },
    setSelected: () => undefined,
    clearReveal: () => undefined,
    resetForDocument: (workspaceRoot: string | null, relativePath: string | null) => {
      state = {
        ...state,
        workspaceRoot,
        relativePath,
        documentAnnotations: [],
        sourceAnnotations: [],
        token: state.token + 1
      }
      notify()
    },
    setLoading: () => undefined,
    setError: () => undefined
  }
  return {
    getState: () => ({ ...state, ...actions }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    __set: (partial: Partial<FakeAnnState>) => {
      state = { ...state, ...partial }
      notify()
    }
  }
}

function createFakeWorkbenchStore(overrides: { fileContent: string }) {
  let flusher: (() => Promise<{ saved: boolean }>) | null = null
  const state = {
    workspacePath: 'ws-root',
    activeFilePath: 'doc.md',
    activeFileContent: overrides.fileContent,
    editorMode: 'wysiwyg',
    saveActiveFile: async () => ({ saved: true }),
    get documentAnnotationFlusher() {
      return flusher
    },
    setDocumentAnnotationFlusher: (next: (() => Promise<{ saved: boolean }>) | null) => {
      flusher = next
    }
  }
  const listeners = new Set<() => void>()
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

function createFakeApi(seed: Annotation[]): {
  api: AnnotationApiLike
  reconcileCalls: Array<{ resolutions: unknown[] }>
} {
  const reconcileCalls: Array<{ resolutions: unknown[] }> = []
  const current = seed
  const api: AnnotationApiLike = {
    listDocument: async () => ({ success: true, data: current }),
    listSource: async () => ({ success: true, data: { annotations: [] } }),
    reconcileDocument: async (_ws, _path, resolutions) => {
      reconcileCalls.push({ resolutions: resolutions as unknown[] })
      return { success: true, data: { applied: [], stale: [], skipped: [], annotations: current } }
    },
    createDocument: async (_ws, _path, annotation) => ({ success: true, data: annotation }),
    updateDocumentComment: async () => ({ success: false, error: 'not-implemented' }),
    reanchorDocument: async (_ws, _path, id, quote, anchor) => ({
      success: true,
      data: { ...current.find((a) => a.id === id)!, quote, anchor }
    }),
    deleteDocument: async () => ({ success: true, data: {} }),
    upsertSource: async () => ({ success: false, error: 'not-implemented' }),
    updateSourceComment: async () => ({ success: false, error: 'not-implemented' }),
    deleteSource: async () => ({ success: true, data: {} }),
    onChanged: () => () => undefined
  }
  void current
  return { api, reconcileCalls }
}

// —————————————————————————————— 测试 ——————————————————————————————

const BODY = '第一段包含目标文字还有一些后续内容。'

async function flushMicrotasks(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

describe('annotationBridge: 加载管线与投影', () => {
  let editor: BlockNoteEditor
  let bridge: AnnotationBridge

  beforeEach(() => {
    editor = createEditor([{ type: 'paragraph', content: [textInline(BODY)] }])
  })

  function seedBridge(seed: Annotation[]) {
    const annStore = createFakeAnnotationStore()
    const wbStore = createFakeWorkbenchStore({ fileContent: BODY })
    const { api, reconcileCalls } = createFakeApi(seed)
    bridge = createAnnotationBridge({
      editor: editor as never,
      annotationStore: annStore as never,
      workbenchStore: wbStore as never,
      api,
      reconcileDelayMs: 5
    })
    return { annStore, wbStore, api, reconcileCalls }
  }

  function trackerIds(): string[] {
    const state = getAnnotationPluginState(
      (editor._tiptapEditor as unknown as { state: object }).state
    )
    return state ? [...state.trackers.keys()] : []
  }

  it('listDocument 到达后投影登记（tracker 就位）', async () => {
    const docText = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc).text
    const seed = [makeAnnotation('ann-1', '目标文字', docText)]
    seedBridge(seed)
    await flushMicrotasks(10)
    expect(trackerIds()).toContain('ann-1')
    bridge.dispose()
  })

  it('无批注文档不登记任何 tracker', async () => {
    seedBridge([])
    await flushMicrotasks(10)
    expect(trackerIds()).toHaveLength(0)
    bridge.dispose()
  })

  it('createAnnotationFromSelection 捕获 quote 并登记投影', async () => {
    seedBridge([])
    await flushMicrotasks(10)
    const model = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc)
    const start = model.text.indexOf('目标文字')
    const from = model.pmPosAtOffsetStart(start)!
    const to = model.pmPosAtOffsetEnd(start + 4)!
    ;(editor._tiptapEditor as unknown as { commands: { setTextSelection: (r: { from: number; to: number }) => boolean } })
      .commands.setTextSelection({ from, to })
    const id = bridge.createAnnotationFromSelection()
    expect(id).toBeTruthy()
    expect(trackerIds()).toContain(id!)
    bridge.dispose()
  })

  it('discardDraft 移除草稿投影与本地记录', async () => {
    const { annStore } = seedBridge([])
    await flushMicrotasks(10)
    const model = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc)
    const start = model.text.indexOf('目标文字')
    const from = model.pmPosAtOffsetStart(start)!
    const to = model.pmPosAtOffsetEnd(start + 4)!
    ;(editor._tiptapEditor as unknown as { commands: { setTextSelection: (r: { from: number; to: number }) => boolean } })
      .commands.setTextSelection({ from, to })
    const id = bridge.createAnnotationFromSelection()!
    expect(annStore.getState().documentAnnotations.some((a) => a.id === id)).toBe(true)
    bridge.discardDraft(id)
    expect(trackerIds()).not.toContain(id)
    expect(annStore.getState().documentAnnotations.some((a) => a.id === id)).toBe(false)
    bridge.dispose()
  })

  it('persistResolutions 对账载荷携带 baseAnchorRevision', async () => {
    const docText = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc).text
    const seed = [makeAnnotation('ann-1', '目标文字', docText)]
    const { reconcileCalls } = seedBridge(seed)
    await flushMicrotasks(10)
    const result = await bridge.persistResolutions({ save: true })
    expect(result.saved).toBe(true)
    expect(reconcileCalls.length).toBeGreaterThan(0)
    const resolutions = reconcileCalls[reconcileCalls.length - 1].resolutions as Array<{
      id: string
      baseAnchorRevision: number
      state: string
    }>
    const hit = resolutions.find((r) => r.id === 'ann-1')!
    expect(hit.baseAnchorRevision).toBe(1)
    expect(hit.state).toBe('anchored')
    bridge.dispose()
  })

  it('编辑高亮内文本后 reconcileNow：解析跟随 tracker 映射保持 anchored', async () => {
    const docText = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc).text
    const seed = [makeAnnotation('ann-1', '目标文字', docText)]
    const { annStore } = seedBridge(seed)
    await flushMicrotasks(10)
    expect(trackerIds()).toContain('ann-1')
    // 在高亮前插入文本（区间后移）
    editor.transact((tr) => {
      (tr as { insertText: (t: string, pos?: number) => void }).insertText('前缀', 3)
    })
    bridge.reconcileNow()
    await flushMicrotasks(10)
    const annotation = annStore.getState().documentAnnotations.find((a) => a.id === 'ann-1')!
    expect(annotation.anchorState ?? 'anchored').toBe('anchored')
    // 投影仍在（tracker 跟随映射）
    expect(trackerIds()).toContain('ann-1')
    bridge.dispose()
  })

  it('删除高亮文本后 reconcileNow：进入 unlocated；undo 后再解析恢复 anchored', async () => {
    const docText = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc).text
    const seed = [makeAnnotation('ann-1', '目标文字', docText)]
    const { annStore } = seedBridge(seed)
    await flushMicrotasks(10)
    const state0 = getAnnotationPluginState((editor._tiptapEditor as never as { state: object }).state)!
    const tracker = state0.trackers.get('ann-1')!
    // 删除高亮全文
    editor.transact((tr) => {
      (tr as { delete: (f: number, t: number) => void }).delete(tracker.from, tracker.to)
    })
    bridge.reconcileNow()
    await flushMicrotasks(10)
    let annotation = annStore.getState().documentAnnotations.find((a) => a.id === 'ann-1')!
    // quote 已不在文中 → unlocated
    expect(['unlocated', 'ambiguous']).toContain(annotation.anchorState)
    // undo 恢复文本 → tracker 原位复活 → 再解析恢复 anchored
    editor.undo()
    bridge.reconcileNow()
    await flushMicrotasks(10)
    annotation = annStore.getState().documentAnnotations.find((a) => a.id === 'ann-1')!
    expect(annotation.anchorState).toBe('anchored')
    expect(trackerIds()).toContain('ann-1')
    bridge.dispose()
  })

  it('saveComment(create) 落盘后清除草稿保护并保留投影', async () => {
    seedBridge([])
    await flushMicrotasks(10)
    const model = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc)
    const start = model.text.indexOf('目标文字')
    const from = model.pmPosAtOffsetStart(start)!
    const to = model.pmPosAtOffsetEnd(start + 4)!
    ;(editor._tiptapEditor as unknown as { commands: { setTextSelection: (r: { from: number; to: number }) => boolean } })
      .commands.setTextSelection({ from, to })
    const id = bridge.createAnnotationFromSelection()!
    const result = await bridge.saveComment(id, '这是一条评论', 'create')
    expect(result.saved).toBe(true)
    expect(trackerIds()).toContain(id)
    bridge.dispose()
  })

  it('saveComment(create) 失败时保留草稿（投影与 pendingCreate 不丢）', async () => {
    seedBridge([])
    await flushMicrotasks(10)
    const model = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc)
    const start = model.text.indexOf('目标文字')
    const from = model.pmPosAtOffsetStart(start)!
    const to = model.pmPosAtOffsetEnd(start + 4)!
    ;(editor._tiptapEditor as unknown as { commands: { setTextSelection: (r: { from: number; to: number }) => boolean } })
      .commands.setTextSelection({ from, to })
    const id = bridge.createAnnotationFromSelection()!
    // edit 模式对不存在记录走 updateDocumentComment（fake 返回 not-implemented 失败）
    const result = await bridge.saveComment(id, '评论', 'edit')
    expect(result.saved).toBe(false)
    expect(trackerIds()).toContain(id)
    bridge.dispose()
  })
  it('notifyDocumentReplaced 触发全量重投影', async () => {
    const docText = buildAnnotationTextModel((editor._tiptapEditor as never as { state: { doc: PmDocLike } }).state.doc).text
    const seed = [makeAnnotation('ann-1', '目标文字', docText)]
    seedBridge(seed)
    await flushMicrotasks(10)
    expect(trackerIds()).toContain('ann-1')
    bridge.notifyDocumentReplaced()
    await flushMicrotasks(6)
    // 文档未变：重投影幂等——tracker 仍在且位置一致
    expect(trackerIds()).toContain('ann-1')
    bridge.dispose()
  })
})
