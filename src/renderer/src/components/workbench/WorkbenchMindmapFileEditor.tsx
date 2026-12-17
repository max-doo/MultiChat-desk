import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationMindmap, MindmapCandidate, MindmapTask } from '../../../../shared/types/notes'
import { parseMindmapFile, isMindmapId } from '../../../../shared/utils/mindmapFile'
import { mergeMindmapCandidate, normalizeMindmapNewlines } from '../../../../shared/utils/mindmapEdits'
import { isBlankMindmapContent } from '../../../../shared/utils/mindmap'
import { MindmapEditor } from '../ConversationMindmapPanel'
import type { MindmapEditorRef } from '../ConversationMindmapPanel'
import type { LocalMindmapPanelRef } from '../LocalMindmapPanel'
import MindmapComposer from '../MindmapComposer'
import MindmapActionsMenu from '../MindmapActionsMenu'
import MindmapSourceChip from '../MindmapSourceChip'
import CustomDropdown from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import { downloadMindmapMarkdown, exportMindmapFreemind } from '../../utils/mindmapExport'
import { useWorkbenchStore } from '../../store/workbenchStore'
import type { SaveActiveFileResult } from '../../store/workbenchStore'
import { useFilePaneId, useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import { useAppStore } from '../../store/appStore'
import { openConversationInLayout } from '../free-workbench/openConversationInLayout'
import { resolveSourceConversation } from '../../utils/noteSourceConversation'
import { resolveVaultDocumentMaterial, DOCUMENT_MATERIAL_EXTENSIONS } from '../../utils/mindmapDocumentMaterial'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import type { ResolvedAppTheme } from '../../../../shared/types/appAppearance'

/**
 * 文件面板打开 `.mindmap.md` 的导图编辑视图：
 * - 画布（含导图/大纲切换）渲染正文，frontmatter 不进编辑区；
 * - 库成员资格由 frontmatter id 决定（导图可在工作区任意位置，不限 mindmaps/）：
 *   有合法 id 走 mindmaps:update 按 id 寻址管线；缺 id 走 workbench:mindmap-save 就地写盘，第一次保存分配 id（保存即收养）；
 * - 挂载时注册 mindmapSaveHandler 接管 Ctrl+S/切标签保存（冲刷防抖），通用文本写盘链对 mindmap 类别已拒写兜底；
 * - 订阅 notes:changed：外部软件/其他面板改动文件时，非编辑态自动重载画布，
 *   编辑态（画布有未同步编辑）不动，交给画布的版本戳/正文比对冲突出口。
 */
export default function WorkbenchMindmapFileEditor({ isActive = true, theme }: { isActive?: boolean; theme: ResolvedAppTheme }): JSX.Element {
  const workspacePath = useWorkbenchStore(state => state.workspacePath)
  const activeFilePath = useWorkbenchStore(state => state.activeFilePath)
  const activeFileContent = useWorkbenchStore(state => state.activeFileContent)
  const fileTree = useWorkbenchStore(state => state.fileTree)
  // 命令式调用必须走 pane 作用域实例：useWorkbenchStore.getState()/setState 静态绑定 legacy store，
  // 自由工作台文件面板里写 handler/activeFileContent 会落到未使用的实例上。
  const wbStoreApi = useWorkbenchPaneStoreApi()
  // 自由工作台文件面板内为 paneId，legacy（文档工作台）为 null：
  // 会话来源的打开路由按宿主分流——legacy 没有 free 布局，openConversationInLayout 恒不命中。
  const filePaneId = useFilePaneId()
  const editorRef = useRef<MindmapEditorRef | null>(null)
  const panelRef = useRef<LocalMindmapPanelRef | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  /** 画布最近一次与磁盘同步的内容：外部变更重载时用它区分「自己的回声」与真实外部改动。 */
  const lastSyncedRef = useRef<{ markdown: string; updatedAt?: number } | null>(null)

  const parsed = useMemo(() => parseMindmapFile(activeFileContent), [activeFileContent])
  const body = useMemo(() => normalizeMindmapNewlines(parsed.body), [parsed.body])
  const frontmatter = parsed.frontmatter
  const hasId = isMindmapId(frontmatter.id)
  // 未收养（缺 id）文件给临时展示 id：第一次保存后由回执的真实 id 替换。
  const [adoptedId, setAdoptedId] = useState<string | null>(null)
  useEffect(() => {
    setAdoptedId(null)
    lastSyncedRef.current = null
  }, [activeFilePath])

  // ── composer 状态机（文件标签页变体：generate 只提供工作区文档一档来源）──
  // 草稿缓存键为文件路径；与库面板/legacy 面板共享同一 composerDrafts 键空间不会碰撞（路径≠导图 id）。
  const composerDraftsRef = useRef(new Map<string, { generate: string; modify: string }>())
  const composerFileDrafts = composerDraftsRef.current
  const models = useAppStore(state => state.models)
  const savedPlatform = useAppStore(state => state.mindmapPlatformId)
  const setMindmapPlatformId = useAppStore(state => state.setMindmapPlatformId)
  const [platform, setPlatform] = useState(() => models.some(model => model.id === savedPlatform) ? savedPlatform : models[0]?.id || '')
  const applyPlatform = useCallback((value: string): void => {
    setPlatform(value)
    if (value && models.some(model => model.id === value)) void setMindmapPlatformId(value).catch(() => {})
  }, [models, setMindmapPlatformId])
  const [mode, setMode] = useState<'generate' | 'modify'>('modify')
  const [request, setRequest] = useState('')
  const [genDocument, setGenDocument] = useState('')
  const [task, setTask] = useState<MindmapTask | null>(null)
  const [candidate, setCandidate] = useState<MindmapCandidate | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [composerError, setComposerError] = useState('')
  const [newSession, setNewSession] = useState(false)
  const [includeSourceContext, setIncludeSourceContext] = useState(false)
  const busy = !!task && !['done', 'error', 'cancelled'].includes(task.phase)
  /** saveSnapshot 冲刷后同步更新的真实 id：未收养文件第一次保存完成即拿到收养 id。 */
  const adoptedIdRef = useRef<string | null>(null)
  useEffect(() => { adoptedIdRef.current = null }, [activeFilePath])

  const map: ConversationMindmap = useMemo(() => {
    const id = hasId ? frontmatter.id! : adoptedId || 'unadopted'
    return {
      id,
      title: frontmatter.title || activeFilePath?.split('/').pop()?.replace(/\.mindmap\.md$/i, '') || '未命名导图',
      markdown: body,
      platform: frontmatter.platform || '',
      sourceRevision: 0,
      createdAt: frontmatter.updatedAt ?? 0,
      updatedAt: frontmatter.updatedAt ?? 0,
      source: frontmatter.source || ''
    }
  }, [hasId, frontmatter, adoptedId, body, activeFilePath])

  const saveOverride = useCallback(async (
    draft: { markdown: string; title: string; updatedAt: number },
    baseline: string,
    force: boolean
  ): Promise<{ success: boolean; data?: ConversationMindmap; error?: string; conflict?: 'file-changed' }> => {
    if (!workspacePath || !activeFilePath) return { success: false, error: '导图文件不可用' }
    // 导图库成员资格由 frontmatter id 决定（不再限定 mindmaps/ 目录）：
    // 已有合法 id 的文件与导图面板/库面板共用同一条按 id 寻址管线。
    if (isMindmapId(frontmatter.id)) {
      const updated = await window.api.mindmapsUpdate(frontmatter.id!, draft.markdown, draft.title, draft.updatedAt, baseline, force)
      if (updated.success && updated.data) {
        lastSyncedRef.current = { markdown: updated.data.markdown, updatedAt: updated.data.updatedAt }
      }
      return updated
    }
    // 未收养（缺 id）：就地写盘（含收养分配 id）。
    const result = await window.api.workbench.mindmapSave(workspacePath, activeFilePath, {
      body: draft.markdown,
      title: draft.title,
      expectedUpdatedAt: isMindmapId(frontmatter.id) ? draft.updatedAt : undefined,
      expectedMarkdown: baseline,
      force
    })
    if (result.success && result.data) {
      lastSyncedRef.current = { markdown: draft.markdown, updatedAt: result.data.updatedAt }
      if (!isMindmapId(frontmatter.id)) {
        setAdoptedId(result.data.id)
        adoptedIdRef.current = result.data.id
      }
      return {
        success: true,
        data: {
          id: result.data.id,
          title: result.data.title,
          markdown: draft.markdown,
          platform: frontmatter.platform || '',
          sourceRevision: 0,
          createdAt: result.data.updatedAt,
          updatedAt: result.data.updatedAt,
          source: frontmatter.source || ''
        }
      }
    }
    return { success: false, error: result.error, conflict: result.conflict }
  }, [workspacePath, activeFilePath, frontmatter])

  // 类别级保存接管：Ctrl+S / 切标签自动保存命中时冲刷画布防抖，走导图管线。
  useEffect(() => {
    if (!isActive) return
    const handler = async (): Promise<SaveActiveFileResult> => {
      try {
        await editorRef.current?.saveSnapshot()
        return { saved: true }
      } catch {
        return { saved: false, reason: 'error' }
      }
    }
    wbStoreApi.getState().setMindmapSaveHandler(handler)
    return () => {
      if (wbStoreApi.getState().mindmapSaveHandler === handler) {
        wbStoreApi.getState().setMindmapSaveHandler(null)
      }
    }
  }, [isActive, wbStoreApi])

  // 「载入文件」一步闭环：编辑态下 props 被 M3 刻意保持陈旧（保护用户编辑），
  // 只靠 props 采纳拿不到外部磁盘版本——必须重读磁盘写入 store 再强制重挂载，
  // 保证采纳的永远是磁盘当前版本，不依赖 props 新鲜度。
  const onReload = useCallback((): void => {
    if (!workspacePath || !activeFilePath) { setReloadKey(key => key + 1); return }
    void (async () => {
      const result = await window.api.workbench.readFile(workspacePath, activeFilePath)
      if (result.success && result.data) {
        const file = parseMindmapFile(result.data.content)
        lastSyncedRef.current = { markdown: normalizeMindmapNewlines(file.body), updatedAt: file.frontmatter.updatedAt }
        wbStoreApi.setState({ activeFileContent: result.data.content })
      }
      setReloadKey(key => key + 1)
    })()
  }, [workspacePath, activeFilePath, wbStoreApi])

  // 外部变更自动刷新：文件内容变化且画布没有未同步编辑时载入新内容（重建画布）。
  // 自写回声（磁盘与画布一致）与「画布内容本来就和磁盘不同」的编辑态都被排除：
  // 后者重载会覆盖用户正在编辑的内容，交给编辑器内的冲突裁决。
  useEffect(() => {
    if (!isActive) return
    return window.api.onNotesChanged(() => {
      if (!workspacePath || !activeFilePath) return
      void (async () => {
        const result = await window.api.workbench.readFile(workspacePath, activeFilePath)
        if (!result.success || !result.data) return
        const file = parseMindmapFile(result.data.content)
        const diskMarkdown = normalizeMindmapNewlines(file.body)
        const synced = lastSyncedRef.current || { markdown: body, updatedAt: frontmatter.updatedAt }
        if (normalizeMindmapNewlines(synced.markdown) === diskMarkdown) return
        const canvas = editorRef.current?.snapshot()
        if (!canvas) return
        if (canvas.markdown === diskMarkdown) return
        if (canvas.markdown !== synced.markdown) return
        lastSyncedRef.current = { markdown: diskMarkdown, updatedAt: file.frontmatter.updatedAt }
        wbStoreApi.setState({ activeFileContent: result.data.content })
        setReloadKey(key => key + 1)
      })()
    })
  }, [isActive, workspacePath, activeFilePath, body, frontmatter.updatedAt, wbStoreApi])

  // ── composer 支撑逻辑 ──
  const realId = isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current || adoptedId
  const effectiveMode: 'generate' | 'modify' = realId ? mode : 'generate'
  const draftKey = activeFilePath || 'unknown'
  useEffect(() => {
    setRequest(composerFileDrafts.get(draftKey)?.[mode] || '')
  }, [draftKey, mode, composerFileDrafts])
  const updateRequest = useCallback((value: string): void => {
    setRequest(value)
    const saved = composerFileDrafts.get(draftKey) || { generate: '', modify: '' }
    saved[mode] = value
    composerFileDrafts.set(draftKey, saved)
  }, [composerFileDrafts, draftKey, mode])

  // 文档清单：vault 文件树递归展开（mindmaps/ 下的导图文件不算材料，扩展名天然排除）。
  const documentOptions = useMemo(() => {
    const out: string[] = []
    const walk = (nodes: WorkbenchFileNode[]): void => {
      for (const node of nodes) {
        if (node.isDirectory) {
          if (node.children) walk(node.children)
        } else if (DOCUMENT_MATERIAL_EXTENSIONS.test(node.path)) {
          out.push(node.path)
        }
      }
    }
    walk(fileTree)
    return out
  }, [fileTree])

  // 来源失效：文档来源不在文件树中即失效（空树视为未加载，不误判）。
  const sourceStale = useMemo(() => {
    if (!frontmatter.source || /^https?:\/\//.test(frontmatter.source)) return false
    if (fileTree.length === 0) return false
    return !documentOptions.includes(frontmatter.source)
  }, [frontmatter.source, fileTree, documentOptions])

  // 任务轮询：generate 完成后打开新导图文件；modify 完成后加载候选。
  const realIdRef = useRef<string | null>(null)
  realIdRef.current = realId
  useEffect(() => {
    let alive = true
    const off = window.api.onMindmapTaskChanged(next => {
      if (!alive) return
      setTask(next)
      if (next.phase !== 'done' || !next.mindmapId) return
      if (next.kind === 'modify' && next.mindmapId === realIdRef.current) {
        void window.api.mindmapsCandidate(next.mindmapId).then(result => {
          if (result.success && result.data) setCandidate(result.data)
        })
      }
      if (next.kind === 'generate' && workspacePath) {
        void window.api.mindmapLibraryList([workspacePath]).then(result => {
          if (!alive || !result.success || !result.data) return
          const entry = Object.values(result.data.vaults).flat().find(item => item.id === next.mindmapId)
            || result.data.global.find(item => item.id === next.mindmapId)
          if (entry) void wbStoreApi.getState().openFile(entry.relativePath)
        })
      }
    })
    return () => { alive = false; off() }
  }, [workspacePath, wbStoreApi])

  // 候选加载：导图切换/文件切换时按真实 id 查询。
  useEffect(() => {
    if (!realId) { setCandidate(null); return }
    let alive = true
    void window.api.mindmapsCandidate(realId).then(result => {
      if (!alive) return
      if (result.success) setCandidate(result.data || null)
    })
    return () => { alive = false }
  }, [realId])

  const candidatePreview = useMemo(() => {
    if (!candidate) return null
    try {
      return { markdown: mergeMindmapCandidate(candidate.baseMarkdown, candidate.candidateMarkdown, body), conflict: '' }
    } catch (exception) {
      return { markdown: candidate.candidateMarkdown, conflict: exception instanceof Error ? exception.message : '无法自动合并，候选已保留' }
    }
  }, [candidate, body])

  const applyCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setComposerError('')
    try {
      await editorRef.current?.applyCandidate(candidate)
      setCandidate(null)
    } catch (exception) {
      setComposerError(exception instanceof Error ? exception.message : '保存失败，候选已保留')
    } finally { setPreparing(false) }
  }
  const discardCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setComposerError('')
    try {
      const result = await window.api.mindmapsDiscard(candidate.mindmapId, candidate.id)
      if (!result.success) throw new Error(result.error || '放弃失败')
      setCandidate(null)
    } catch (exception) { setComposerError(exception instanceof Error ? exception.message : '放弃失败') }
    finally { setPreparing(false) }
  }

  const submit = async (): Promise<void> => {
    if (preparing || busy) return
    if (effectiveMode === 'modify' && !request.trim()) return
    setPreparing(true); setComposerError('')
    try {
      const savedSnapshot = await editorRef.current?.saveSnapshot()
      if (effectiveMode === 'generate') {
        if (candidate) throw new Error('请先应用或放弃候选')
        // 「生成新图」= 从来源材料出一张新图：已有文档来源时固定沿用，
        // 不提供改选（要换来源请对无来源导图操作）；失效来源先提示。
        const effectiveDoc = docSourcePath || genDocument
        if (docSourcePath && sourceStale) throw new Error('来源文档已不存在，请先修改导图的来源绑定')
        if (!effectiveDoc) throw new Error('请选择文档')
        if (!workspacePath) throw new Error('文档来源不可用')
        const material = await resolveVaultDocumentMaterial(workspacePath, effectiveDoc)
        // 文件标签页的生成归属：跟随所在 workspace 的 vault 库（内容在哪，图在哪）。
        // 空白导图接管：库内（有合法 id 即库成员，不再限定 mindmaps/ 目录）无来源导图被生成结果就地覆盖（id 延续），
        // 不留孤儿空白文件。只有「真空白」（无实质内容）的导图才可被接管——
        // 有手工内容的无来源导图按新图生成，避免销毁手工内容；无法确认内容时保守按新图。
        const overwriteId = !docSourcePath && hasId
          && savedSnapshot && isBlankMindmapContent(savedSnapshot.markdown)
          ? (isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current || undefined)
          : undefined
        const result = await window.api.mindmapsStart(null, platform, request.trim(), material, { vaultRoot: workspacePath }, overwriteId)
        if (!result.success || !result.data) throw new Error(result.error || '启动失败')
        setTask(result.data)
        const saved = composerFileDrafts.get(draftKey)
        if (saved) saved.generate = ''
      } else {
        // saveSnapshot 刚冲刷过：ref 里已有第一次保存的收养 id。
        const mindmapId = isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current
        if (!mindmapId) throw new Error('请先保存一次导图，建立导图身份')
        const snapshot = editorRef.current?.snapshot()
        if (!snapshot) throw new Error('画布未就绪')
        // 文件标签页没有 ai 面板概念：live 上下文恒不可得，会话来源降级为已存快照（主进程既有语义）。
        const result = await window.api.mindmapsModify({
          mindmapId,
          expectedUpdatedAt: snapshot.updatedAt,
          platformId: platform,
          instructions: request,
          candidateId: candidate?.id,
          newSession,
          includeSourceContext,
          source: undefined
        })
        if (!result.success || !result.data) throw new Error(result.error || '调整启动失败')
        setTask(result.data)
        setNewSession(false)
        const saved = composerFileDrafts.get(draftKey)
        if (saved) saved.modify = ''
      }
    } catch (exception) { setComposerError(exception instanceof Error ? exception.message : '操作失败') }
    finally { setPreparing(false) }
  }

  const submitLabel = preparing ? '处理中…' : busy ? '生成中…' : effectiveMode === 'generate' ? '生成新图' : candidate ? '继续调整' : '调整导图'
  const composerModeOptions: Array<{ value: 'generate' | 'modify'; label: string }> = [
    ...(realId ? [{ value: 'modify' as const, label: '调整当前图' }] : []),
    { value: 'generate' as const, label: '生成新图' }
  ]
  // 文档来源选择只在「无来源」时出现：已有来源的导图生成新图固定沿用原来源（语义见 submit）。
  const docSourcePath = frontmatter.source && !/^https?:\/\//.test(frontmatter.source) ? frontmatter.source : ''
  const documentSelectSlot = effectiveMode === 'generate' && !docSourcePath && documentOptions.length > 0 ? (
    <CustomDropdown
      value={genDocument || null}
      disabled={preparing || busy}
      onChange={value => setGenDocument(value)}
      options={documentOptions.map(path => ({ value: path, label: path.split('/').pop() || path }))}
      placeholder="选择来源"
      direction="up"
      dropdownWidth="w-60"
      className="shrink-0"
      buttonClassName="h-7 px-2.5 rounded-full border border-black/[0.1] dark:border-white/[0.12] reader-dark:border-white/[0.12] text-xs text-text-secondary hover:bg-black/[0.04] dark:hover:bg-white/[0.06] reader-dark:hover:bg-white/[0.06] flex items-center gap-1 max-w-[180px] truncate disabled:opacity-50"
    />
  ) : null
  const modifyOptionsSlot = effectiveMode === 'modify' ? (
    <>
      <button
        type="button"
        disabled={busy || preparing}
        onClick={() => setNewSession(value => !value)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 ${
          newSession ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-black/[0.08] text-gray-500 hover:bg-black/[0.04] dark:border-white/10 dark:text-gray-400 dark:hover:bg-white/[0.06] reader-dark:border-white/10 reader-dark:text-gray-400 reader-dark:hover:bg-white/[0.06]'
        }`}
        title="新开后台生成对话（携带来源上下文与当前导图）"
      >
        <AppIcon name="add_comment" size={13} />
        <span>新会话</span>
      </button>
      <button
        type="button"
        disabled={busy || preparing}
        onClick={() => setIncludeSourceContext(value => !value)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 ${
          includeSourceContext ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-black/[0.08] text-gray-500 hover:bg-black/[0.04] dark:border-white/10 dark:text-gray-400 dark:hover:bg-white/[0.06] reader-dark:border-white/10 reader-dark:text-gray-400 reader-dark:hover:bg-white/[0.06]'
        }`}
        title="提交时附上来源内容（无 live 面板时使用本地快照）"
      >
        <AppIcon name="attachment" size={13} />
        <span>包含源</span>
      </button>
    </>
  ) : null
  const composerBars = (
    <>
      {candidate && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-t border-amber-200 bg-amber-50 dark:bg-amber-950/30 reader-dark:bg-amber-950/30 dark:border-amber-900/40 reader-dark:border-amber-900/40 text-label shrink-0">
          <AppIcon name="rate_review" size={15} className="text-amber-600 dark:text-amber-400 reader-dark:text-amber-400 shrink-0" />
          <span className="flex-1 min-w-0 truncate text-amber-800 dark:text-amber-300 reader-dark:text-amber-300">
            {candidatePreview?.conflict || '有一份待确认的修改候选'}
          </span>
          <button type="button" onClick={() => void applyCandidate()} disabled={preparing} className="px-2 py-0.5 rounded bg-primary-fill text-white text-caption hover:bg-primary-fill/90 disabled:opacity-50">应用</button>
          <button type="button" onClick={() => void discardCandidate()} disabled={preparing} className="px-2 py-0.5 rounded text-text-secondary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 text-caption disabled:opacity-50">放弃</button>
        </div>
      )}
      {task && !['done', 'cancelled'].includes(task.phase) && (
        <div className="flex items-center gap-2 px-3 py-1 border-t border-black/[0.05] dark:border-white/10 reader-dark:border-white/10 text-caption text-text-secondary shrink-0">
          <span className="flex-1 min-w-0 truncate">{task.error || (task.phase === 'loading' ? '正在准备生成网页…' : task.phase === 'generating' ? 'AI 正在生成…' : task.phase === 'saving' ? '正在保存导图…' : '生成失败')}</span>
          {busy && <button type="button" className="text-text-secondary hover:text-rose-500 dark:hover:text-rose-400 reader-dark:hover:text-rose-400" onClick={() => void window.api.mindmapsCancel(task.id)}>取消</button>}
          {['loading', 'generating', 'error'].includes(task.phase) && <button type="button" className="text-primary" onClick={() => void window.api.mindmapsShow(task.id)}>查看生成网页</button>}
        </div>
      )}
      {composerError && (
        <div className="flex items-center gap-2 px-3 py-1 border-t border-rose-200 bg-rose-50 dark:border-rose-500/30 dark:bg-rose-950/30 reader-dark:border-rose-500/30 reader-dark:bg-rose-950/30 text-caption text-rose-600 dark:text-rose-400 reader-dark:text-rose-400 shrink-0">
          <span className="flex-1 min-w-0">{composerError}</span>
          <button type="button" className="shrink-0 text-rose-400 hover:text-rose-600 dark:hover:text-rose-200 reader-dark:hover:text-rose-200" onClick={() => setComposerError('')} title="关闭">
            <AppIcon name="close" size={14} />
          </button>
        </div>
      )}
    </>
  )

  if (!activeFilePath) return <div className="flex-1" />

  // 「更多」菜单：与库面板同源缺陷——迁入文件库后文件标签页编辑器从未有过导图操作菜单。
  // 新建/删除属文件树范畴不在此重复，这里只提供导出与在文件夹中显示。
  const actionsMenu = (
    <MindmapActionsMenu
      disabled={busy || preparing}
      onExportMarkdown={() => {
        downloadMindmapMarkdown(
          panelRef.current?.getMarkdown() || map.markdown,
          map.title
        )
      }}
      onExportPng={() => panelRef.current?.exportPng()}
      onExportSvg={() => panelRef.current?.exportSvg()}
      onExportFreemind={() => exportMindmapFreemind(panelRef.current?.getMarkdown() || map.markdown, map.title)}
      onRevealInFolder={workspacePath && activeFilePath ? () => {
        void window.api.workbench.revealFile(workspacePath, activeFilePath)
      } : undefined}
    />
  )

  return (
    <div className="flex-1 h-full flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 relative">
        <MindmapEditor
          key={`${activeFilePath}:${map.id}:${reloadKey}`}
          theme={theme}
          conversationId=""
          map={map}
          onReload={onReload}
          controls={actionsMenu}
          notice={null}
          editorRef={editorRef}
          panelRef={panelRef}
          saveOverride={saveOverride}
          previewMarkdown={candidatePreview?.markdown}
        />
        {/* 来源行悬浮于画布右下角（输入条上方）：左端文档来源选择（仅生成模式），
            右端当前导图来源 chip；脱离文档流不占白色横带。 */}
        {(documentSelectSlot || map.source) && (
          <div className="absolute left-3 right-3 bottom-1.5 z-30 flex items-center gap-2 pointer-events-none">
            {documentSelectSlot ? <div className="pointer-events-auto shrink-0">{documentSelectSlot}</div> : null}
            <div className="flex-1 min-w-0" />
            {map.source ? (
              <div className="pointer-events-auto shrink-0">
                <MindmapSourceChip
                  source={map.source || ''}
                  stale={sourceStale}
                  onOpenSource={
                    sourceStale
                      ? undefined
                      : /^https?:\/\//.test(map.source || '')
                        ? () => {
                          // legacy（文档工作台）：会话页链接路由到侧边 ai 槽位（可采集/追问）；
                          // 自由工作台文件面板：在布局内打开（匹配/新建 ai 面板），
                          // 未命中时改走文档工作台浏览器槽位，槽位不可用才退化为系统浏览器。
                          if (!filePaneId) {
                            const target = resolveSourceConversation(map.source || '', models)
                            if (target) {
                              wbStoreApi.getState().openConversationInAiSidebar(target.platformId, target.url)
                            } else if (!wbStoreApi.getState().openExternalInBrowserSlot(map.source || '')) {
                              void window.api.openExternal(map.source || '')
                            }
                            return
                          }
                          const result = openConversationInLayout(map.source || '')
                          if (
                            result !== 'opened' &&
                            !wbStoreApi.getState().openExternalInBrowserSlot(map.source || '')
                          ) {
                            void window.api.openExternal(map.source || '')
                          }
                        }
                        : map.source && workspacePath
                          ? () => void wbStoreApi.getState().openFile(map.source || '')
                          : undefined
                  }
                />
              </div>
            ) : null}
          </div>
        )}
      </div>
      {composerBars}
      {workspacePath && (
        <MindmapComposer
          mode={effectiveMode}
          modeOptions={composerModeOptions}
          onModeChange={next => {
            if (busy || preparing || candidate) return
            if (next === 'modify' && !realId) return
            setMode(next)
            setNewSession(false)
          }}
          platform={platform}
          onPlatformChange={applyPlatform}
          request={request}
          onRequestChange={updateRequest}
          onSubmit={() => void submit()}
          busy={busy}
          preparing={preparing}
          submitDisabled={effectiveMode === 'modify' && (!request.trim() || !realId)}
          submitLabel={submitLabel}
          placeholder={effectiveMode === 'generate' ? '输入新图要求（可选）…' : candidate ? '继续调整候选稿…' : '描述想调整的内容…'}
          footerSlot={modifyOptionsSlot}
        />
      )}
    </div>
  )
}
