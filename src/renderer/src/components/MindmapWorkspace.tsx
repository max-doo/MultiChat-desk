import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationMindmap, MindmapCandidate, MindmapLibraryEntry, MindmapTask } from '../../../shared/types/notes'
import type { MindmapMaterial } from '../../../shared/types/notes'
import { mergeMindmapCandidate } from '../../../shared/utils/mindmapEdits'
import { isBlankMindmapContent } from '../../../shared/utils/mindmap'
import { MindmapEditor, type MindmapEditorRef } from './ConversationMindmapPanel'
import type { LocalMindmapPanelRef } from './LocalMindmapPanel'
import { AppIcon } from './icons/AppIcon'
import { useAppStore } from '../store/appStore'
import { useAppearanceStore } from '../store/appearanceStore'
import { consumeMindmapSelection, subscribeMindmapSelection, type PendingMindmapSelection } from '../utils/mindmapSelection'
import { noteConversationKey } from '../../../shared/utils/noteIdentity'
import MindmapComposer from './MindmapComposer'
import MindmapActionsMenu from './MindmapActionsMenu'
import { DOCUMENT_MATERIAL_EXTENSIONS, resolveVaultDocumentMaterial } from '../utils/mindmapDocumentMaterial'
import MindmapSourceChip from './MindmapSourceChip'
import CustomDropdown from './CustomDropdown'
import { downloadMindmapMarkdown, exportMindmapFreemind } from '../utils/mindmapExport'
import type { WorkbenchFileNode } from '../../../shared/types/workbench'
import { SearchInput } from './ui/FormControls'

/**
 * 导图工作台共享内芯：库列表 + 画布 + 生成/调整输入条。
 * 与来源形态无关的部分都在这里：MindmapEditor 画布、candidate 应用/放弃流、
 * composer 草稿缓存、选区插入流。来源采集与材料提供由调用方注入。
 *
 * 归属规则（材料来源天然决定）：
 * - AI 对话来源 → 全局库（source 为会话 URL）
 * - 浏览器网页来源 → 抓取为 TXT 材料直达生成（无独立来源记录）
 * - vault 文档来源 → 文档所在 vault 的 mindmaps/（source 为文档相对路径）
 * - 空白/独立 → 按所在库（默认全局）
 *
 * 生成来源包括布局内 AI 面板、浏览器网页标签，以及「全部已授权工作区」的文档
 * （绑定 vault + 布局内其他工作区经 extraVaultRoots 注入 + 默认知识库）；
 * 生成产物落文档所在 vault，与绑定 vault 无关。
 */
export interface MindmapWorkspaceProps {
  /** vault 根：null 时库列表只显示全局组。 */
  vaultRoot?: string | null
  /** 布局内可作为生成来源的 AI 面板（free 模式经 webviewRefs 注入）。 */
  aiSources?: Array<{ paneId: string; modelId: string; modelName: string; hibernated?: boolean }>
  /** 布局内浏览器面板已打开的网页标签。 */
  webSources?: MindmapWebSource[]
  /** 布局内其他已授权工作区根（free 模式由布局注入）；文档来源枚举覆盖这些 vault。 */
  extraVaultRoots?: string[]
  /** 会话 URL 在 ai 面板/浏览器打开。 */
  onOpenConversationUrl?: (url: string) => void
  /** 文档在工作区打开（库内 file 面板）。 */
  onOpenDocument?: (relativePath: string, vaultRoot: string) => void
  /** 外部受控打开导图（伴读路由等）。 */
  activeMindmapId?: string | null
  onActiveMindmapChange?: (id: string | null) => void
  /** 库列表显隐/宽度（free 面板持久化用）；缺省展开 200px。 */
  libraryOpen?: boolean
  libraryWidth?: number
  /** 拖拽分隔条调整后回写（free 面板持久化 libraryWidth）。 */
  onLibraryWidthChange?: (width: number) => void
  /** free 面板 id：用于定位头部标题 portal 槽位（[data-mindmap-title-slot]）。 */
  paneId?: string
  /** pane 拖拽把手转发：库工具行空白区可拖动整个面板。 */
  onDragPointerDown?: (event: React.PointerEvent) => void
}

export interface MindmapWebSource {
  paneId: string
  tabId: string
  title: string
  url: string
  hibernated?: boolean
}

const composerDrafts = new Map<string, { generate: string; modify: string }>()
const taskLabels: Record<MindmapTask['phase'], string> = { loading: '正在准备生成网页…', generating: 'AI 正在生成…', saving: '正在保存导图…', done: '导图已保存', error: '生成失败', cancelled: '已取消' }

function entryToMap(entry: MindmapLibraryEntry): ConversationMindmap {
  return {
    id: entry.id,
    title: entry.title,
    markdown: entry.markdown,
    platform: entry.platform || '',
    sourceRevision: 0,
    createdAt: entry.updatedAt,
    updatedAt: entry.updatedAt,
    source: entry.source
  }
}

/** 库根比较规范化（win 大小写不敏感 + 统一正斜杠 + 去尾斜杠）。 */
function normalizeRootKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function flattenTreeFiles(nodes: WorkbenchFileNode[], out: string[]): void {
  for (const node of nodes) {
    if (node.isDirectory) {
      if (node.children) flattenTreeFiles(node.children, out)
    } else {
      out.push(node.path)
    }
  }
}

function vaultDisplayName(root: string): string {
  return root.split(/[/\\]/).filter(Boolean).pop() || root
}

/**
 * 文档生成来源的编码键：doc:<vaultRoot>\x01<relativePath>。
 * \\\x01（SOH）不能出现在任何平台的合法文件路径里，分割无歧义，免去 encodeURIComponent 的视觉噪音。
 */
function encodeDocKey(vaultRoot: string, relativePath: string): string {
  return 'doc:' + vaultRoot + '\x01' + relativePath
}

function decodeDocKey(key: string): { vaultRoot: string; relativePath: string } | null {
  if (!key.startsWith('doc:')) return null
  const body = key.slice(4)
  const sep = body.indexOf('\x01')
  if (sep < 0) return null
  return { vaultRoot: body.slice(0, sep), relativePath: body.slice(sep + 1) }
}

function encodeWebKey(paneId: string, tabId: string): string {
  return 'web:' + paneId + '\x01' + tabId
}

interface SourcePickerItem {
  value: string
  label: string
  detail?: string
  searchText: string
  disabled?: boolean
  disabledTitle?: string
}

interface SourcePickerDocGroup {
  root: string
  label: string
  items: SourcePickerItem[]
}

function SourcePickerItemRow({
  item,
  selected,
  icon,
  onSelect
}: {
  item: SourcePickerItem
  selected: boolean
  icon?: string
  onSelect: () => void
}): JSX.Element {
  if (item.disabled) {
    return (
      <span
        className="flex w-full cursor-not-allowed select-none items-center gap-2 px-3 py-1.5 opacity-45"
        title={item.disabledTitle}
      >
        {icon && <AppIcon name={icon} size={14} className="shrink-0 text-gray-400" />}
        <span className="min-w-0 flex-1 truncate text-sm text-text-secondary">{item.label}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
    >
      {icon && <AppIcon name={icon} size={14} className="shrink-0 text-gray-400" />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${selected ? 'text-primary' : 'text-text-secondary'}`}>
          {item.label}
        </span>
        {item.detail && <span className="block truncate text-caption text-gray-400">{item.detail}</span>}
      </span>
      {selected && <AppIcon name="check" size={14} className="ml-auto shrink-0 text-primary" />}
    </button>
  )
}

function MindmapSourcePicker({
  aiItems,
  webItems,
  docGroups,
  value,
  onSelect
}: {
  aiItems: SourcePickerItem[]
  webItems: SourcePickerItem[]
  docGroups: SourcePickerDocGroup[]
  value: string
  onSelect: (value: string) => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // 菜单首帧带 invisible（等待 CustomDropdown 定位），此时无法聚焦；下一拍再取焦点。
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [])
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matches = (item: SourcePickerItem): boolean =>
    !normalizedQuery || item.searchText.toLocaleLowerCase().includes(normalizedQuery)
  const filteredAis = aiItems.filter(matches)
  const filteredWebs = webItems.filter(matches)
  const filteredDocGroups = docGroups
    .map(group => ({ ...group, items: group.items.filter(matches) }))
    .filter(group => group.items.length > 0)
  const firstEnabled =
    filteredAis.find(item => !item.disabled) ||
    filteredWebs.find(item => !item.disabled) ||
    filteredDocGroups.flatMap(group => group.items).find(item => !item.disabled)
  const total = filteredAis.length + filteredWebs.length + filteredDocGroups.reduce((sum, group) => sum + group.items.length, 0)

  return (
    <div className="pb-1">
      <div className="sticky top-0 z-10 bg-white/95 px-2 pb-1.5 pt-1 backdrop-blur-sm dark:bg-[#202020]/95">
        <SearchInput
          value={query}
          onChange={setQuery}
          inputRef={searchRef}
          placeholder="搜索来源"
          onKeyDown={event => {
            if (event.key !== 'Enter' || !firstEnabled) return
            event.preventDefault()
            onSelect(firstEnabled.value)
          }}
        />
      </div>
      <div className="py-0.5">
        {filteredAis.length > 0 && (
          <>
            <div className="px-3 pb-0.5 pt-1 text-caption text-gray-400">网页 AI</div>
            {filteredAis.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                icon="forum"
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </>
        )}
        {filteredWebs.length > 0 && (
          <>
            <div className="px-3 pb-0.5 pt-1 text-caption text-gray-400">浏览器网页</div>
            {filteredWebs.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                icon="public"
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </>
        )}
        {filteredDocGroups.map(group => (
          <div key={group.root}>
            <div className="flex items-center gap-1 px-3 pb-0.5 pt-1 text-caption text-gray-400" title={group.root}>
              <AppIcon name="folder" size={12} className="shrink-0" />
              <span className="truncate">{group.label}</span>
            </div>
            {group.items.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </div>
        ))}
        {total === 0 && (
          <div className="px-3 py-5 text-center text-caption text-gray-400">没有匹配的来源</div>
        )}
      </div>
    </div>
  )
}

export default function MindmapWorkspace({
  vaultRoot = null,
  aiSources = [],
  webSources = [],
  extraVaultRoots = [],
  onOpenConversationUrl,
  onOpenDocument,
  activeMindmapId: controlledId,
  onActiveMindmapChange,
  libraryOpen = true,
  libraryWidth = 200,
  onLibraryWidthChange,
  paneId,
  onDragPointerDown
}: MindmapWorkspaceProps): JSX.Element {
  const models = useAppStore(state => state.models)
  const savedPlatform = useAppStore(state => state.mindmapPlatformId)
  const setMindmapPlatformId = useAppStore(state => state.setMindmapPlatformId)
  const [platform, setPlatform] = useState(() => models.some(model => model.id === savedPlatform) ? savedPlatform : models[0]?.id || '')
  const [globalEntries, setGlobalEntries] = useState<MindmapLibraryEntry[]>([])
  const [vaultGroups, setVaultGroups] = useState<Record<string, MindmapLibraryEntry[]>>({})
  const [defaultVaultRoot, setDefaultVaultRoot] = useState<string>('')
  const [innerActiveId, setInnerActiveId] = useState<string | null>(null)
  const activeId = controlledId !== undefined ? controlledId : innerActiveId
  const setActiveId = useCallback((id: string | null) => {
    setInnerActiveId(id)
    onActiveMindmapChange?.(id)
  }, [onActiveMindmapChange])
  const [mode, setMode] = useState<'generate' | 'modify'>('generate')
  const [request, setRequest] = useState('')
  const [error, setError] = useState('')
  const [hint, setHint] = useState('')
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showHint = useCallback((message: string): void => {
    clearTimeout(hintTimerRef.current)
    setHint(message)
    hintTimerRef.current = setTimeout(() => setHint(current => (current === message ? '' : current)), 4000)
  }, [])
  useEffect(() => () => clearTimeout(hintTimerRef.current), [])
  const [task, setTask] = useState<MindmapTask | null>(null)
  const [candidate, setCandidate] = useState<MindmapCandidate | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [newSession, setNewSession] = useState(false)
  const [includeSourceContext, setIncludeSourceContext] = useState(false)
  const [genSource, setGenSource] = useState<string>('blank')
  const editorRef = useRef<MindmapEditorRef | null>(null)
  const panelRef = useRef<LocalMindmapPanelRef | null>(null)
  const appTheme = useAppearanceStore(state => state.resolvedTheme)
  // 标题 portal 槽位：与文件面板标签条同款 DOM 查询模式，React 上下文不随 portal 迁移
  const [titleSlotEl, setTitleSlotEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!paneId) { setTitleSlotEl(null); return }
    const host = document.querySelector(`[data-free-pane="${paneId}"]`)
    setTitleSlotEl(host?.querySelector<HTMLElement>('[data-mindmap-title-slot]') ?? null)
  }, [paneId])
  const refreshSequence = useRef(0)
  const busy = !!task && !['done', 'error', 'cancelled'].includes(task.phase)

  // ── 文档来源的 vault 候选集：绑定 vault 优先，其次布局内其他工作区，最后默认知识库 ──
  // 枚举与库扫描都以此为准；默认知识库存在与否由库列表回包补充（首帧可能缺失）。
  const vaultCandidates = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    const push = (root: string | null | undefined): void => {
      if (!root) return
      const key = normalizeRootKey(root)
      if (seen.has(key)) return
      seen.add(key)
      out.push(root)
    }
    push(vaultRoot)
    for (const root of extraVaultRoots) push(root)
    push(defaultVaultRoot)
    return out
  }, [vaultRoot, extraVaultRoots, defaultVaultRoot])
  const vaultCandidatesKey = useMemo(() => vaultCandidates.map(normalizeRootKey).join('|'), [vaultCandidates])

  // ── 全部候选 vault 的文档枚举（生成来源选择）：任一 vault 文件树变化去抖重扫 ──
  const [docChoices, setDocChoices] = useState<Array<{ key: string; vaultRoot: string; vaultName: string; relativePath: string; label: string }>>([])
  useEffect(() => {
    let alive = true
    const scan = (): void => {
      void Promise.all(vaultCandidates.map(async (root) => {
        try {
          const result = await window.api.workbench.readTree(root)
          if (!result.success || !result.data) return []
          const files: string[] = []
          flattenTreeFiles(result.data, files)
          const vaultName = vaultDisplayName(root)
          return files
            .filter(path => DOCUMENT_MATERIAL_EXTENSIONS.test(path))
            .map(path => ({
              key: encodeDocKey(root, path),
              vaultRoot: root,
              vaultName,
              relativePath: path,
              label: path.split('/').pop() || path
            }))
        } catch {
          return []
        }
      })).then(groups => {
        if (alive) setDocChoices(groups.flat())
      })
    }
    scan()
    let timer: ReturnType<typeof setTimeout> | undefined
    const offFs = window.api.workbench.onFsChanged((payload) => {
      const key = normalizeRootKey(payload.workspaceRoot || '')
      if (!vaultCandidates.some(root => normalizeRootKey(root) === key)) return
      clearTimeout(timer)
      timer = setTimeout(scan, 800)
    })
    return () => { alive = false; offFs(); clearTimeout(timer) }
    // vaultCandidatesKey 是规范化后的稳定字符串，避免数组身份变化导致的重复扫描
  }, [vaultCandidatesKey])

  // ── 库侧栏拖拽分隔条：拖动期间走本地覆盖态，pointerup 一次性回写持久化 ──
  // 宽度档位与文件面板 setLeftPaneWidth 同级（[260, 480]），并按面板宽度约束画布至少保留 160px。
  const workspaceRootRef = useRef<HTMLDivElement | null>(null)
  const [sidebarDragging, setSidebarDragging] = useState(false)
  const [widthOverride, setWidthOverride] = useState<number | null>(null)
  const effectiveWidth = widthOverride ?? libraryWidth
  const clampLibraryWidth = useCallback((raw: number): number => {
    const hostWidth = workspaceRootRef.current?.getBoundingClientRect().width ?? 0
    const dynamicMax = hostWidth > 0 ? Math.max(260, Math.min(480, hostWidth - 160)) : 480
    return Math.max(260, Math.min(dynamicMax, Math.round(raw)))
  }, [])
  // 拖拽期间连续回写宿主（与文件面板 setLeftPaneWidth 同款语义）：
  // 宽度真实来源上升到 pane 状态，头部左区（库开关所在）与库列表同步跟随；
  // 仅当宿主未接持久化通道时才退化为本地覆盖态。
  const applyLibraryWidth = useCallback((width: number): void => {
    if (onLibraryWidthChange) {
      onLibraryWidthChange(width)
    } else {
      setWidthOverride(width)
    }
  }, [onLibraryWidthChange])
  const handleSidebarSplitterDown = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const splitter = event.currentTarget
    const pointerId = event.pointerId
    splitter.setPointerCapture(pointerId)
    setSidebarDragging(true)
    applyLibraryWidth(clampLibraryWidth(event.clientX - ((splitter.closest('[data-mindmap-workspace]') as HTMLElement | null)?.getBoundingClientRect().left ?? 0)))
    const handlePointerMove = (moveEvent: PointerEvent): void => {
      const host = splitter.closest('[data-mindmap-workspace]') as HTMLElement | null
      const hostLeft = host ? host.getBoundingClientRect().left : 0
      applyLibraryWidth(clampLibraryWidth(moveEvent.clientX - hostLeft))
    }
    const handlePointerUp = (): void => {
      setSidebarDragging(false)
      try {
        splitter.releasePointerCapture(pointerId)
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      // 持久化通道存在时宽度已是宿主状态，清掉覆盖态；无通道时保留覆盖态作为本次会话宽度
      if (onLibraryWidthChange) setWidthOverride(null)
    }
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  }, [clampLibraryWidth, applyLibraryWidth, onLibraryWidthChange])

  const applyPlatform = useCallback((value: string): void => {
    setPlatform(value)
    if (value && models.some(model => model.id === value)) void setMindmapPlatformId(value).catch(() => {})
  }, [models, setMindmapPlatformId])

  const changeMode = useCallback((next: 'generate' | 'modify'): void => {
    if (busy || preparing || candidate) return
    if (next === 'modify' && !activeId) return
    setMode(next)
    setNewSession(false)
  }, [busy, preparing, candidate, activeId])

  const vaultEntries = useMemo(() => Object.values(vaultGroups).flat(), [vaultGroups])
  const allEntries = useMemo(() => [...globalEntries, ...vaultEntries], [globalEntries, vaultEntries])
  const activeEntry = useMemo(() => allEntries.find(entry => entry.id === activeId) || null, [allEntries, activeId])
  const activeMap = useMemo(() => activeEntry ? entryToMap(activeEntry) : null, [activeEntry])

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current
    // 库覆盖全部候选 vault：文档生成可落任意候选 vault，成图必须在本面板可见可达。
    const result = await window.api.mindmapLibraryList(vaultCandidates)
    if (sequence !== refreshSequence.current || !result.success || !result.data) return
    setGlobalEntries(result.data.global)
    setVaultGroups(result.data.vaults)
    if (result.data.defaultVaultRoot) setDefaultVaultRoot(result.data.defaultVaultRoot)
  // vaultCandidatesKey 等价于 vaultCandidates 的规范化内容
  }, [vaultCandidatesKey])

  useEffect(() => {
    void refresh()
    const off = window.api.onNotesChanged(() => void refresh())
    // 文档删除/改名不产生导图事件：stale 标记依赖 vault 文件树变化驱动刷新。
    // 导图自写已被 markWorkspaceSelfWrite 抑制，去抖只合并连续的文件树操作。
    let fsTimer: ReturnType<typeof setTimeout> | undefined
    const offFs = window.api.workbench.onFsChanged((payload) => {
      const key = normalizeRootKey(payload.workspaceRoot || '')
      if (!vaultCandidates.some(root => normalizeRootKey(root) === key)) return
      clearTimeout(fsTimer)
      fsTimer = setTimeout(() => void refresh(), 500)
    })
    return () => { off(); offFs(); clearTimeout(fsTimer); refreshSequence.current++ }
  }, [refresh, vaultRoot])

  // 候选轮询：modify 完成一次即可拉取。
  useEffect(() => {
    let alive = true
    const off = window.api.onMindmapTaskChanged(next => {
      if (!alive) return
      setTask(next)
      if (next.phase === 'done' && next.kind === 'modify' && next.mindmapId) {
        void refresh()
        void window.api.mindmapsCandidate(next.mindmapId).then(result => {
          if (result.success && result.data) setCandidate(result.data)
        })
      }
      if (next.phase === 'done' && next.kind === 'generate' && next.mindmapId) {
        void refresh().then(() => setActiveId(next.mindmapId || null))
      }
    })
    return () => { alive = false; off() }
  }, [refresh, setActiveId])

  // 已有导图可能带着候选（面板重开/另一窗口调整过）。
  useEffect(() => {
    if (!activeId) { setCandidate(null); return }
    void window.api.mindmapsCandidate(activeId).then(result => {
      if (result.success) setCandidate(result.data || null)
    })
  }, [activeId])


  // 伴读「加入导图」选区插入流：消费 webContentsId 属于本面板任一 AI 来源的选区。
  // 目标导图 = 当前打开的图；未打开时自动建一张空白全局图作为目标。
  // 父节点 = 画布当前选中节点（缺省根）；短单行文本直接插入，长文走确认条。
  const [selection, setSelection] = useState<{ pending: PendingMindmapSelection; text: string; direct: boolean } | null>(null)
  useEffect(() => {
    const receive = (): void => {
      const state = useAppStore.getState()
      for (const item of aiSources) {
        if (item.hibernated) continue
        const ref = state.webviewRefs.get(item.paneId)
        const wcId = ref?.getWebContentsId()
        if (wcId == null) continue
        const hit = consumeMindmapSelection(wcId)
        if (!hit) continue
        const text = hit.text.replace(/\s+/g, ' ').trim()
        if (!text) continue
        setSelection({ pending: hit, text, direct: hit.text.length <= 32 && !/[\r\n]/.test(hit.text) })
        return
      }
    }
    const off = subscribeMindmapSelection(receive)
    receive()
    return off
  }, [aiSources])

  const applySelectionInsert = useCallback(async (origin: { pending: PendingMindmapSelection; text: string }): Promise<boolean> => {
    // 来源页面身份校验：插入前页面已跳走则拒绝（避免误插到别的会话来源）
    const state = useAppStore.getState()
    for (const item of aiSources) {
      const ref = state.webviewRefs.get(item.paneId)
      if (ref?.getWebContentsId() !== origin.pending.webContentsId) continue
      const identity = await ref.getConversationIdentity()
      if (identity && identity.url !== origin.pending.url) {
        setError('来源页面已切换，选区未插入导图')
        return true
      }
    }
    if (!activeId) {
      // 选区图是弱归属：跟随面板绑定的工作区；source 仍记录来源 URL。
      const created = await window.api.mindmapLibraryCreate(vaultRoot ? { vaultRoot } : 'global', {
        title: origin.text.slice(0, 24) || undefined,
        source: origin.pending.url
      })
      if (!created.success || !created.data) { setError(created.error || '新建导图失败'); return true }
      await refresh()
      setActiveId(created.data.id)
      // 画布刚挂载未完成时由重试效应接管
      return false
    }
    const target = panelRef.current?.getTarget()
    if (!target || !panelRef.current?.insertNode(target.id, origin.text)) return false
    return true
  }, [activeId, aiSources, refresh, setActiveId])
  const applySelectionInsertRef = useRef(applySelectionInsert)
  applySelectionInsertRef.current = applySelectionInsert

  // 选区插入执行：direct 立即执行，确认条用户点「插入」也走这里。
  // 画布未就绪（新建图刚激活）时最多重试 5 次，间隔 300ms。
  const runSelectionInsert = useCallback(async (entry: { pending: PendingMindmapSelection; text: string }, attempt = 0): Promise<void> => {
    try {
      const done = await applySelectionInsertRef.current(entry)
      if (!done && attempt < 5) {
        window.setTimeout(() => void runSelectionInsert(entry, attempt + 1), 300)
        return
      }
      if (!done) { setError('画布未就绪，选区未插入导图'); return }
      setSelection(current => (current && current.pending === entry.pending ? null : current))
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : '插入失败')
      setSelection(null)
    }
  }, [])
  useEffect(() => {
    if (selection?.direct) void runSelectionInsert(selection)
  }, [selection, runSelectionInsert])



  const draftKey = activeId || 'new'
  useEffect(() => { setRequest(composerDrafts.get(draftKey)?.[mode] || '') }, [draftKey, mode])
  const updateRequest = (value: string): void => {
    setRequest(value)
    const saved = composerDrafts.get(draftKey) || { generate: '', modify: '' }
    saved[mode] = value
    composerDrafts.set(draftKey, saved)
  }

  const candidatePreview = useMemo(() => {
    if (!candidate || !activeMap) return null
    try {
      return { markdown: mergeMindmapCandidate(candidate.baseMarkdown, candidate.candidateMarkdown, activeMap.markdown), conflict: '' }
    } catch (exception) {
      return { markdown: candidate.candidateMarkdown, conflict: exception instanceof Error ? exception.message : '无法自动合并，候选已保留' }
    }
  }, [candidate, activeMap])

  const applyCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setError('')
    try {
      await editorRef.current?.applyCandidate(candidate)
      setCandidate(null)
      void refresh()
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : '保存失败，候选已保留')
    } finally { setPreparing(false) }
  }
  const discardCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setError('')
    try {
      const result = await window.api.mindmapsDiscard(candidate.mindmapId, candidate.id)
      if (!result.success) throw new Error(result.error || '放弃失败')
      setCandidate(null)
    } catch (exception) { setError(exception instanceof Error ? exception.message : '放弃失败') }
    finally { setPreparing(false) }
  }

  const createBlank = async (): Promise<void> => {
    if (preparing || busy) return
    setPreparing(true); setError('')
    try {
      const target = vaultRoot ? { vaultRoot } : 'global'
      const result = await window.api.mindmapLibraryCreate(target, {})
      if (!result.success || !result.data) throw new Error(result.error || '新建失败')
      await refresh()
      setActiveId(result.data.id)
    } catch (exception) { setError(exception instanceof Error ? exception.message : '新建失败') }
    finally { setPreparing(false) }
  }

  // 会话来源导图的 live 面板匹配：按平台 host 初筛，再用面板当前页面身份与会话键比对。
  // 调整与「生成新图沿用原会话来源」共用；无匹配返回 undefined（调整降级快照，生成报错）。
  const conversationKeySafe = (url: string, title: string): string | null => {
    try { return noteConversationKey(url, title) } catch { return null }
  }
  const findLiveSourcePane = async (sourceUrl: string): Promise<typeof aiSources[number] | undefined> => {
    const sourceHost = (() => { try { return new URL(sourceUrl).host } catch { return '' } })()
    const sourceKey = conversationKeySafe(sourceUrl, '')
    for (const item of aiSources) {
      if (item.hibernated) continue
      const model = models.find(entry => entry.id === item.modelId)
      if (!model) continue
      try { if (new URL(model.url).host !== sourceHost) continue } catch { continue }
      const ref = useAppStore.getState().webviewRefs.get(item.paneId)
      if (!ref || ref.getWebContentsId() == null) continue
      const identity = await ref.getConversationIdentity()
      if (!identity) continue
      if (sourceKey && conversationKeySafe(identity.url, identity.title) !== sourceKey) continue
      return item
    }
    return undefined
  }

  const submit = async (): Promise<void> => {
    if (preparing || busy) return
    if (mode === 'modify' && !request.trim()) return
    setPreparing(true); setError('')
    try {
      const savedSnapshot = activeMap ? await editorRef.current?.saveSnapshot() : undefined
      if (mode === 'generate') {
        if (candidate) throw new Error('请先应用或放弃候选')
        // 「生成新图」= 从来源材料出一张新图。当前导图有来源时来源被天然固定——
        // 不提供改选（要换来源请先收起/关闭当前导图，回到全新创建流程）。
        const sourceIsUrl = activeEntry ? /^https?:\/\//.test(activeEntry.source) : false
        const sourceIsDoc = Boolean(activeEntry?.source) && !sourceIsUrl
        let effectiveSource = genSource
        if (sourceIsUrl) effectiveSource = '__conversation__'
        else if (sourceIsDoc) effectiveSource = '__document__'
        if (effectiveSource === 'blank') throw new Error('选择生成来源，或直接点「新建」创建空白导图')
        let material: MindmapMaterial | undefined
        let conversationId: string | null = null
        let target: 'global' | { vaultRoot: string } = 'global'
        if (effectiveSource === '__conversation__') {
          // 沿用当前导图的会话来源：匹配布局内同会话的 live AI 面板抓取最新内容
          const pane = await findLiveSourcePane(activeEntry!.source)
          if (!pane) throw new Error('未找到来源会话的网页 AI 面板，请先在布局中打开该会话')
          const ref = useAppStore.getState().webviewRefs.get(pane.paneId)
          const webContentsId = ref?.getWebContentsId()
          if (!webContentsId) throw new Error('来源网页 AI 面板未就绪，请先唤醒后重试')
          const captured = await window.api.notesCaptureSource(webContentsId, pane.modelId, pane.modelName)
          if (!captured.success || !captured.data) throw new Error(captured.error || '读取对话失败')
          conversationId = captured.data.id
        } else if (effectiveSource === '__document__') {
          // 沿用当前导图的文档来源：落盘 vault 与文档所在 vault 一致（全局库即默认知识库）
          if (activeEntry!.stale) throw new Error('来源文档已不存在，请先在库列表中重新绑定来源')
          const docVault = activeEntry!.vaultRoot
          if (!docVault) throw new Error('来源工作区不可达')
          material = await resolveVaultDocumentMaterial(docVault, activeEntry!.source)
          target = { vaultRoot: docVault }
        } else if (effectiveSource.startsWith('ai:')) {
          const paneId = effectiveSource.slice(3)
          const ref = useAppStore.getState().webviewRefs.get(paneId)
          const webContentsId = ref?.getWebContentsId()
          const meta = aiSources.find(item => item.paneId === paneId)
          if (!webContentsId || !meta) throw new Error('来源网页 AI 面板未就绪，请先唤醒后重试')
          const captured = await window.api.notesCaptureSource(webContentsId, meta.modelId, meta.modelName)
          if (!captured.success || !captured.data) throw new Error(captured.error || '读取对话失败')
          conversationId = captured.data.id
        } else if (effectiveSource.startsWith('web:')) {
          const webSource = webSources.find(item => encodeWebKey(item.paneId, item.tabId) === effectiveSource)
          if (!webSource) throw new Error('网页来源已关闭，请重新选择')
          const captured = await window.api.webclip.capture(webSource.url)
          if (!captured.success || !captured.data) throw new Error(captured.error || '抓取网页失败')
          if (!captured.data.txtContent.trim()) {
            throw new Error(captured.data.warnings[0] || '未提取到网页正文')
          }
          if (captured.data.warnings.length > 0) showHint(`网页正文已抓取：${captured.data.warnings[0]}`)
          material = {
            kind: 'webpage',
            fileName: captured.data.fileName,
            text: captured.data.txtContent
          }
        } else {
          const doc = decodeDocKey(effectiveSource)
          if (!doc) throw new Error('请选择生成来源')
          // 文档归属由材料自身的工作区绑定决定：跨工作区选择时落文档所在 vault
          material = await resolveVaultDocumentMaterial(doc.vaultRoot, doc.relativePath)
          target = { vaultRoot: doc.vaultRoot }
        }
        const result = await window.api.mindmapsStart(
          conversationId,
          platform,
          request.trim(),
          material,
          target,
          // 空白导图接管：生成结果覆盖进当前打开的无来源导图（id 延续），
          // 不留孤儿空白文件。只有「真空白」（无实质内容）的导图才可被接管——
          // 有手工内容的无来源导图按新图生成，避免销毁手工内容；
          // 无法确认内容（画布未就绪）时保守地按新图生成。
          activeEntry && !activeEntry.source && savedSnapshot && isBlankMindmapContent(savedSnapshot.markdown)
            ? activeEntry.id
            : undefined
        )
        if (!result.success || !result.data) throw new Error(result.error || '启动失败')
        setTask(result.data)
        const saved = composerDrafts.get(draftKey)
        if (saved) saved.generate = ''
      } else {
        if (!activeMap) throw new Error('请先选择导图')
        const snapshot = editorRef.current?.snapshot()
        if (!snapshot) throw new Error('画布未就绪')
        // 调整上下文只能采自该导图的来源会话：无匹配则省略 live 来源，降级为已存快照。
        let sourcePane: typeof aiSources[number] | undefined
        if (activeEntry?.source && /^https?:\/\//.test(activeEntry.source)) {
          sourcePane = await findLiveSourcePane(activeEntry.source)
          if (!sourcePane) showHint('未找到来源会话面板，本次调整使用已存快照')
        }
        const liveRef = sourcePane ? useAppStore.getState().webviewRefs.get(sourcePane.paneId) : undefined
        const result = await window.api.mindmapsModify({
          mindmapId: activeMap.id,
          expectedUpdatedAt: snapshot.updatedAt,
          platformId: platform,
          instructions: request,
          candidateId: candidate?.id,
          newSession,
          includeSourceContext,
          source: liveRef && sourcePane ? { webContentsId: liveRef.getWebContentsId() || undefined, platformId: sourcePane.modelId, name: sourcePane.modelName } : undefined
        })
        if (!result.success || !result.data) throw new Error(result.error || '调整启动失败')
        setTask(result.data)
        setNewSession(false)
        const saved = composerDrafts.get(draftKey)
        if (saved) saved.modify = ''
      }
    } catch (exception) { setError(exception instanceof Error ? exception.message : '操作失败') }
    finally { setPreparing(false) }
  }

  const deleteMap = async (entry: MindmapLibraryEntry): Promise<void> => {
    if (!window.confirm(`确定删除「${entry.title}」吗？`)) return
    const result = await window.api.mindmapsDelete(entry.id)
    if (!result.success) { setError(result.error || '删除失败'); return }
    if (activeId === entry.id) setActiveId(null)
    void refresh()
  }

  const renderEntry = (entry: MindmapLibraryEntry): JSX.Element => {
    const isActive = entry.id === activeId
    // 所在文件夹（工作区相对，去掉文件名）：导图可在工作区任意位置后，
    // 路径成为条目身份的一部分——同名导图靠它区分。位于根目录时不显示（没有可说的）。
    const parentDir = entry.relativePath.includes('/')
      ? entry.relativePath.replace(/\/[^/]*$/, '')
      : ''
    return (
      <div key={entry.id} className="group">
        <button
          type="button"
          onClick={() => setActiveId(isActive ? null : entry.id)}
          className={`w-full text-left flex items-center gap-1.5 py-1 px-2 rounded-md transition-colors select-none text-body ${
            isActive
              ? 'bg-blue-500/10 dark:bg-blue-500/20 text-primary dark:text-blue-400 font-medium'
              : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/5'
          }`}
        >
          <AppIcon
            name="diagram_flow_horizontal"
            size={19}
            className={`shrink-0 ${entry.stale ? 'text-gray-300' : 'text-indigo-500 dark:text-indigo-400'}`}
          />
          <span className="flex-1 min-w-0">
            <span className={`block truncate ${entry.stale ? 'text-gray-400 line-through' : ''}`}>{entry.title}</span>
            {parentDir && (
              <span
                className="block truncate text-caption text-gray-400 dark:text-gray-500 leading-tight"
                // rtl + 左对齐是开头截断的标准技巧：省略号落在路径开头，
                // 区分度最高的末尾几级始终可见；不加 unicode-bidi 以免 plaintext 重置方向使技巧失效。
                style={{ direction: 'rtl', textAlign: 'left' }}
                title={parentDir}
              >
                {parentDir}
              </span>
            )}
          </span>
          <span
            role="button"
            tabIndex={-1}
            onClick={event => { event.stopPropagation(); void deleteMap(entry) }}
                className="shrink-0 opacity-0 group-hover:opacity-100 w-6 h-6 rounded flex items-center justify-center text-gray-400 hover:text-rose-500 dark:hover:text-rose-400 transition-opacity"
            title="删除导图"
          >
            <AppIcon name="delete_outline" size={15} />
          </span>
        </button>
        {entry.stale && (
          <div
            className="pl-8 py-0.5 flex items-center gap-1.5"
            onClick={event => event.stopPropagation()}
          >
            <span className="text-caption text-amber-600 dark:text-amber-400">来源已失效</span>
            {entry.location === 'vault' && entry.vaultRoot && docChoices.some(choice => normalizeRootKey(choice.vaultRoot) === normalizeRootKey(entry.vaultRoot!)) && (
              <select
                value=""
                onClick={event => event.stopPropagation()}
                onChange={event => {
                  const target = event.target.value
                  if (!target) return
                  void window.api.mindmapsSetSource(entry.id, target).then(result => {
                    if (!result.success) setError(result.error || '重新绑定失败')
                    void refresh()
                  })
                }}
                className="text-caption text-primary bg-transparent rounded px-0.5 cursor-pointer hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                title="重新绑定到工作区文档"
              >
                <option value="">重绑…</option>
                {docChoices
                  .filter(choice => normalizeRootKey(choice.vaultRoot) === normalizeRootKey(entry.vaultRoot!))
                  .map(choice => (
                  <option key={choice.relativePath} value={choice.relativePath}>{choice.relativePath}</option>
                ))}
              </select>
            )}
            <span
              role="button"
              tabIndex={-1}
              onClick={event => {
                event.stopPropagation()
                void window.api.mindmapsSetSource(entry.id, '').then(result => {
                  if (!result.success) setError(result.error || '解除绑定失败')
                  void refresh()
                })
              }}
              className="text-caption text-gray-400 hover:text-primary cursor-pointer"
              title="解除绑定（导图保留为无来源）"
            >
              解绑
            </span>
          </div>
        )}
      </div>
    )
  }

  const sourceIsConversation = activeEntry ? /^https?:\/\//.test(activeEntry.source) : false
  const sourceIsDocument = Boolean(activeEntry?.source) && !sourceIsConversation

  // ── 共享 composer 支撑值 ──
  const submitLabel = preparing ? '处理中…' : busy ? '生成中…' : mode === 'generate' ? '生成新图' : candidate ? '继续调整' : '调整导图'
  const composerModeOptions: Array<{ value: 'generate' | 'modify'; label: string }> = [
    ...(activeMap ? [{ value: 'modify' as const, label: '调整当前图' }] : []),
    { value: 'generate' as const, label: '生成新图' }
  ]
  // 来源选择合并为单个 chip（AI 面板/浏览器网页/工作区文档在同一菜单里分组列出），
  // 普通样式不高亮，悬浮于画布右上方输入条之上，仅生成模式出现。
  // 文档来源覆盖全部候选 vault（布局内任一工作区 + 默认知识库），按 vault 分组；
  // 值编码：ai:<paneId> / web:<paneId>\x01<tabId> / doc:<vaultRoot>\x01<相对路径>。
  const sourceChoices = useMemo(() => {
    const ais: SourcePickerItem[] = aiSources.map(item => ({
      value: `ai:${item.paneId}`,
      label: item.hibernated ? `${item.modelName}（休眠）` : item.modelName,
      searchText: `${item.modelName} ${item.modelId}`,
      disabled: !!item.hibernated,
      disabledTitle: '面板休眠中，先唤醒'
    }))
    const webs: SourcePickerItem[] = webSources.map(item => {
      let detail = item.url
      let host = item.url
      try {
        const parsed = new URL(item.url)
        host = parsed.host.replace(/^www\./, '')
        detail = `${host}${parsed.pathname === '/' ? '' : parsed.pathname}`
      } catch {
        // URL 无法解析时保留原始地址作为搜索与展示文本
      }
      const label = item.title.trim() || host
      return {
        value: encodeWebKey(item.paneId, item.tabId),
        label,
        detail,
        searchText: `${label} ${item.url}`
      }
    })
    const docs: SourcePickerItem[] = docChoices.map(choice => ({
      value: choice.key,
      label: choice.label,
      searchText: `${choice.label} ${choice.relativePath} ${choice.vaultName}`
    }))
    return { ais, webs, docs }
  }, [aiSources, webSources, docChoices])
  // 文档组按 vault 候选顺序分组（绑定 vault 在前、默认知识库最后），组头显示工作区名
  const docSourceGroups = useMemo<SourcePickerDocGroup[]>(() => {
    return vaultCandidates
      .map(root => ({
        root,
        label: vaultDisplayName(root),
        items: sourceChoices.docs.filter(doc => {
          const decoded = decodeDocKey(doc.value)
          return decoded ? normalizeRootKey(decoded.vaultRoot) === normalizeRootKey(root) : false
        })
      }))
      .filter(group => group.items.length > 0)
  }, [vaultCandidates, sourceChoices])
  const genSourceLabel = useMemo(() => {
    if (genSource === 'blank') return ''
    const hit = [...sourceChoices.ais, ...sourceChoices.webs, ...sourceChoices.docs].find(item => item.value === genSource)
    return hit?.label || ''
  }, [genSource, sourceChoices])
  // 来源行：悬浮于画布右下角（输入条上方），左端是生成来源选择 chip，右端是当前导图来源 chip。
  // 脱离文档流绝对定位，画布在 chip 下方连续渲染，不再出现白色横带。
  // 选择控件只在「全新创建」（无打开导图或打开的导图无来源）时出现——
  // 已有来源的导图生成新图固定沿用原来源，不提供改选（语义见 submit）。
  const showSourceSelector = mode === 'generate' && !activeEntry?.source &&
    (sourceChoices.ais.length > 0 || sourceChoices.webs.length > 0 || sourceChoices.docs.length > 0)
  const sourceSelectRow = (showSourceSelector || activeEntry?.source) ? (
    <div className="absolute left-3 right-3 bottom-1.5 z-30 flex items-center gap-2 pointer-events-none">
      {showSourceSelector ? (
        <div className="pointer-events-auto shrink-0">
        <CustomDropdown
          value={genSource === 'blank' ? null : genSource}
          disabled={preparing || busy}
          onChange={value => setGenSource(value)}
          placeholder="选择来源"
          direction="up"
          dropdownWidth="w-64"
          className="shrink-0"
          buttonClassName="h-7 px-2.5 rounded-full border border-black/[0.1] dark:border-white/[0.12] text-xs text-gray-500 dark:text-gray-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] flex items-center gap-1 max-w-[180px] truncate disabled:opacity-50"
          renderContent={(onClose) => (
            <MindmapSourcePicker
              aiItems={sourceChoices.ais}
              webItems={sourceChoices.webs}
              docGroups={docSourceGroups}
              value={genSource}
              onSelect={value => {
                setGenSource(value)
                onClose()
              }}
            />
          )}
          displayText={genSourceLabel || undefined}
        />
        </div>
      ) : null}
      <div className="flex-1 min-w-0" />
      {activeEntry?.source ? (
        <div className="pointer-events-auto shrink-0">
        <MindmapSourceChip
          source={activeEntry.source}
          stale={activeEntry.stale}
          onOpenSource={
            activeEntry.stale
              ? undefined
              : sourceIsConversation && onOpenConversationUrl
                ? () => onOpenConversationUrl(activeEntry.source)
                : sourceIsDocument && activeEntry.vaultRoot && onOpenDocument
                  ? () => onOpenDocument(activeEntry.source, activeEntry.vaultRoot!)
                  : undefined
          }
        />
        </div>
      ) : null}
    </div>
  ) : null
  const modifyOptionsSlot = mode === 'modify' ? (
    <>
      <button
        type="button"
        disabled={busy || preparing}
        onClick={() => setNewSession(value => !value)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 ${
          newSession ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-black/[0.08] dark:border-white/10 text-gray-500 dark:text-gray-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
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
          includeSourceContext ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-black/[0.08] dark:border-white/10 text-gray-500 dark:text-gray-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
        }`}
        title="提交时附上来源内容（有 live 面板用最新会话，否则用本地快照）"
      >
        <AppIcon name="attachment" size={13} />
        <span>包含源</span>
      </button>
    </>
  ) : null

  // 「更多」菜单：迁入文件库后曾被整体丢失（本组件从未实现过），导出/新建/删除在此补回。
  // 菜单经 MindmapEditor 的 titleSlot portal 进入面板头部标题行右侧。
  const actionsMenu = (
    <MindmapActionsMenu
      disabled={busy || preparing}
      onNewBlank={() => void createBlank()}
      {...(activeMap && activeEntry ? {
        onExportMarkdown: () => {
          downloadMindmapMarkdown(
            panelRef.current?.getMarkdown() || activeMap.markdown,
            activeMap.title
          )
        },
        onExportPng: () => panelRef.current?.exportPng(),
        onExportSvg: () => panelRef.current?.exportSvg(),
        onExportFreemind: () => showHint(exportMindmapFreemind(panelRef.current?.getMarkdown() || activeMap.markdown, activeMap.title)),
        onRevealInFolder: () => {
          const root = activeEntry.location === 'vault' && activeEntry.vaultRoot ? activeEntry.vaultRoot : defaultVaultRoot
          if (!root || !activeEntry.relativePath) return
          void window.api.workbench.revealFile(root, activeEntry.relativePath)
        },
        onDelete: () => void deleteMap(activeEntry)
      } : {})}
    />
  )

  return (
    <div ref={workspaceRootRef} data-mindmap-workspace className="flex-1 min-h-0 flex overflow-hidden relative">
      {sidebarDragging && (
        <div className="fixed inset-0 z-popover cursor-col-resize select-none bg-transparent no-drag" />
      )}
      {/* 库列表 */}
      {libraryOpen && (
      <div className="h-full shrink-0 flex flex-col min-h-0 overflow-hidden bg-white/50 dark:bg-transparent" style={{ width: effectiveWidth }}>
        <div
          {...(onDragPointerDown ? { 'data-pane-menu': true } : {})}
          className="h-10 shrink-0 flex items-center justify-between px-2.5 border-b border-black/5 dark:border-white/5 overflow-hidden cursor-grab active:cursor-grabbing select-none"
          onPointerDown={(event) => {
            const target = event.target as HTMLElement
            if (target.closest('button, input, select, textarea, a')) return
            onDragPointerDown?.(event)
          }}
        >
          <span className="text-label font-medium text-text-primary">导图库</span>
          <button
            type="button"
            onClick={() => void createBlank()}
            className="w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-primary hover:bg-primary-fill/10 transition-colors"
            title="新建导图"
          >
            <AppIcon name="add" size={15} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-1.5">
          {vaultCandidates
            .filter(root => !defaultVaultRoot || normalizeRootKey(root) !== normalizeRootKey(defaultVaultRoot))
            .map(root => {
              const entries = Object.entries(vaultGroups).find(([groupRoot]) => normalizeRootKey(groupRoot) === normalizeRootKey(root))?.[1] || []
              if (!entries.length) return null
              return (
                <div key={root}>
                  <div className="px-2 pt-1.5 pb-0.5 text-caption text-gray-400" title={root}>{vaultDisplayName(root)}</div>
                  {entries.map(renderEntry)}
                </div>
              )
            })}
          <div className="px-2 pt-1.5 pb-0.5 text-caption text-gray-400" title={defaultVaultRoot}>{defaultVaultRoot ? (defaultVaultRoot.split(/[/\\]/).filter(Boolean).pop() || '全局') : '全局'}</div>
          {globalEntries.map(renderEntry)}
          {!globalEntries.length && !vaultEntries.length && (
            <div className="px-2 py-3 text-caption text-gray-400">还没有导图</div>
          )}
        </div>
      </div>
      )}
      {libraryOpen && (
        <div
          onPointerDown={handleSidebarSplitterDown}
          className={`group relative w-[9px] -ml-[4px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
            sidebarDragging ? 'bg-primary-fill/60' : 'bg-transparent'
          }`}
          title="拖拽调整侧栏宽度"
        >
          <div
            className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
              sidebarDragging ? 'bg-primary-fill/60' : ''
            }`}
          />
        </div>
      )}

      {/* 画布 + 底部生成条 */}
      <div className={`flex-1 min-w-0 min-h-0 flex flex-col ${libraryOpen ? 'border-l border-black/5 dark:border-white/5' : ''}`}>
        <div className="flex-1 min-h-0 relative">
        {activeMap ? (
          <MindmapEditor
            key={activeMap.id}
            theme={appTheme}
            titleSlot={titleSlotEl}
            conversationId=""
            map={activeMap}
            onReload={() => void refresh()}
            controls={actionsMenu}
            notice={null}
            editorRef={editorRef}
            panelRef={panelRef}
            previewMarkdown={candidatePreview?.markdown}
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-text-secondary gap-3">
            <AppIcon name="diagram_flow_horizontal" size={40} className="text-gray-300" />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void createBlank()}
                className="px-3 py-1.5 rounded-lg bg-primary-fill/10 text-primary text-label hover:bg-primary-fill/20 transition-colors"
              >
                新建导图
              </button>
            </div>
          </div>
        )}
        {/* 来源行悬浮于画布右下角（输入条上方）：脱离文档流，画布在其下方连续渲染 */}
        {sourceSelectRow}
        </div>

        {/* 候选条 */}
        {candidate && activeMap && (
          <div className="flex items-center gap-2 px-3 py-1.5 border-t border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900/40 text-label">
            <AppIcon name="rate_review" size={15} className="text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="flex-1 min-w-0 truncate text-amber-800 dark:text-amber-300">
              {candidatePreview?.conflict || '有一份待确认的修改候选'}
            </span>
            <button type="button" onClick={() => void applyCandidate()} disabled={preparing} className="px-2 py-0.5 rounded bg-primary-fill text-white text-caption hover:bg-primary-fill/90 disabled:opacity-50">应用</button>
            <button type="button" onClick={() => void discardCandidate()} disabled={preparing} className="px-2 py-0.5 rounded text-text-secondary hover:bg-black/5 dark:hover:bg-white/10 text-caption disabled:opacity-50">放弃</button>
          </div>
        )}

        {/* 选区插入确认条（短文本 direct 已在后台直插，这里只出现长文确认） */}
        {selection && !selection.direct && (
          <div className="flex items-center gap-2 px-3 py-1.5 border-t border-primary/25 bg-primary-fill/[0.06] text-label">
            <AppIcon name="diagram_flow_horizontal" size={15} className="text-primary shrink-0" />
            <span className="flex-1 min-w-0 truncate text-text-primary" title={selection.text}>
              {activeId ? `插入到「${activeEntry?.title || '当前导图'}」${activeMap ? '' : ''}` : '插入到新建导图'}：{selection.text}
            </span>
            <button type="button" onClick={() => void runSelectionInsert(selection)} className="px-2 py-0.5 rounded bg-primary-fill text-white text-caption hover:bg-primary-fill/90">插入</button>
            <button type="button" onClick={() => setSelection(null)} className="px-2 py-0.5 rounded text-text-secondary hover:bg-black/5 dark:hover:bg-white/10 text-caption">放弃</button>
          </div>
        )}

        {/* 任务状态 */}
        {task && !['done', 'cancelled'].includes(task.phase) && (
          <div className="flex items-center gap-2 px-3 py-1 border-t border-black/[0.05] dark:border-white/10 text-caption text-text-secondary">
            <span className="flex-1 min-w-0 truncate">{task.error || taskLabels[task.phase]}</span>
            {busy && <button type="button" className="text-gray-500 dark:text-gray-400 hover:text-rose-500 dark:hover:text-rose-400" onClick={() => void window.api.mindmapsCancel(task.id)}>取消</button>}
            {['loading', 'generating', 'error'].includes(task.phase) && <button type="button" className="text-primary" onClick={() => void window.api.mindmapsShow(task.id)}>查看生成网页</button>}
          </div>
        )}
        {error && (
          <div className="flex items-center gap-2 px-3 py-1 border-t border-rose-200 bg-rose-50 dark:border-rose-500/30 dark:bg-rose-950/30 text-caption text-rose-600 dark:text-rose-300">
            <span className="flex-1 min-w-0">{error}</span>
            <button type="button" className="shrink-0 text-rose-400 hover:text-rose-600 dark:hover:text-rose-200" onClick={() => setError('')} title="关闭">
              <AppIcon name="close" size={14} />
            </button>
          </div>
        )}
        {hint && !error && (
          <div className="px-3 py-1 border-t border-amber-200/60 bg-amber-50 dark:bg-amber-950/30 text-caption text-amber-700 dark:text-amber-400">{hint}</div>
        )}

        {/* 生成/调整输入条 */}
        <MindmapComposer
          mode={mode}
          modeOptions={composerModeOptions}
          onModeChange={changeMode}
          platform={platform}
          onPlatformChange={applyPlatform}
          request={request}
          onRequestChange={updateRequest}
          onSubmit={() => void submit()}
          busy={busy}
          preparing={preparing}
          submitDisabled={mode === 'modify' && (!request.trim() || !activeMap)}
          submitLabel={submitLabel}
          placeholder={mode === 'generate' ? '输入新图要求（可选）…' : candidate ? '继续调整候选稿…' : '描述想调整的内容…'}
          modeDisabled={!!candidate}
          footerSlot={modifyOptionsSlot}
        />
      </div>
    </div>
  )
}

