import { useState, useEffect, useMemo, useRef } from 'react'
import ModelOutputCard from '../components/ModelOutputCard'
import SummaryPanel from '../components/SummaryPanel'
import { useAppStore, getDisplayedModels, SummaryHistoryItem } from '../store/appStore'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../store/freeWorkbenchStore'
import type { FreeAiPaneState } from '../../../shared/types/freeWorkbench'
import { computeFreeDisplayLabels } from '../../../shared/utils/freeUnifiedHistory'
import { AppIcon } from '../components/icons/AppIcon'

/** 模型回复键的展示卡片元数据：旧 modelId 键直接映射；free paneId 键经 paneMeta/当前布局推导 */
interface SummaryCardMeta {
  key: string
  modelId: string
  name: string
  logo: string
}

interface SummaryPageProps {
  onNavigateBack: () => void
  initialHistoryItem?: SummaryHistoryItem
  isActive?: boolean
}

/**
 * 总结页面组件
 * 显示各模型输出和 AI 总结面板
 */
function SummaryPage({ onNavigateBack, initialHistoryItem, isActive }: SummaryPageProps): JSX.Element {
  const { models, displayMode, productMode, taskAssignmentSlots, debateSlots, pendingSummarySession, setPendingSummarySession, history, currentConversationId, activeModels, isNewSession, textInserted } = useAppStore()

  // 获取当前实际显示的模型（根据 displayMode 和产品模式插槽配置）
  const displayedModels = useMemo(() => {
    return getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
  }, [models, displayMode, productMode, taskAssignmentSlots, debateSlots])

  // 目标模型列表：如果会话活跃且 activeModels 非空，则展示参与本次对话的模型；否则展示全部当前槽位模型
  const targetModels = useMemo(() => {
    const isSessionActive = !isNewSession || textInserted
    return isSessionActive && activeModels.length > 0
      ? activeModels
      : displayedModels
  }, [isNewSession, textInserted, activeModels, displayedModels])

  // 默认选中所有目标模型
  const [selectedModels, setSelectedModels] = useState<string[]>(
    targetModels.map(m => m.id)
  )
  const [modelResponses, setModelResponses] = useState<Record<string, string>>({})
  // free_workbench 的 paneId 键展示元数据（同模型多开消歧）；旧 modelId 键场景为空
  const [paneMeta, setPaneMeta] = useState<Record<string, { modelId: string; displayLabel: string }>>({})

  // 仅渲染真正有回复内容的模型卡片。
  // getDisplayedModels 的槽位兜底（models[index % models.length]）与历史会话恢复时的
  // 「未参与模型回填进槽位」（MainPage.tsx 历史恢复 newOrder）会把用户当前页面根本没打开的模型
  // （如 gemini/claude 等禁用模型）也列入 displayedModels。若直接渲染全部，这些模型
  // 在 modelResponses 中无内容，会显示成「暂无回复内容」的空回复框 —— 即 phantom 空框。
  // 这里复用 selectedModels 已采用的过滤口径（见下方 modelsWithData），保持渲染与选中口径一致。
  // 注意：必须声明在 modelResponses 的 useState 之后，否则 useMemo 在渲染期访问会触发 TDZ。
  // 回落分支不返回 displayedModels：当 modelResponses 全空（抓取全失败 / 异常 / 未发消息即点总结）
  // 时，displayedModels 仍含被 newOrder 回填的未参与模型，回落会把这些模型渲染成 phantom 空框。
  // 无数据时返回空数组，由外层空态承载，比一排假空框更诚实。
  const [snapshotModelIds, setSnapshotModelIds] = useState<string[]>([])
  // 从辩论模式进入总结页时预选的总结模板 id（仅首次挂载消费一次）
  const [presetSummaryMode, setPresetSummaryMode] = useState<string | undefined>(undefined)
  const [isLoadingResponses, setIsLoadingResponses] = useState(true)
  const [restoreHistoryData, setRestoreHistoryData] = useState<{
    historyId?: string
    messages: Array<{
      id: string
      role: 'user' | 'assistant'
      content: string
      reasoningContent?: string
      timestamp: number
      modeName?: string
      versions?: Array<{
        content: string
        reasoningContent?: string
        timestamp: number
        modelId: string
        modelName: string
      }>
      currentVersionIndex?: number
    }>
    selectedModels: string[]
    modelResponses: Record<string, string>
    summarySource?: 'api' | 'webview'
    webviewPlatformId?: string
    webviewUrl?: string
  } | null>(null)

  // 当前自由工作台活跃 ai 面板的元数据（free 模式的卡片采集与渲染来源，文档 3.2(4).2）
  const freeAiCardMetas = useMemo((): SummaryCardMeta[] => {
    if (productMode !== 'free_workbench') return []
    const fw = useFreeWorkbenchStore.getState()
    const aiPanes = selectOrderedPanes({ layout: fw.layout, panes: fw.panes }).filter(
      (p): p is FreeAiPaneState => p.type === 'ai'
    )
    const labels = computeFreeDisplayLabels(
      aiPanes.map((p) => ({
        paneId: p.id,
        baseLabel: models.find((m) => m.id === p.modelId)?.name || p.modelId
      }))
    )
    return aiPanes.map((pane) => {
      const model = models.find((m) => m.id === pane.modelId)
      return {
        key: pane.id,
        modelId: pane.modelId,
        name: paneMeta[pane.id]?.displayLabel || labels.get(pane.id) || model?.name || pane.modelId,
        logo: model?.logo || ''
      }
    })
  }, [productMode, models, paneMeta])

  /** 解析任意回复键的展示元数据：free paneId 键优先 paneMeta，退回当前布局/原始 id 兜底 */
  const resolveCardMeta = useMemo(() => {
    return (key: string): SummaryCardMeta => {
      const meta = paneMeta[key]
      if (meta) {
        const model = models.find((m) => m.id === meta.modelId)
        return { key, modelId: meta.modelId, name: meta.displayLabel, logo: model?.logo || '' }
      }
      const model = models.find((m) => m.id === key)
      if (model) return { key, modelId: model.id, name: model.name, logo: model.logo }
      // 兜底：历史数据中的模型/面板在当前配置中已不存在
      return { key, modelId: key, name: key, logo: '' }
    }
  }, [paneMeta, models])

  const renderableCards = useMemo((): SummaryCardMeta[] => {
    if (restoreHistoryData) {
      // 恢复历史记录时，不受当前主页面窗口显示的 displayedModels 限制，而是使用历史记录中实际有回复的模型
      const historicalModelIds = Object.keys(restoreHistoryData.modelResponses || {})
      return historicalModelIds
        .filter((key) => (modelResponses[key] || '').trim().length > 0)
        .map((key) => resolveCardMeta(key))
    }
    // free_workbench：卡片按当前活跃 ai 面板列表渲染（paneId 键）
    if (productMode === 'free_workbench') return freeAiCardMetas
    return targetModels.map((model) => ({
      key: model.id,
      modelId: model.id,
      name: model.name,
      logo: model.logo
    }))
  }, [targetModels, modelResponses, restoreHistoryData, productMode, freeAiCardMetas, resolveCardMeta])

  // 拖拽调整宽度状态
  const [rightPanelWidth, setRightPanelWidth] = useState(40) // 默认 40%
  const containerRef = useRef<HTMLDivElement>(null)

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    
    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (containerRef.current) {
        const containerWidth = containerRef.current.offsetWidth
        const newWidth = ((containerWidth - moveEvent.clientX) / containerWidth) * 100
        // 限制宽度在 40% 到 60% 之间（最小和默认宽度为 40%，最大为 60%）
        setRightPanelWidth(Math.min(Math.max(newWidth, 40), 60))
      }
    }
    
    const handleMouseUp = () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = 'default'
    }
    
    document.body.style.cursor = 'col-resize'
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }


  // 切换模型选择状态
  const toggleModelSelection = (modelId: string): void => {
    setSelectedModels(prev => 
      prev.includes(modelId)
        ? prev.filter(id => id !== modelId)
        : [...prev, modelId]
    )
  }

  // 抽取恢复历史记录的逻辑
  const handleRestoreHistory = (item: SummaryHistoryItem): void => {
    console.log('[SummaryPage] 恢复历史记录:', item)

    setIsLoadingResponses(true)
    // 恢复历史记录时，清空当前激活的本地历史快照 ID 列表，避免旧快照横幅依然显示
    setSnapshotModelIds([])

    // 恢复选中的模型
    if (item.selectedModels && item.selectedModels.length > 0) {
      setSelectedModels(item.selectedModels)
      console.log('[SummaryPage] 恢复选中模型:', item.selectedModels)
    }

    // 恢复模型回复数据
    if (item.modelResponses && Object.keys(item.modelResponses).length > 0) {
      setModelResponses(item.modelResponses)
      console.log('[SummaryPage] 恢复模型回复数据:', Object.keys(item.modelResponses))
    } else {
      console.warn('[SummaryPage] 历史记录中没有模型回复数据')
      setModelResponses({})
    }

    // 恢复对话消息
    setRestoreHistoryData({
      historyId: item.id,
      messages: item.messages,
      selectedModels: item.selectedModels,
      modelResponses: item.modelResponses || {},
      summarySource: item.summarySource,
      webviewPlatformId: item.webviewPlatformId,
      webviewUrl: item.webviewUrl
    })

    setTimeout(() => {
      setIsLoadingResponses(false)
    }, 200)
  }

  // 初始化：响应 pendingSummarySession 或 initialHistoryItem 变化以更新模型回复
  const initDoneRef = useRef(false)
  const lastHistoryItemRef = useRef<SummaryHistoryItem | undefined>(undefined)

  useEffect(() => {
    if (initialHistoryItem && initialHistoryItem !== lastHistoryItemRef.current) {
      lastHistoryItemRef.current = initialHistoryItem
      initDoneRef.current = true
      setPaneMeta(initialHistoryItem.paneMeta ?? {})
      handleRestoreHistory(initialHistoryItem)
      return
    }

    const session = pendingSummarySession
    if (session) {
      initDoneRef.current = true
      lastHistoryItemRef.current = undefined
      setIsLoadingResponses(true)
      const data = session.modelResponses || {}
      if (session.presetSummaryMode) setPresetSummaryMode(session.presetSummaryMode)
      setPendingSummarySession(null)
      console.log('[SummaryPage] 从 pendingSummarySession 加载:', Object.keys(data))
      setModelResponses(data)
      setPaneMeta(session.paneMeta ?? {})
      setSnapshotModelIds(session.snapshotModelIds ?? [])

      // free 会话的键为 paneId：默认选中口径与卡片键一致；旧会话保持 targetModels 口径
      const keyPool = session.paneMeta
        ? Object.keys(session.paneMeta)
        : targetModels.map((m) => m.id)
      const keysWithData = keyPool.filter((key) => (data[key] || '').trim().length > 0)
      setSelectedModels(keysWithData.length > 0 ? keysWithData : keyPool)
      // 新进入总结页（非历史恢复）必须清空 restoreHistoryData，否则 renderableModels 会一直走历史分支，
      // 新会话也不应继续使用旧记录的平台 URL。
      setRestoreHistoryData(null)
      setIsLoadingResponses(false)
      return
    }

    if (!initDoneRef.current) {
      initDoneRef.current = true
      setIsLoadingResponses(true)
      let data: Record<string, string> = {}
      let meta: Record<string, { modelId: string; displayLabel: string }> = {}
      let keyPool: string[] = targetModels.map((m) => m.id)
      if (productMode === 'free_workbench') {
        // free 历史兜底：按 paneId 读取 responsesByPane（responses 镜像仅作旧数据兜底）
        const appStore = useAppStore.getState()
        const fwItem = appStore.freeSessionId
          ? history.find((h) => h.id === appStore.freeSessionId)
          : undefined
        const fwTurn = fwItem?.turns?.[fwItem.turns.length - 1]
        if (fwTurn?.responsesByPane && Object.keys(fwTurn.responsesByPane).length > 0) {
          data = fwTurn.responsesByPane
        } else if (fwTurn?.responses && Object.keys(fwTurn.responses).length > 0) {
          data = fwTurn.responses
        }
        keyPool = freeAiCardMetas.map((card) => card.key)
        meta = Object.fromEntries(freeAiCardMetas.map((card) => [card.key, { modelId: card.modelId, displayLabel: card.name }]))
      } else {
        const latestItem = history.find(h => h.id === currentConversationId)
        const latestTurn = latestItem?.turns?.[latestItem.turns.length - 1]
        if (latestTurn?.responses && Object.keys(latestTurn.responses).length > 0) {
          data = latestTurn.responses
          console.log('[SummaryPage] 从 history fallback 加载:', Object.keys(data))
        }
      }
      setModelResponses(data)
      setPaneMeta(meta)
      const keysWithData = keyPool.filter((key) => (data[key] || '').trim().length > 0)
      setSelectedModels(keysWithData.length > 0 ? keysWithData : keyPool)
      setIsLoadingResponses(false)
    }
  }, [initialHistoryItem, pendingSummarySession, targetModels, setPendingSummarySession, productMode, freeAiCardMetas])

  return (
    <div className="flex h-full overflow-hidden" ref={containerRef}>
      {/* 左侧：返回按钮 + 模型回复内容 */}
      <div className="p-6 flex flex-col h-full overflow-hidden flex-1">
        <button
          onClick={onNavigateBack}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-colors mb-4 shrink-0 self-start"
        >
          <AppIcon name="arrow_back" />
          <span>返回对话窗口</span>
        </button>

        {snapshotModelIds.length > 0 && (
          <div className="flex items-center gap-2 px-4 py-2 bg-amber-50 border-b border-amber-200 text-amber-800 text-sm mb-4 shrink-0 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
            <AppIcon name="history" size={18} />
            <span>
              本次总结包含 {snapshotModelIds.length} 个模型的本地历史快照（实时页面不可用）
            </span>
          </div>
        )}

        {isLoadingResponses ? (
          <div className="flex flex-col items-center justify-center h-full text-text-secondary">
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mb-3"></div>
            <p>正在加载模型回复...</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto space-y-4 pr-2 min-h-0">
            {/* 只显示真正有回复内容的模型卡片，避免 phantom 空回复框 */}
            {renderableCards.map((card) => (
              <ModelOutputCard
                key={card.key}
                id={card.modelId}
                name={card.name}
                logo={card.logo}
                content={modelResponses[card.key] || '暂无回复内容'}
                selected={selectedModels.includes(card.key)}
                onToggle={() => toggleModelSelection(card.key)}
                badge={snapshotModelIds.includes(card.key) ? '快照' : undefined}
                onContentChange={(newContent) => {
                  setModelResponses(prev => ({
                    ...prev,
                    [card.key]: newContent
                  }))
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* 拖拽调整宽度的把手 */}
      <div
        className="w-1 cursor-col-resize hover:bg-primary-fill/50 active:bg-primary-fill bg-gray-200 transition-colors z-10 shrink-0 dark:bg-white/10"
        onMouseDown={handleMouseDown}
        title="拖拽调整宽度"
      />

      {/* 右侧：总结的对话框 + 底部输入框 */}
      <div 
        className="p-6 flex flex-col h-full overflow-hidden"
        style={{ width: `${rightPanelWidth}%` }}
      >
        <SummaryPanel
          selectedModels={selectedModels}
          modelResponses={modelResponses}
          paneMeta={paneMeta}
          restoreHistoryData={restoreHistoryData}
          isActive={isActive}
          presetSummaryMode={presetSummaryMode}
        />
      </div>
    </div>
  )
}

export default SummaryPage


