/**
 * annotationStore ↔ PM Decoration 状态桥（移植 WorkbenchAnnotationPlugin 的对账/投影调度，
 * 替换 MarkNode 语义为 Decoration/position tracker 语义）。
 *
 * 设计依据《markdown-annotation-tiptap-design》：
 * - 对账协议（IPC 载荷/时序/修订号）零变化——本文件只做渲染层侧调度，不触碰 main/preload；
 * - 投影是幂等重建：解析结果 → upsert/remove/reset 三类 meta 动作，重复应用无副作用；
 * - 与 Lexical 版的调度语义逐条对齐：加载管线 token 防串扰、600ms 编辑停止本地解析、
 *   quote/anchor 回灌触发重投影、失焦/flush 持久化、pendingCreate 草稿保护、
 *   source 投影只更新本地状态不回写磁盘；
 * - UI（评论卡/旁注栏）不在本层：bridge 通过 intent 回调外发创建/命中/提示事件，
 *   React 装配层（后续波次）订阅 intents 渲染 AnnotationCommentCard。
 *
 * 内核相关部分（PM 状态读写）与内核无关部分（对账/调度）在本文件内以适配器边界分层：
 * AnnotationBridgeDeps 注入 store/api 适配器，headless 测试可用内存假实现替换。
 */

import type {
  Annotation,
  AnnotationAnchorReason,
  AnnotationAnchorState,
  DocumentResolution
} from '../../../../../../shared/types/annotations'
import { buildAnchorAt, compactWithOffsets } from '../../../../../../shared/utils/annotationAnchors'
import { readConversationSource } from '../../../../../../shared/utils/conversationSource'
import { buildAnnotationTextModel, type AnnotationTextModel, type PmDocLike } from './pmTextModel'
import { TextSelection } from '@tiptap/pm/state'
import {
  getAnnotationPluginState,
  setAnnotationActionOnTr,
  type AnnotationPluginAction,
  type AnnotationTracker
} from './annotationDecorations'
import { resolveAnnotationsOnModel, type AnnotationResolutionResult } from './anchorResolution'

// —————————————————————————————— 依赖适配接口（DI 边界） ——————————————————————————————

/** bridge 依赖的 annotationStore 最小面（真实 zustand store 天然满足） */
export interface AnnotationStoreLike {
  getState(): {
    workspaceRoot: string | null
    relativePath: string | null
    documentAnnotations: Annotation[]
    sourceAnnotations: Annotation[]
    token: number
    resolutionById: Record<string, { state: AnnotationAnchorState; reason?: AnnotationAnchorReason }>
    pendingReveal: {
      workspaceRoot: string
      relativePath: string
      annotationId: string
      nonce: number
    } | null
    setDocumentAnnotations: (items: Annotation[], token: number) => void
    setSourceAnnotations: (items: Annotation[], token: number) => void
    setResolutions: (
      entries: Array<{ id: string; state: AnnotationAnchorState; reason?: AnnotationAnchorReason }>,
      token?: number
    ) => void
    upsertLocal: (annotation: Annotation) => void
    removeLocal: (id: string) => void
    setSelected: (id: string | null) => void
    clearReveal: (nonce?: number) => void
    resetForDocument: (workspaceRoot: string | null, relativePath: string | null, sourceKey: string | null) => void
    setLoading: (loading: boolean) => void
    setError: (error: string | null) => void
  }
  subscribe(listener: () => void): () => void
}

export interface SaveResultLike {
  saved: boolean
  reason?: 'oversized' | 'conflict' | 'error' | 'binary' | 'no-active' | 'read-only'
}

/** bridge 依赖的 workbench store 最小面（pane store / 全局 store 均可适配） */
export interface WorkbenchStoreLike {
  getState(): {
    workspacePath: string | null
    activeFilePath: string | null
    activeFileContent: string
    editorMode: string
    saveActiveFile: () => Promise<SaveResultLike>
    documentAnnotationFlusher: (() => Promise<{ saved: boolean; error?: string }>) | null
    setDocumentAnnotationFlusher: (flusher: (() => Promise<{ saved: boolean; error?: string }>) | null) => void
  }
  subscribe(listener: () => void): () => void
}

export interface IpcResult<T> {
  success: boolean
  data?: T
  error?: string
}

/** annotations IPC 族最小面（window.api.annotations 天然满足） */
export interface AnnotationApiLike {
  listDocument(workspaceRoot: string, relativePath: string): Promise<IpcResult<Annotation[]>>
  listSource(sourceKey: string): Promise<IpcResult<{ annotations: Annotation[] }>>
  reconcileDocument(
    workspaceRoot: string,
    relativePath: string,
    resolutions: DocumentResolution[]
  ): Promise<IpcResult<{ applied: string[]; stale: string[]; skipped: string[]; annotations: Annotation[] }>>
  createDocument(workspaceRoot: string, relativePath: string, annotation: Annotation): Promise<IpcResult<Annotation>>
  updateDocumentComment(
    workspaceRoot: string,
    relativePath: string,
    id: string,
    comment: string,
    baseUpdatedAt: number
  ): Promise<IpcResult<Annotation>>
  reanchorDocument(
    workspaceRoot: string,
    relativePath: string,
    id: string,
    quote: string,
    anchor: Annotation['anchor'],
    baseAnchorRevision: number
  ): Promise<IpcResult<Annotation>>
  deleteDocument(workspaceRoot: string, relativePath: string, id: string): Promise<IpcResult<unknown>>
  upsertSource(sourceKey: string, source: NonNullable<Annotation['source']>, annotation: Annotation): Promise<IpcResult<Annotation>>
  updateSourceComment(sourceKey: string, id: string, comment: string, baseUpdatedAt: number): Promise<IpcResult<Annotation>>
  deleteSource(sourceKey: string, id: string): Promise<IpcResult<unknown>>
  onChanged(listener: (event: {
    scope: 'document' | 'source'
    workspaceRoot?: string
    relativePath?: string
    sourceKey?: string
  }) => void): () => void
}

/** UI intent：React 装配层订阅渲染评论卡/提示（本波次 UI 不改造，仅冻结契约） */
export type AnnotationBridgeIntent =
  | { type: 'create-intent'; id: string; quote: string }
  | { type: 'open-annotation'; id: string; clientX: number; clientY: number }
  | { type: 'blank-click' }
  | { type: 'hint'; text: string }

/** bridge 依赖的编辑器最小面（BlockNoteEditor 结构子集；headless 可用） */
export interface AnnotationEditorLike {
  _tiptapEditor: unknown
  transact(fn: (tr: unknown) => void): void
  onChange(listener: () => void): () => void
}

interface PmStateShape {
  doc: PmDocLike
  selection: {
    anchor: number
    head: number
    empty: boolean
    constructor?: { name?: string }
  }
}

export interface AnnotationBridgeDeps {
  editor: AnnotationEditorLike
  annotationStore: AnnotationStoreLike
  workbenchStore: WorkbenchStoreLike
  api: AnnotationApiLike
  /** UI intent 外发；缺省静默（headless/无 UI 装配） */
  onIntent?: (intent: AnnotationBridgeIntent) => void
  /** 本地解析防抖毫秒（默认 600，对照 Lexical 版） */
  reconcileDelayMs?: number
}

export interface AnnotationBridge {
  dispose(): void
  /** 装配层在 replaceDocument/外部重载后调用（对齐 Lexical 版 workbench:markdown-imported 语义） */
  notifyDocumentReplaced(): void
  /** 从当前选区创建批注（对齐 WORKBENCH_ANNOTATE_COMMAND）；返回草稿 id 或 null */
  createAnnotationFromSelection(): string | null
  /** 用当前选区重新定位既有批注（对齐 WORKBENCH_REANCHOR_COMMAND） */
  reanchorFromSelection(id: string): Promise<void>
  /** 撤回未保存的新建草稿（投影与本地记录一并移除） */
  discardDraft(id: string): void
  /** 删除批注（document/source 分区走各自 IPC） */
  deleteAnnotation(id: string): Promise<boolean>
  /** 保存评论（create 走 createDocument/upsertSource，edit 走 comment-only patch IPC） */
  saveComment(id: string, comment: string, mode: 'create' | 'edit'): Promise<{ saved: boolean; error?: string }>
  /** 立即执行一次本地解析（跳过防抖；测试与手动刷新用） */
  reconcileNow(): void
  /** 持久化对账（失焦/切文件/关窗前调用；save=true 时先存正文） */
  persistResolutions(options?: { save?: boolean }): Promise<{ saved: boolean; error?: string }>
  /** 当前插件 tracker 快照（诊断/测试用） */
  trackerSnapshot(): ReadonlyMap<string, AnnotationTracker> | null
}

// —————————————————————————————— 内部实现 ——————————————————————————————

function pmState(editor: AnnotationEditorLike): PmStateShape {
  return (editor._tiptapEditor as { state: PmStateShape }).state
}

export function createAnnotationBridge(deps: AnnotationBridgeDeps): AnnotationBridge {
  const { editor, annotationStore, workbenchStore, api } = deps
  const reconcileDelay = deps.reconcileDelayMs ?? 600
  const emit = (intent: AnnotationBridgeIntent): void => deps.onIntent?.(intent)
  const hint = (text: string): void => emit({ type: 'hint', text })

  // —— 状态镜像（移植 Lexical 版 readyRef/importedRef/appliedRef/pendingCreateRef 体系） ——
  const ready = { document: false, source: false, token: 0 }
  const imported = { token: 0, version: 0 }
  const applied = { token: 0, version: -1 }
  let pendingCreateId: string | null = null
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  /** 上次投影的输入指纹（对照 Lexical 版 lastProjectedSnapshotRef）：
   *  内容未变时跳过整轮解析——对账回灌等幂等写回不再引发冗余全量重建 */
  let lastProjectionFingerprint = ''

  // —— 文本模型缓存：PM 文档不可变，引用相等即内容相等 ——
  let modelCache: { doc: PmDocLike | null; model: AnnotationTextModel | null } = { doc: null, model: null }
  const currentModel = (): AnnotationTextModel | null => {
    const doc = pmState(editor).doc
    if (modelCache.doc === doc && modelCache.model) return modelCache.model
    const model = buildAnnotationTextModel(doc)
    modelCache = { doc, model }
    return model
  }

  const trackers = (): ReadonlyMap<string, AnnotationTracker> => {
    const state = getAnnotationPluginState(pmState(editor) as object)
    return state?.trackers ?? new Map()
  }

  /** 写入投影动作（meta-only 事务：无 step 不进 undo 历史） */
  const dispatchActions = (actions: AnnotationPluginAction[]): void => {
    if (!actions.length || disposed) return
    editor.transact((tr) => {
      setAnnotationActionOnTr(tr, actions)
    })
  }

  // —————————————————————————————— 投影（applyAnnotations 语义移植） ——————————————————————————————

  const reproject = (): void => {
    if (disposed) return
    const wb = workbenchStore.getState()
    if (wb.editorMode !== 'wysiwyg') return
    const state = annotationStore.getState()
    if (state.workspaceRoot !== wb.workspacePath || state.relativePath !== wb.activeFilePath) return
    if (!ready.document || !ready.source) return
    const token = state.token
    if (ready.token !== token) return
    if (imported.token !== token) return
    if (applied.token === token && applied.version === imported.version) return

    const model = currentModel()
    if (!model) return
    const annotations = [...state.documentAnnotations, ...state.sourceAnnotations]

    const fingerprint = annotations
      .map((item) =>
        [item.id, item.anchorState ?? '', item.quote, item.anchor.exact, item.anchor.occurrence ?? -1].join('')
      )
      .join('')

    if (!annotations.length) {
      // 无批注：清空全部 tracker（若尚有残留）
      if (trackers().size > 0) {
        dispatchActions([{ type: 'reset', entries: [] }])
      }
      applied.token = token
      applied.version = imported.version
      lastProjectionFingerprint = fingerprint
      state.setResolutions([], token)
      return
    }

    if (fingerprint === lastProjectionFingerprint && applied.token === token) {
      applied.version = imported.version
      return
    }

    const results = resolveAnnotationsOnModel(annotations, model, { trackers: trackers() })
    applyResolutionResults(results, annotations)
    applied.token = token
    applied.version = imported.version
    lastProjectionFingerprint = fingerprint

    state.setResolutions(
      results.map(({ id, state: anchorState, reason }) => ({ id, state: anchorState, reason })),
      token
    )
  }

  /**
   * 解析结果 → 投影动作。增量语义：位置与现有 tracker 一致的条目不发 upsert，
   * 让既有 tracker 继续随事务自然映射（保留跨编辑的映射连续性）。
   */
  const applyResolutionResults = (
    results: AnnotationResolutionResult[],
    annotations: Annotation[]
  ): void => {
    const current = trackers()
    const validIds = new Set(annotations.map((item) => item.id))
    const actions: AnnotationPluginAction[] = []

    // 移除已不存在/未定位的投影
    const locatedIds = new Set(
      results.filter((r) => r.fromPos !== undefined && r.toPos !== undefined).map((r) => r.id)
    )
    for (const id of current.keys()) {
      if (!validIds.has(id) || !locatedIds.has(id)) {
        actions.push({ type: 'remove', id })
      }
    }
    // 登记/更新可定位条目
    for (const result of results) {
      if (result.fromPos === undefined || result.toPos === undefined) continue
      const prev = current.get(result.id)
      if (prev && prev.from === result.fromPos && prev.to === result.toPos && !prev.empty) continue
      actions.push({ type: 'upsert', id: result.id, fromPos: result.fromPos, toPos: result.toPos })
    }
    dispatchActions(actions)
  }

  // —————————————————————————————— 解析结果采集（对账输入） ——————————————————————————————

  interface BuiltResolutions {
    resolutions: DocumentResolution[]
    localResolutions: Array<{ id: string; state: AnnotationAnchorState; reason?: AnnotationAnchorReason }>
    projected: Array<Annotation & { resolved: AnnotationResolutionResult }>
  }

  const buildResolutions = (): BuiltResolutions => {
    const state = annotationStore.getState()
    const documentAnnotations = state.documentAnnotations
    const sourceAnnotations = state.sourceAnnotations
    if (!documentAnnotations.length && !sourceAnnotations.length) {
      return { resolutions: [], localResolutions: [], projected: [] }
    }
    const model = currentModel()
    if (!model) return { resolutions: [], localResolutions: [], projected: [] }
    const all = [...documentAnnotations, ...sourceAnnotations]
    const results = resolveAnnotationsOnModel(all, model, { trackers: trackers() })
    const compact = compactWithOffsets(model.text)

    const projected = all.map((annotation) => {
      const resolved = results.find((r) => r.id === annotation.id) ?? {
        id: annotation.id,
        state: 'unlocated' as const,
        reason: 'not-found' as const
      }
      return { ...annotation, resolved }
    })

    const resolutions: DocumentResolution[] = []
    for (const item of projected) {
      if (item.scope !== 'document') continue
      const { resolved } = item
      let quote: string | undefined
      let anchor: Annotation['anchor'] | undefined
      if (resolved.textStart !== undefined && resolved.textEnd !== undefined) {
        quote = model.text.slice(resolved.textStart, resolved.textEnd)
        anchor = buildAnchorAt(model.text, resolved.textStart, resolved.textEnd, 48, compact)
      }
      resolutions.push({
        id: item.id,
        state: resolved.state,
        reason: resolved.reason,
        quote,
        anchor,
        baseAnchorRevision: item.anchorRevision ?? 1
      })
    }
    const localResolutions = projected.map((item) => ({
      id: item.id,
      state: item.resolved.state,
      reason: item.resolved.reason
    }))
    return { resolutions, localResolutions, projected }
  }

  /**
   * 600ms 编辑停止后的本地解析（移植 Lexical 版 scheduleReconcile 语义）：
   * 解析状态 + quote/anchor 回灌本地列表触发重投影——撤销恢复正文但投影缺失时
   * 高亮靠这一步重现；状态跃迁（unlocated → anchored）也必须触发。回灌只改内存。
   */
  const runLocalReconcile = (): void => {
    reconcileTimer = null
    if (disposed) return
    // 新建草稿在保存评论前只存在于本地 store；此时回灌会把草稿从 store 抹掉（对照 Lexical 版竞态防护）
    if (pendingCreateId) return
    const wb = workbenchStore.getState()
    const state = annotationStore.getState()
    if (state.workspaceRoot !== wb.workspacePath || state.relativePath !== wb.activeFilePath) return
    const { localResolutions, projected } = buildResolutions()

    const projectedById = new Map(
      projected.filter((item) => item.scope === 'document').map((item) => [item.id, item])
    )
    const model = currentModel()
    let changed = false
    if (model) {
      changed = state.documentAnnotations.some((item) => {
        const hit = projectedById.get(item.id)
        if (!hit) return false
        const { resolved } = hit
        const nextQuote =
          resolved.textStart !== undefined && resolved.textEnd !== undefined
            ? model.text.slice(resolved.textStart, resolved.textEnd)
            : item.quote
        const nextAnchor =
          resolved.textStart !== undefined && resolved.textEnd !== undefined
            ? buildAnchorAt(model.text, resolved.textStart, resolved.textEnd)
            : item.anchor
        return (
          resolved.state !== item.anchorState ||
          nextQuote !== item.quote ||
          nextAnchor.exact !== item.anchor.exact ||
          nextAnchor.prefix !== item.anchor.prefix ||
          nextAnchor.suffix !== item.anchor.suffix ||
          nextAnchor.occurrence !== item.anchor.occurrence ||
          nextAnchor.offsetHint !== item.anchor.offsetHint
        )
      })
    }
    if (changed && model) {
      state.setDocumentAnnotations(
        state.documentAnnotations.map((item) => {
          const hit = projectedById.get(item.id)
          if (!hit) return item
          const { resolved } = hit
          return {
            ...item,
            anchorState: resolved.state,
            anchorReason: resolved.reason,
            quote:
              resolved.textStart !== undefined && resolved.textEnd !== undefined
                ? model.text.slice(resolved.textStart, resolved.textEnd)
                : item.quote,
            anchor:
              resolved.textStart !== undefined && resolved.textEnd !== undefined
                ? buildAnchorAt(model.text, resolved.textStart, resolved.textEnd)
                : item.anchor
          }
        }),
        state.token
      )
      // 回灌触发重投影（撤销恢复正文但 tracker 坍缩时高亮靠这一步重现）
      imported.version += 1
      reproject()
    }
    state.setResolutions(localResolutions)
  }

  const scheduleReconcile = (): void => {
    if (reconcileTimer) clearTimeout(reconcileTimer)
    reconcileTimer = setTimeout(runLocalReconcile, reconcileDelay)
  }

  // —————————————————————————————— 持久化对账（失焦/flush） ——————————————————————————————

  const persistResolutions = async (options?: { save?: boolean }): Promise<{ saved: boolean; error?: string }> => {
    // 草稿保护（移植 Lexical 版语义）：失焦对账跳过草稿回写，但显式 flush 仍先存正文
    if (pendingCreateId) {
      if (!options?.save) return { saved: true }
      const saved = await workbenchStore.getState().saveActiveFile()
      return saved.saved
        ? { saved: true }
        : { saved: false, error: saved.reason === 'oversized' ? '文档过大，正文未保存' : '正文未保存' }
    }
    const wb = workbenchStore.getState()
    if (!wb.workspacePath || !wb.activeFilePath) return { saved: true }
    const state = annotationStore.getState()
    if (state.workspaceRoot !== wb.workspacePath || state.relativePath !== wb.activeFilePath) {
      return { saved: true }
    }
    const { resolutions } = buildResolutions()
    if (!resolutions.length) return { saved: true }
    if (options?.save) {
      const saved = await wb.saveActiveFile()
      if (!saved.saved) {
        return {
          saved: false,
          error:
            saved.reason === 'oversized'
              ? '文档过大，标注状态未保存'
              : saved.reason === 'conflict'
                ? '文档保存冲突，标注状态未保存'
                : '正文未保存，标注状态未保存'
        }
      }
    }
    try {
      const result = await api.reconcileDocument(wb.workspacePath, wb.activeFilePath, resolutions)
      if (!result.success || !result.data) {
        return { saved: false, error: result.error || '标注状态保存失败' }
      }
      // 草稿可能在对账往返期间创建：合并时保留草稿不被磁盘结果冲掉
      const draftId = pendingCreateId
      const draft = draftId
        ? annotationStore.getState().documentAnnotations.find((item) => item.id === draftId)
        : undefined
      const merged = draft
        ? [...result.data.annotations.filter((item) => item.id !== draft.id), draft]
        : result.data.annotations
      annotationStore.getState().setDocumentAnnotations(merged, annotationStore.getState().token)
      return { saved: true }
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : '标注状态保存失败' }
    }
  }

  // —————————————————————————————— 加载管线（token 防串扰移植） ——————————————————————————————

  let loadLifecycleKey = ''

  const loadAnnotations = (): void => {
    const wb = workbenchStore.getState()
    if (!wb.workspacePath || !wb.activeFilePath || wb.editorMode !== 'wysiwyg') return
    const key = `${wb.workspacePath}\n${wb.activeFilePath}\n${wb.editorMode}`
    if (key === loadLifecycleKey) return
    loadLifecycleKey = key

    const sourceKey = readConversationSource(wb.activeFileContent)?.sourceKey ?? null
    const token = annotationStore.getState().token + 1
    annotationStore.getState().resetForDocument(wb.workspacePath, wb.activeFilePath, sourceKey)
    ready.document = false
    ready.source = !sourceKey
    ready.token = token
    imported.token = token
    imported.version = -1
    applied.token = token
    applied.version = -1

    void api
      .listDocument(wb.workspacePath, wb.activeFilePath)
      .then((result) => {
        if (disposed || ready.token !== token) return
        if (result.success && result.data) {
          annotationStore.getState().setDocumentAnnotations(result.data, token)
        } else if (result.error) {
          annotationStore.getState().setError(result.error)
        }
        ready.document = true
        annotationStore.getState().setLoading(false)
        imported.version += 1
        reproject()
      })
      .catch(() => {
        if (disposed || ready.token !== token) return
        ready.document = true
        annotationStore.getState().setLoading(false)
      })
    if (sourceKey) {
      void api
        .listSource(sourceKey)
        .then((result) => {
          if (disposed || ready.token !== token) return
          if (result.success && result.data) {
            annotationStore.getState().setSourceAnnotations(result.data.annotations, token)
          } else if (result.error) {
            // source 读取失败时跳过清理，保留现有投影（对照 Lexical 版）
            annotationStore.getState().setError(result.error)
            return
          }
          ready.source = true
          imported.version += 1
          reproject()
        })
        .catch(() => {
          if (disposed || ready.token !== token) return
          annotationStore.getState().setError('原文标注读取失败')
        })
    }
  }

  // —————————————————————————————— 选区捕获 ——————————————————————————————

  interface CapturedSelection {
    quote: string
    anchor: Annotation['anchor']
    textStart: number
    textEnd: number
    fromPos: number
    toPos: number
  }

  const captureSelectionAnchor = (): CapturedSelection | null | 'excluded' => {
    const state = pmState(editor)
    const sel = state.selection
    // instanceof 而非 ctor 名字比对（tiptap 封装链下名字是 `_TextSelection`，见 editorFacade 同注）
    if (!(sel instanceof TextSelection) || sel.empty) return null
    const model = currentModel()
    if (!model) return null
    const fromPos = Math.min(sel.anchor, sel.head)
    const toPos = Math.max(sel.anchor, sel.head)
    if (fromPos === toPos) return null
    if (model.touchesExcludedBlock(fromPos, toPos)) return 'excluded'
    const textStart = model.textOffsetAtPmPos(fromPos)
    const textEnd = model.textOffsetAtPmPos(toPos)
    if (textStart === null || textEnd === null || textEnd <= textStart) return null
    const quote = model.text.slice(textStart, textEnd)
    if (!quote.trim()) return null
    return {
      quote,
      anchor: buildAnchorAt(model.text, textStart, textEnd),
      textStart,
      textEnd,
      fromPos,
      toPos
    }
  }

  // —————————————————————————————— 对外命令 ——————————————————————————————

  const createAnnotationFromSelection = (): string | null => {
    const captured = captureSelectionAnchor()
    if (captured === 'excluded') {
      hint('代码块和图片不能标注')
      return null
    }
    if (!captured) {
      hint('无法创建标注，请重新选择文字')
      return null
    }
    const id = crypto.randomUUID()
    const now = Date.now()
    const annotation: Annotation = {
      id,
      scope: 'document',
      quote: captured.quote,
      originalQuote: captured.quote,
      anchor: captured.anchor,
      anchorState: 'anchored',
      anchorRevision: 1,
      lastAnchoredAt: now,
      comment: '',
      createdAt: now,
      updatedAt: now
    }
    // 投影登记直接使用选区 PM 位置——不经文本坐标往返，零误差
    dispatchActions([{ type: 'upsert', id, fromPos: captured.fromPos, toPos: captured.toPos }])
    pendingCreateId = id
    annotationStore.getState().upsertLocal(annotation)
    annotationStore.getState().setSelected(id)
    // 评论卡由 UI 装配层订阅 intent 渲染；保存时才落盘，取消则 discardDraft 撤回
    emit({ type: 'create-intent', id, quote: captured.quote })
    return id
  }

  const reanchorFromSelection = async (id: string): Promise<void> => {
    const wb = workbenchStore.getState()
    if (!wb.workspacePath || !wb.activeFilePath) return
    const annotation = annotationStore.getState().documentAnnotations.find((item) => item.id === id)
    if (!annotation) return
    const captured = captureSelectionAnchor()
    if (!captured || captured === 'excluded') {
      hint('请先选择一段正文文字')
      return
    }
    const saved = await wb.saveActiveFile()
    if (!saved.saved) {
      hint('正文未保存，无法重新定位')
      return
    }
    const result = await api.reanchorDocument(
      wb.workspacePath,
      wb.activeFilePath,
      id,
      captured.quote,
      captured.anchor,
      annotation.anchorRevision ?? 1
    )
    if (!result.success || !result.data) {
      hint(result.error || '重新定位失败')
      return
    }
    annotationStore.getState().upsertLocal(result.data)
    dispatchActions([{ type: 'upsert', id, fromPos: captured.fromPos, toPos: captured.toPos }])
    hint('注释已重新定位')
  }

  const discardDraft = (id: string): void => {
    if (pendingCreateId === id) pendingCreateId = null
    annotationStore.getState().removeLocal(id)
    dispatchActions([{ type: 'remove', id }])
  }

  const deleteAnnotation = async (id: string): Promise<boolean> => {
    const state = annotationStore.getState()
    const annotation = [...state.documentAnnotations, ...state.sourceAnnotations].find(
      (item) => item.id === id
    )
    if (!annotation) return false
    const wb = workbenchStore.getState()
    if (annotation.scope === 'document') {
      if (!wb.workspacePath || !wb.activeFilePath) return false
      const result = await api.deleteDocument(wb.workspacePath, wb.activeFilePath, id)
      if (!result.success) {
        hint(result.error || '删除标注失败')
        return false
      }
    } else {
      if (!annotation.source) {
        hint('原文标注缺少来源信息')
        return false
      }
      const result = await api.deleteSource(annotation.source.key, id)
      if (!result.success) {
        hint(result.error || '删除原文标注失败')
        return false
      }
    }
    if (pendingCreateId === id) pendingCreateId = null
    annotationStore.getState().removeLocal(id)
    dispatchActions([{ type: 'remove', id }])
    return true
  }

  /**
   * 保存评论（对照 Lexical 版 commitComment 的 IPC 语义）：
   * - document 新建先存正文再 createDocument；编辑走 updateDocumentComment 只 patch comment；
   * - source 新建走 upsertSource，编辑走 updateSourceComment；
   * - 成功清除 pendingCreate 保护；失败保留草稿态由 UI 层决定重试。
   */
  const saveComment = async (id: string, comment: string, mode: 'create' | 'edit'): Promise<{ saved: boolean; error?: string }> => {
    const wb = workbenchStore.getState()
    const state = annotationStore.getState()
    const annotation = [...state.documentAnnotations, ...state.sourceAnnotations].find(
      (item) => item.id === id
    )
    if (!annotation) {
      if (pendingCreateId === id) pendingCreateId = null
      return { saved: false, error: '标注草稿已失效，请重新选择文字' }
    }
    const next: Annotation = { ...annotation, comment: comment.trim(), updatedAt: Date.now() }
    const finish = (saved: Annotation): { saved: boolean } => {
      if (pendingCreateId === saved.id) pendingCreateId = null
      annotationStore.getState().upsertLocal(saved)
      return { saved: true }
    }
    if (next.scope === 'document') {
      if (!wb.workspacePath || !wb.activeFilePath) return { saved: false, error: '无活动文档' }
      const saved = await wb.saveActiveFile()
      if (!saved.saved) {
        return { saved: false, error: saved.reason === 'oversized' ? '文档过大，标注未保存' : '正文未保存，标注未写入' }
      }
      const result =
        mode === 'create'
          ? await api.createDocument(wb.workspacePath, wb.activeFilePath, next)
          : await api.updateDocumentComment(wb.workspacePath, wb.activeFilePath, next.id, next.comment, annotation.updatedAt)
      if (result.success && result.data) return finish(result.data)
      return { saved: false, error: result.error || '标注保存失败' }
    }
    if (!next.source) return { saved: false, error: '原文标注缺少来源信息' }
    if (mode === 'create') {
      const result = await api.upsertSource(next.source.key, next.source, next)
      if (result.success && result.data) return finish(result.data)
      return { saved: false, error: result.error || '原文标注保存失败' }
    }
    const result = await api.updateSourceComment(next.source.key, next.id, next.comment, annotation.updatedAt)
    if (result.success && result.data) return finish(result.data)
    return { saved: false, error: result.error || '原文标注保存失败' }
  }

  // —————————————————————————————— 订阅接线 ——————————————————————————————

  // 编辑器变更：docChanged 才触发本地解析调度（meta-only 事务 doc 引用不变，天然不触发——
  // BN onChange 不知道事务来源，这里按 doc 引用比较过滤）
  let lastDoc: PmDocLike = pmState(editor).doc
  const unsubEditor = editor.onChange(() => {
    if (disposed) return
    const doc = pmState(editor).doc
    if (doc === lastDoc) return
    lastDoc = doc
    const state = annotationStore.getState()
    if (!state.documentAnnotations.length && !state.sourceAnnotations.length) return
    scheduleReconcile()
  })

  // workbench 文档/模式切换：驱动加载管线
  const unsubWorkbench = workbenchStore.subscribe(() => {
    if (disposed) return
    loadAnnotations()
  })

  // annotationStore 变更：批注增删改（含磁盘对账回写）触发重投影。
  // 引用比对防环：reproject 内部的 setResolutions 收敛后不再变化，循环自然终止。
  let prevDocAnnotations = annotationStore.getState().documentAnnotations
  let prevSourceAnnotations = annotationStore.getState().sourceAnnotations
  const unsubAnnotations = annotationStore.subscribe(() => {
    if (disposed) return
    const state = annotationStore.getState()
    if (state.documentAnnotations === prevDocAnnotations && state.sourceAnnotations === prevSourceAnnotations) {
      return
    }
    prevDocAnnotations = state.documentAnnotations
    prevSourceAnnotations = state.sourceAnnotations
    // 数据面变化视为新输入版本（对照 Lexical 版 importedRef 语义）
    if (imported.token === state.token) {
      imported.version += 1
    } else {
      imported.token = state.token
      imported.version = 0
    }
    reproject()
  })

  // annotations:changed 广播：其他窗口/会话端的改动重新拉取（对照 Lexical 版 onChanged 订阅）
  const unsubIpc = api.onChanged((event) => {
    if (disposed) return
    const wb = workbenchStore.getState()
    if (
      event.scope === 'document' &&
      event.workspaceRoot === wb.workspacePath &&
      event.relativePath === wb.activeFilePath
    ) {
      const token = annotationStore.getState().token
      void api.listDocument(wb.workspacePath!, wb.activeFilePath!).then((result) => {
        if (result.success && result.data) {
          annotationStore.getState().setDocumentAnnotations(result.data, token)
        }
      })
      return
    }
    const sourceKey = readConversationSource(wb.activeFileContent)?.sourceKey ?? null
    if (event.scope === 'source' && sourceKey && event.sourceKey === sourceKey) {
      const token = annotationStore.getState().token
      void api.listSource(sourceKey).then((result) => {
        if (result.success && result.data) {
          annotationStore.getState().setSourceAnnotations(result.data.annotations, token)
        }
      })
    }
  })

  // flush 注册（对照 Lexical 版 wbStoreApi.setDocumentAnnotationFlusher）
  workbenchStore.getState().setDocumentAnnotationFlusher(() => persistResolutions({ save: true }))

  // 点击命中委托（对照 Lexical 版根元素 click 监听；挂接清单第 7 条）：
  // 命中高亮 span → open-annotation intent；点空白 → blank-click intent（草稿处置归 UI 层）
  let clickCleanup: (() => void) | null = null
  try {
    const view = (editor as { prosemirrorView?: { dom?: HTMLElement } }).prosemirrorView
    const rootDom = view?.dom ?? null
    if (rootDom && typeof rootDom.addEventListener === 'function') {
      const handler = (event: MouseEvent): void => {
        if (disposed) return
        const target = event.target as Element | null
        if (!target || typeof target.closest !== 'function') return
        const hit = target.closest('[data-annotation-id]')
        const hitId = hit?.getAttribute('data-annotation-id')
        if (hitId) {
          const state = annotationStore.getState()
          const exists = [...state.documentAnnotations, ...state.sourceAnnotations].some(
            (item) => item.id === hitId
          )
          if (exists) {
            emit({ type: 'open-annotation', id: hitId, clientX: event.clientX, clientY: event.clientY })
          }
          return
        }
        emit({ type: 'blank-click' })
      }
      rootDom.addEventListener('click', handler)
      clickCleanup = () => rootDom.removeEventListener('click', handler)
    }
  } catch {
    // headless 环境无 DOM：命中委托静默跳过（测试不覆盖 DOM 层）
  }

  // 初始加载
  loadAnnotations()

  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      if (reconcileTimer) clearTimeout(reconcileTimer)
      clickCleanup?.()
      unsubEditor()
      unsubWorkbench()
      unsubAnnotations()
      unsubIpc()
      if (workbenchStore.getState().documentAnnotationFlusher) {
        workbenchStore.getState().setDocumentAnnotationFlusher(null)
      }
      // 编辑器销毁前清空投影，避免残留
      try {
        editor.transact((tr) => {
          setAnnotationActionOnTr(tr, [{ type: 'reset', entries: [] }])
        })
      } catch {
        // 编辑器已销毁时静默
      }
    },
    notifyDocumentReplaced(): void {
      if (disposed) return
      // 模型缓存按 doc 引用失效，无需手动清；全量重建（对照 Lexical 版 markdown-imported 语义）
      imported.version += 1
      applied.version = -1
      // 替换事务已把既有 tracker 映射到无效位置：指纹缓存一并失效，强制整轮重解析
      lastProjectionFingerprint = ''
      reproject()
    },
    createAnnotationFromSelection,
    reanchorFromSelection,
    discardDraft,
    deleteAnnotation,
    saveComment,
    reconcileNow(): void {
      if (reconcileTimer) {
        clearTimeout(reconcileTimer)
        reconcileTimer = null
      }
      runLocalReconcile()
    },
    persistResolutions,
    trackerSnapshot(): ReadonlyMap<string, AnnotationTracker> | null {
      const state = getAnnotationPluginState(pmState(editor) as object)
      return state?.trackers ?? null
    }
  }
}
