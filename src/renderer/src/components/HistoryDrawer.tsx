import type { HistoryListItem, SummaryHistoryListItem } from '../../../shared/types/history'
import { useState, useEffect, useMemo } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { useAppStore, HistoryItem, SummaryHistoryItem } from '../store/appStore'
import { useAgentSessionStore } from '../store/agentSessionStore'
import ConfirmModal from './ConfirmModal'
import RenameModal from './RenameModal'
import logo from '../assets/logo.png'
import { openUpdateModal, useUpdateReminder } from '../hooks/useUpdateState'
import { AppIcon } from './icons/AppIcon'
import WorkbenchSidebarSearchBar from './workbench/WorkbenchSidebarSearchBar'
import { AgentSessionNamingAction } from './workbench/agent/AgentSessionNamingAction'
import type { AgentSessionSummary } from '../types/agent'

type HistoryTab = 'web' | 'agent'
type SelectionKind = 'conversation' | 'summary' | 'agent'
type WebEntry =
  | { kind: 'conversation'; item: HistoryListItem }
  | { kind: 'summary'; item: SummaryHistoryListItem }

const webEntryTime = (entry: WebEntry): number =>
  entry.kind === 'conversation' ? entry.item.updatedAt : entry.item.timestamp

/** Web AI 会话类型标签：对话按产品模式区分，总结单独一类；存量无模式记录即旧多 AI 对话 */
const webEntryTag = (entry: WebEntry): string => {
  if (entry.kind === 'summary') return '总结'
  switch (entry.item.productMode ?? 'multi_ai') {
    case 'task_assignment': return '任务分发'
    case 'debate': return '双主辩论'
    case 'free_workbench': return '自由工作台'
    case 'workbench': return '工作台'
    default: return '多模型'
  }
}

interface HistoryDrawerProps {
  isOpen: boolean
  onClose: () => void
  onSelectHistory?: (item: HistoryItem) => void
  onSelectSummaryHistory?: (item: SummaryHistoryItem) => void
  onSelectAgentSession?: (sessionId: string) => void
  activeHistoryId?: string
}

/**
 * 历史记录抽屉组件
 * 从左侧滑出，分「Web AI 对话」与「Agent 对话」两类；
 * Web AI 对话合并展示对话与总结记录，用标签区分多模型/任务分发/辩论/工作台/总结等类型
 */
function HistoryDrawer({ isOpen, onClose, onSelectHistory, onSelectSummaryHistory, onSelectAgentSession, activeHistoryId }: HistoryDrawerProps): JSX.Element {
  const [searchQuery, setSearchQuery] = useState('')
  const [isSelectionMode, setIsSelectionMode] = useState(false)
  const [selection, setSelection] = useState<Record<string, SelectionKind>>({})
  const [activeTab, setActiveTab] = useState<HistoryTab>('web')
  const [showConfirmDelete, setShowConfirmDelete] = useState(false)
  const [showRenameModal, setShowRenameModal] = useState(false)
  const [renameType, setRenameType] = useState<'conversation' | 'summary' | 'agent'>('conversation')
  const [renameTargetId, setRenameTargetId] = useState<string>('')
  const [renameValue, setRenameValue] = useState('')
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const { hasUpdate } = useUpdateReminder()
  const {
    historyList: history,
    summaryHistoryList: summaryHistory,
    historySaveError,
    historyReadWarning,
    retryHistorySave,
    historyTotalCount,
    summaryHistoryTotalCount,
    loadMoreHistory,
    loadMoreSummaryHistory,
    removeHistories,
    removeSummaryHistories,
    updateHistory,
    updateSummaryHistory,
    models
  } = useAppStore()
  const agentSessions = useAgentSessionStore((s) => s.sessions)
  const agentFetchSessions = useAgentSessionStore((s) => s.fetchSessions)
  const agentDeleteSession = useAgentSessionStore((s) => s.deleteSession)
  const agentRenameSession = useAgentSessionStore((s) => s.renameSession)
  const agentCurrentSessionId = useAgentSessionStore((s) => s.currentSessionId)

  // 抽屉打开时拉取一次 Agent 会话列表；会话内新消息返回后列表已在 store 中
  useEffect(() => {
    if (isOpen) {
      void agentFetchSessions()
    }
  }, [isOpen, agentFetchSessions])

  // 是否还有更老的磁盘记录未加载进内存
  const hasMoreHistory = history.length < historyTotalCount
  const hasMoreSummaryHistory = summaryHistory.length < summaryHistoryTotalCount

  const handleLoadMore = async (): Promise<void> => {
    if (isLoadingMore) return
    // 搜索激活时分页会与过滤索引错位，禁用加载更多
    if (searchQuery.trim() !== '') return
    setIsLoadingMore(true)
    try {
      await Promise.all([
        hasMoreHistory ? loadMoreHistory() : Promise.resolve(),
        hasMoreSummaryHistory ? loadMoreSummaryHistory() : Promise.resolve()
      ])
    } catch (err) {
      console.error('[HistoryDrawer] loadMore failed:', err)
    } finally {
      setIsLoadingMore(false)
    }
  }

  // 合并 Web AI 两类记录（对话/总结），按更新时间倒序；数据层仍各自独立
  const webEntries = useMemo<WebEntry[]>(() => {
    const entries: WebEntry[] = [
      ...history.map(item => ({ kind: 'conversation', item }) as WebEntry),
      ...summaryHistory.map(item => ({ kind: 'summary', item }) as WebEntry)
    ]
    entries.sort((a, b) => webEntryTime(b) - webEntryTime(a))
    return entries
  }, [history, summaryHistory])

  const [searchResults, setSearchResults] = useState<WebEntry[] | null>(null)
  useEffect(() => {
    let active = true
    setSearchResults(null)
    // Agent 会话仅内存中已有列表，直接本地过滤；历史/总结走磁盘搜索
    if (!searchQuery.trim() || activeTab === 'agent') return
    const timer = setTimeout(() => {
      void Promise.all([
        window.api.historySearch('conversation', searchQuery),
        window.api.historySearch('summary', searchQuery)
      ]).then(([conversations, summaries]) => {
        if (!active) return
        const entries: WebEntry[] = []
        if (conversations.success) {
          for (const item of conversations.data ?? []) entries.push({ kind: 'conversation', item: item as HistoryListItem })
        }
        if (summaries.success) {
          for (const item of summaries.data ?? []) entries.push({ kind: 'summary', item: item as SummaryHistoryListItem })
        }
        entries.sort((a, b) => webEntryTime(b) - webEntryTime(a))
        setSearchResults(entries)
      })
    }, 200)
    return () => { active = false; clearTimeout(timer) }
  }, [searchQuery, activeTab])
  const queryLower = searchQuery.trim().toLowerCase()
  const filteredWebEntries = searchResults ?? (queryLower === ''
    ? webEntries
    : webEntries.filter(entry => entry.kind === 'summary'
      ? entry.item.title.toLowerCase().includes(queryLower) || entry.item.preview.toLowerCase().includes(queryLower)
      : entry.item.title.toLowerCase().includes(queryLower)))
  const filteredAgentSessions: AgentSessionSummary[] = queryLower === ''
    ? agentSessions
    : agentSessions.filter(item =>
      (item.title || '').toLowerCase().includes(queryLower) ||
      (item.model || '').toLowerCase().includes(queryLower) ||
      (item.cwd || '').toLowerCase().includes(queryLower)
    )

  // 获取模型名称
  const getModelNames = (modelIds: string[]) => {
    return modelIds
      .map(id => models.find(m => m.id === id)?.name || id)
      .join(', ')
  }

  // 获取第一条总结用户消息作为预览
  const getSummaryPreviewText = (item: SummaryHistoryListItem): string => item.preview || '无预览内容'

  const openRename = (type: 'conversation' | 'summary' | 'agent', id: string, currentText: string) => {
    setRenameType(type)
    setRenameTargetId(id)
    setRenameValue(currentText)
    setShowRenameModal(true)
  }

  const closeRename = () => {
    setShowRenameModal(false)
    setRenameTargetId('')
    setRenameValue('')
  }

  // 切换选择模式
  const toggleSelectionMode = () => {
    if (isSelectionMode) {
      setSelection({})
    }
    setIsSelectionMode(!isSelectionMode)
  }

  // 确认删除所选项
  const confirmDelete = () => {
    const selectedIds = Object.keys(selection)
    if (selectedIds.length > 0) {
      if (activeTab === 'agent') {
        selectedIds.forEach(id => void agentDeleteSession(id))
      } else {
        // 对话与总结分属两套磁盘存储，按选入时记录的类型拆分删除
        const conversationIds = selectedIds.filter(id => selection[id] === 'conversation')
        const summaryIds = selectedIds.filter(id => selection[id] === 'summary')
        if (conversationIds.length) void removeHistories(conversationIds)
        if (summaryIds.length) void removeSummaryHistories(summaryIds)
      }
      setSelection({})
      setIsSelectionMode(false)
      setShowConfirmDelete(false)
    }
  }

  // 处理选择 Web AI 记录（对话/总结）
  const handleSelectWebEntry = async (entry: WebEntry) => {
    const id = entry.item.id
    if (isSelectionMode) {
      setSelection(prev => {
        if (prev[id]) {
          const next = { ...prev }
          delete next[id]
          return next
        }
        return { ...prev, [id]: entry.kind }
      })
      return
    }
    if (entry.kind === 'conversation') {
      if (!onSelectHistory) return
      const result = await window.api.historyGet('conversation', entry.item.id)
      if (!result.success || !result.data) { alert(result.error || '读取历史失败'); return }
      const full = result.data as HistoryItem
      useAppStore.setState(state => ({ history: [full, ...state.history.filter(old => old.id !== full.id)].slice(0, 100) }))
      onSelectHistory(full)
      onClose()
      return
    }
    if (!onSelectSummaryHistory) return
    const result = await window.api.historyGet('summary', entry.item.id)
    if (!result.success || !result.data) { alert(result.error || '读取总结历史失败'); return }
    const full = result.data as SummaryHistoryItem
    useAppStore.setState(state => ({ summaryHistory: [full, ...state.summaryHistory.filter(old => old.id !== full.id)].slice(0, 100) }))
    onSelectSummaryHistory(full)
    onClose()
  }

  // 处理选择 Agent 会话
  const handleSelectAgent = (item: AgentSessionSummary) => {
    if (isSelectionMode) {
      setSelection(prev => {
        if (prev[item.id]) {
          const next = { ...prev }
          delete next[item.id]
          return next
        }
        return { ...prev, [item.id]: 'agent' }
      })
      return
    }
    onSelectAgentSession?.(item.id)
  }

  return (
    <>
      {/* 遮罩层 */}
      <div
        className={`fixed inset-0 overlay z-40 transition-opacity duration-200 ${isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        onClick={isOpen ? onClose : undefined}
      />
      <RenameModal
        isOpen={showRenameModal}
        title="重命名"
        placeholder={renameType === 'summary' ? '输入新的总结标题' : '输入新的对话标题'}
        initialValue={renameValue}
        footerStart={renameType === 'agent' ? (
          <AgentSessionNamingAction
            open={showRenameModal}
            sessionId={renameTargetId}
            onCloseModal={() => { closeRename(); onClose() }}
          />
        ) : undefined}
        onCancel={closeRename}
        onConfirm={async (value) => {
          if (renameType === 'conversation') {
            await updateHistory(renameTargetId, { title: value })
          } else if (renameType === 'summary') {
            await updateSummaryHistory(renameTargetId, { title: value })
          } else {
            await agentRenameSession(renameTargetId, value)
          }
          closeRename()
        }}
      />

        {/* 抽屉面板 */}
        <div 
          className={`fixed left-0 top-0 bottom-0 w-[500px] glass-panel-heavy border-r border-white/40 dark:border-white/10 z-50 flex flex-col rounded-r-3xl overflow-hidden transform transition-all duration-300 ease-in-out ${
            isOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full shadow-none'
          }`}
          onClick={e => e.stopPropagation()}
        >
          {/* 头部 */}
          {/* drag-region：头部空白区可拖动窗口（原生 app-region 几何命中），
              按钮/链接等交互控件由全局 no-drag 规则自动减除 */}
          <div className="relative flex items-center justify-between p-4 border-b border-white/40 dark:border-white/10 drag-region">
            {/* 左侧 Logo 和产品名称 */}
            {hasUpdate ? (
              <button
                type="button"
                onClick={(event) => openUpdateModal(event.currentTarget)}
                className="flex items-center gap-2 text-text-primary rounded-lg hover:bg-white/60 transition-colors dark:hover:bg-white/10"
                title="发现新版本，查看更新"
              >
                <img src={logo} alt="MultiDeck Logo" className="w-6 h-6 object-contain" />
                <span className="font-semibold text-primary text-body tracking-wide">MultiDeck</span>
                <span className="text-tiny leading-none font-bold text-red-500 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded-full dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-300">NEW</span>
              </button>
            ) : (
              <div className="flex items-center gap-2 text-text-primary">
                <img src={logo} alt="MultiDeck Logo" className="w-6 h-6 object-contain" />
                <span className="font-semibold text-primary text-body tracking-wide">MultiDeck</span>
              </div>
            )}

            {historyReadWarning && <span className="text-caption text-amber-700 dark:text-amber-300" title={historyReadWarning}>历史读取提示</span>}
            {historySaveError && <button className="text-label text-red-600 hover:underline dark:text-red-300" title={historySaveError} onClick={() => void retryHistorySave()}>历史保存失败，重试</button>}
            {/* 中间标题 */}
            <div className="absolute left-1/2 transform -translate-x-1/2">
              <h2 className="text-title font-semibold text-text-primary">历史记录</h2>
            </div>

            <div className="flex items-center gap-2 z-10">
              {!isSelectionMode ? (
                <>
                  {(activeTab === 'web' ? webEntries.length > 0 : agentSessions.length > 0) && (
                    <button
                      onClick={toggleSelectionMode}
                      className="text-text-secondary hover:text-red-500 transition-colors p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10"
                      title="开启多选删除"
                    >
                      <AppIcon name="delete" size={16} />
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    onClick={toggleSelectionMode}
                    className="text-label px-2.5 py-1 rounded-lg bg-sidebar text-text-secondary hover:text-text-primary hover:bg-gray-100 transition-all border border-gray-200 dark:border-white/10 dark:hover:bg-white/10"
                  >
                    取消
                  </button>
                  <button
                    disabled={Object.keys(selection).length === 0}
                    onClick={() => setShowConfirmDelete(true)}
                    className="text-label px-2.5 py-1 rounded-lg bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white border border-red-500/20 hover:border-red-500 transition-all disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1.5"
                  >
                    <AppIcon name="delete" size={14} />
                    确认删除 {Object.keys(selection).length > 0 && `(${Object.keys(selection).length})`}
                  </button>
                </>
              )}
              <button
                onClick={onClose}
                className="text-text-secondary hover:text-text-primary transition-colors ml-1"
              >
                <AppIcon name="close" size={20} />
              </button>
            </div>
          </div>

        {/* 搜索框 */}
        <WorkbenchSidebarSearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="搜索历史记录..."
          onClose={searchQuery ? () => setSearchQuery('') : undefined}
          closeLabel="清空搜索"
          className="p-3 pb-2 shrink-0"
        />

        {/* 标签页 */}
        <div className="flex px-4 gap-6 border-b border-gray-200 dark:border-white/10">
          <button
            onClick={() => {
              setActiveTab('web')
              setIsSelectionMode(false)
              setSelection({})
            }}
            className={`py-2.5 text-body font-medium transition-all border-b-2 ${activeTab === 'web'
              ? 'border-primary text-primary'
              : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
          >
            Web AI 对话
          </button>
          <button
            onClick={() => {
              setActiveTab('agent')
              setIsSelectionMode(false)
              setSelection({})
            }}
            className={`py-2.5 text-body font-medium transition-all border-b-2 ${activeTab === 'agent'
              ? 'border-primary text-primary'
              : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
          >
            Agent 对话
          </button>
        </div>

        {/* 历史记录列表 */}
        <div className="flex-1 overflow-y-auto p-3">
          {activeTab === 'web' ? (
            /* Web AI 对话列表：对话与总结合并，按类型标签区分 */
            filteredWebEntries.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-500 dark:text-gray-400">
                <AppIcon name="forum" size={36} className="mb-2" />
                <p>{searchQuery ? '未找到匹配的记录' : '暂无 Web AI 对话记录'}</p>
              </div>
            ) : (
              <>
              <Virtuoso
                data={filteredWebEntries}
                itemContent={(_index, entry) => {
                  const item = entry.item
                  const isSummary = entry.kind === 'summary'
                  const isSelected = !!selection[item.id]
                  const isActive = activeHistoryId === item.id
                  const displayTitle = isSummary ? item.title : item.title || '(无消息)'
                  const modelIds = isSummary ? (item as SummaryHistoryListItem).selectedModels : (item as HistoryListItem).models
                  return (
                    <div className="pb-2.5">
                      <div
                        onClick={() => handleSelectWebEntry(entry)}
                        className={`group p-3 rounded-lg bg-sidebar/50 border transition-all ${isSelected
                          ? 'border-primary bg-primary-fill/5'
                          : isActive
                            ? 'border-primary/60 bg-primary-fill/10'
                            : 'border-gray-200 hover:border-primary/50 dark:border-white/10'
                          } cursor-pointer flex items-center gap-3 relative`}
                      >
                        {isActive && (
                          <div className="absolute left-0 top-3 bottom-3 w-1 rounded-r-full bg-primary-fill" />
                        )}
                        {isSelectionMode && (
                          <div className={`w-5 h-5 rounded border flex items-center justify-center transition-colors flex-shrink-0 ${isSelected ? 'bg-primary-fill border-primary' : 'border-gray-500'
                            }`}>
                            {isSelected && <AppIcon name="check" size={12} className="text-black font-bold" />}
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <p className={`text-body font-medium ${isSummary ? 'line-clamp-1' : 'line-clamp-2'} transition-colors ${isSelected ? 'text-primary' : 'text-text-primary'}`}>
                                {displayTitle}
                              </p>
                              {isSummary && (
                                <p className="text-text-secondary text-label line-clamp-2 mt-1">{getSummaryPreviewText(item as SummaryHistoryListItem)}</p>
                              )}
                            </div>
                            {!isSelectionMode && (
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openRename(entry.kind, item.id, displayTitle)
                                  }}
                                  className="text-gray-500 dark:text-gray-400 hover:text-primary transition-all p-1"
                                  title="重命名"
                                >
                                  <AppIcon name="edit" size={16} />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setSelection({ [item.id]: entry.kind })
                                    setShowConfirmDelete(true)
                                  }}
                                  className="text-gray-500 dark:text-gray-400 hover:text-red-400 transition-all p-1"
                                  title="删除记录"
                                >
                                  <AppIcon name="delete" size={16} />
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="flex items-center justify-between text-caption text-text-secondary mt-2">
                            <div className="flex items-center gap-2">
                              <span>{new Date(webEntryTime(entry)).toLocaleString('zh-CN')}</span>
                              <span className="px-1.5 py-0.5 rounded text-tiny bg-primary-fill/10 text-primary border border-primary/20 leading-none">
                                {webEntryTag(entry)}
                              </span>
                              {!isSummary && (
                                <span className="text-text-secondary">
                                  {(item as HistoryListItem).productMode === 'debate'
                                    ? `${(item as HistoryListItem).turnCount} 轮辩论`
                                    : `${(item as HistoryListItem).turnCount} 轮`}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2" title={getModelNames(modelIds)}>
                              <span className="whitespace-nowrap">{modelIds.length} 个平台</span>
                              <div className="flex -space-x-1.5 overflow-hidden">
                                {modelIds.slice(0, 5).map((modelId, idx) => {
                                  const model = models.find((m) => m.id === modelId)
                                  if (!model) return null
                                  return (
                                    <img
                                      key={`${modelId}-${idx}`}
                                      src={model.logo}
                                      alt={model.name}
                                      className="inline-block h-5 w-5 rounded-full ring-1 ring-white/80 bg-gray-100 object-contain p-0.5 dark:bg-white/10 dark:ring-white/15"
                                    />
                                  )
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                }}
              />
                {(hasMoreHistory || hasMoreSummaryHistory) && (
                  <button
                    onClick={() => handleLoadMore()}
                    disabled={isLoadingMore || searchQuery.trim() !== ''}
                    className="w-full mt-2 py-2 text-sm text-text-secondary hover:text-primary border border-gray-200 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed dark:border-white/10"
                  >
                    {isLoadingMore ? '加载中...' : searchQuery.trim() !== '' ? '搜索时不支持加载更多' : '加载更多历史记录'}
                  </button>
                )}
              </>
            )
          ) : (
            /* Agent 会话列表 */
            filteredAgentSessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-500 dark:text-gray-400">
                <AppIcon name="smart_toy" size={36} className="mb-2" />
                <p>{searchQuery ? '未找到匹配的会话' : '暂无 Agent 对话'}</p>
              </div>
            ) : (
              <Virtuoso
                data={filteredAgentSessions}
                itemContent={(_index, item) => {
                  const isSelected = !!selection[item.id]
                  const isActive = agentCurrentSessionId === item.id
                  return (
                    <div className="pb-2.5">
                      <div
                        onClick={() => handleSelectAgent(item)}
                        className={`group p-3 rounded-lg bg-sidebar/50 border transition-all ${isSelected
                          ? 'border-primary bg-primary-fill/5'
                          : isActive
                            ? 'border-primary/60 bg-primary-fill/10'
                            : 'border-gray-200 hover:border-primary/50 dark:border-white/10'
                          } cursor-pointer flex items-center gap-3 relative`}
                      >
                        {isActive && (
                          <div className="absolute left-0 top-3 bottom-3 w-1 rounded-r-full bg-primary-fill" />
                        )}
                        {isSelectionMode && (
                          <div className={`w-5 h-5 rounded border flex items-center justify-center transition-colors flex-shrink-0 ${isSelected ? 'bg-primary-fill border-primary' : 'border-gray-500'
                            }`}>
                            {isSelected && <AppIcon name="check" size={12} className="text-black font-bold" />}
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <h3 className={`text-body font-medium line-clamp-1 ${isSelected ? 'text-primary' : 'text-text-primary'}`}>
                                {item.title || '新对话'}
                              </h3>
                              <p className="text-caption text-text-secondary mt-1 line-clamp-1">
                                {[
                                  item.model,
                                  item.cwd,
                                  new Date(item.updatedAt || item.createdAt).toLocaleString('zh-CN')
                                ].filter(Boolean).join(' · ')}
                              </p>
                            </div>
                            {!isSelectionMode && (
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all flex-shrink-0">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openRename('agent', item.id, item.name || item.title || '')
                                  }}
                                  className="text-gray-500 dark:text-gray-400 hover:text-primary transition-all p-1"
                                  title="重命名"
                                >
                                  <AppIcon name="edit" size={16} />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setSelection({ [item.id]: 'agent' })
                                    setShowConfirmDelete(true)
                                  }}
                                  className="text-gray-500 dark:text-gray-400 hover:text-red-400 transition-all p-1"
                                  title="删除记录"
                                >
                                  <AppIcon name="delete" size={16} />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                }}
              />
            )
          )}
        </div>

        {/* 底部统计 */}
        <div className="px-4 py-3 border-t border-gray-200 text-caption text-text-secondary text-center dark:border-white/10">
          {isSelectionMode
            ? `已选择 ${Object.keys(selection).length} 条记录`
            : activeTab === 'agent'
              ? `共 ${agentSessions.length} 条会话`
              : `已加载 ${history.length + summaryHistory.length} / 共 ${historyTotalCount + summaryHistoryTotalCount} 条记录`
          }
        </div>
      </div>

      <ConfirmModal
        isOpen={showConfirmDelete}
        title="确认删除"
        message={Object.keys(selection).length === 1
          ? '确定要删除这条记录吗？此操作无法撤销。'
          : `确定要删除选中的 ${Object.keys(selection).length} 条记录吗？此操作无法撤销。`
        }
        confirmText="确认删除"
        onConfirm={confirmDelete}
        onCancel={() => {
          setShowConfirmDelete(false)
          // 如果不是在复选模式下取消的，清空选中
          if (!isSelectionMode) {
            setSelection({})
          }
        }}
      />
    </>
  )
}

export default HistoryDrawer
