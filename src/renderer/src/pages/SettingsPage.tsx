import { useState, useCallback, useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  useAppStore,
  DEFAULT_PRODUCT_MODE_CONFIG,
  DEEP_RESEARCH_SUPPORTED_MODEL_IDS,
  IMAGE_GENERATION_SUPPORTED_MODEL_IDS,
  type ModelConfig,
  type ProductMode,
  type ProductModeConfig,
  type SettingsPageId
} from '../store/appStore'
import { hasUpdateCandidate, isUpdateActivePhase, useUpdateState } from '../hooks/useUpdateState'
import { formatFileSize } from '../utils/formatBytes'
import logo from '../assets/logo.png'
import ShortcutRecorder from '../components/ShortcutRecorder'
import AboutSection from '../components/AboutSection'
import CliIntegrationSection from '../components/CliIntegrationSection'
import FeedbackSection from '../components/FeedbackSection'
import SessionAuthSection from '../components/SessionAuthSection'
import SummaryPromptSettings from '../components/SummaryPromptSettings'
import { FEEDBACK_SURVEY_URL, openFeedbackInBrowser } from '../config/feedback'
import {
  useAgentProviderSettingsState,
  AgentProviderToolbar,
  AgentProviderContent
} from '../components/workbench/agent/AgentProviderSettings'
import { AgentSessionNamingSettings } from '../components/workbench/agent/AgentSessionNamingSettings'
import { AgentModelApprovalSettings } from '../components/workbench/agent/AgentModelApprovalSettings'
import { AgentSkillsSettings } from '../components/workbench/agent/AgentSkillsSettings'
import { AgentMcpSettings } from '../components/workbench/agent/AgentMcpSettings'
import { AgentGlobalRulesSettings } from '../components/workbench/agent/AgentGlobalRulesSettings'
import { AgentGlobalMemorySettings } from '../components/workbench/agent/AgentGlobalMemorySettings'
import { AgentCommandAllowlistSettings } from '../components/workbench/agent/AgentCommandAllowlistSettings'
import { AgentDiffReviewSettings } from '../components/workbench/agent/AgentDiffReviewSettings'
import { AgentNotifySettings } from '../components/workbench/agent/AgentNotifySettings'
import AppearanceSettingsSection from '../components/AppearanceSettingsSection'
import { BrowserHistorySettings } from '../components/pane-surfaces/web/history/BrowserHistorySettings'
import { AppIcon, type AppIconName } from '../components/icons/AppIcon'
import type { BackupAssetGroup, BackupPreview, BackupRestoreResult } from '../../../shared/types/backup'

interface NavPageItem {
  id: SettingsPageId
  label: string
  icon: AppIconName
}

const NAV_PAGES: NavPageItem[] = [
  { id: 'general', label: '通用', icon: 'web_asset' },
  { id: 'agent', label: 'Agent', icon: 'smart_toy' },
  { id: 'security', label: '权限与安全', icon: 'verified_user' },
  { id: 'shortcuts', label: '快捷操作', icon: 'keyboard' },
  { id: 'data', label: '数据与账号', icon: 'dns' },
  { id: 'about', label: '关于与反馈', icon: 'info' }
]

// multi_ai 已下线：仅为存量历史数据保留在 ProductMode 类型里，normalize 会把它
// 从 order/hidden 中过滤，渲染列表永远不会出现该值
const MODE_META: Partial<Record<ProductMode, { label: string; description: string; icon: AppIconName }>> = {
  task_assignment: { label: '任务分配', description: '单 AI 多窗拆解', icon: 'account_tree' },
  debate: { label: '辩论', description: '双 AI 对抗辩论', icon: 'gavel' },
  workbench: { label: '文档工作台', description: '本地文档与 AI 深度协同', icon: 'work' },
  free_workbench: { label: '自由组合', description: 'AI/Agent/文件/网页自由拼排', icon: 'apps' }
}

const SHORTCUT_LABELS: Record<string, string> = {
  summon: '唤醒快捷助手',
  summarize: '划词召唤 - 总结',
  polish: '划词召唤 - 润色',
  translate: '划词召唤 - 翻译',
  raw: '划词召唤 - 纯文本入框',
  search: '划词召唤 - 搜索'
}

const SHORTCUT_ITEMS = [
  { key: 'summon', label: '唤醒快捷助手', placeholder: 'CommandOrControl+Shift+Space' },
  { key: 'summarize', label: '划词召唤 - 总结', placeholder: 'CommandOrControl+Shift+S' },
  { key: 'polish', label: '划词召唤 - 润色', placeholder: 'CommandOrControl+Shift+E' },
  { key: 'translate', label: '划词召唤 - 翻译', placeholder: 'CommandOrControl+Shift+T' },
  { key: 'raw', label: '划词召唤 - 纯文本入框', placeholder: 'CommandOrControl+Shift+Q' },
  { key: 'search', label: '划词召唤 - 搜索', placeholder: 'CommandOrControl+Shift+F' }
] as const

const BACKUP_GROUP_ROWS: Array<{ key: BackupAssetGroup; label: string }> = [
  { key: 'history', label: '对话与总结历史' },
  { key: 'notes', label: '笔记与批注' },
  { key: 'vault', label: '知识库文件与导图' },
  { key: 'prompts', label: '总结提示词' },
  { key: 'agentSessions', label: 'Agent 会话' },
  { key: 'agentTasks', label: 'Agent 任务' },
  { key: 'agentFiles', label: 'Agent 任务产出' },
  { key: 'agentSettings', label: 'Agent 设置与技能' }
]

interface SectionHeaderProps {
  icon: AppIconName
  title: string
  description?: string
  action?: ReactNode
}

function SectionHeader({ icon, title, description, action }: SectionHeaderProps): JSX.Element {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-fill/10 text-primary">
          <AppIcon name={icon} size={16} />
        </div>
        <div className="min-w-0">
          <h2 className="text-title font-semibold text-text-primary">{title}</h2>
          {description && <p className="mt-0.5 text-caption text-text-secondary">{description}</p>}
        </div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  )
}

interface SectionActionProps {
  onClick: () => void
}

function SectionAddButton({ onClick }: SectionActionProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-sidebar px-2.5 py-1 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:bg-white/5"
    >
      <AppIcon name="add" size={13} />
      <span>添加</span>
    </button>
  )
}

function SectionResetButton({ onClick }: SectionActionProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-label font-medium text-text-secondary transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/10"
    >
      <AppIcon name="restart_alt" size={14} />
      <span>恢复默认</span>
    </button>
  )
}

interface SectionMetaProps {
  children: ReactNode
}

function SectionMeta({ children }: SectionMetaProps): JSX.Element {
  return <span className="inline-flex items-center gap-1 text-caption text-text-secondary">{children}</span>
}

interface SectionCountProps {
  count: number
  total: number
}

function SectionCount({ count, total }: SectionCountProps): JSX.Element {
  return (
    <span className="inline-flex items-center rounded-full border border-white/70 bg-white/55 px-2 py-0.5 text-tiny text-text-secondary dark:border-white/10 dark:bg-white/5">
      {count} / {total} 可见
    </span>
  )
}

interface ProductModeOrderCardProps {
  onReset: (handleReset: () => void) => ReactNode
}

interface InlineFeedbackProps {
  tone: 'error' | 'success' | 'info'
  message: string
  onDismiss?: () => void
}

function InlineFeedback({ tone, message, onDismiss }: InlineFeedbackProps): JSX.Element {
  const toneClass =
    tone === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
      : tone === 'success'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
        : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300'
  return (
    <div className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-label ${toneClass}`}>
      <span className="break-words">{message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
          aria-label="关闭提示"
        >
          <AppIcon name="close" size={14} />
        </button>
      )}
    </div>
  )
}

/** 内联：主页模式顺序与显隐管理 */
function ProductModeOrderCard({ onReset }: ProductModeOrderCardProps): JSX.Element {
  const productModeConfig = useAppStore((state) => state.productModeConfig)
  const setProductModeConfig = useAppStore((state) => state.setProductModeConfig)

  const [orderedList, setOrderedList] = useState<ProductMode[]>(productModeConfig.order)
  const [hiddenList, setHiddenList] = useState<ProductMode[]>(productModeConfig.hidden)
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)

  useEffect(() => {
    setOrderedList(productModeConfig.order)
    setHiddenList(productModeConfig.hidden)
  }, [productModeConfig])

  const commit = (order: ProductMode[], hidden: ProductMode[]): void => {
    const next: ProductModeConfig = { order, hidden }
    setOrderedList(order)
    setHiddenList(hidden)
    setProductModeConfig(next)
  }

  const handleDrop = (targetIndex: number): void => {
    if (draggedIndex === null || draggedIndex === targetIndex) {
      setDraggedIndex(null)
      setDragOverIndex(null)
      return
    }
    const nextList = [...orderedList]
    const [moved] = nextList.splice(draggedIndex, 1)
    nextList.splice(targetIndex, 0, moved)
    setDraggedIndex(null)
    setDragOverIndex(null)
    commit(nextList, hiddenList)
  }

  const handleToggleVisible = (mode: ProductMode): void => {
    if (hiddenList.includes(mode)) {
      commit(orderedList, hiddenList.filter((m) => m !== mode))
    } else {
      if (orderedList.length - hiddenList.length <= 2) return
      commit(orderedList, [...hiddenList, mode])
    }
  }

  const handleResetDefault = (): void => {
    commit([...DEFAULT_PRODUCT_MODE_CONFIG.order], [...DEFAULT_PRODUCT_MODE_CONFIG.hidden])
  }

  const visibleCount = orderedList.length - hiddenList.length

  return (
    <>
      {onReset(handleResetDefault)}
      <div className="rounded-xl glass-panel p-4">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 select-none">
        {orderedList.map((mode, index) => {
          const meta = MODE_META[mode]
          if (!meta) return null
          const isDragging = draggedIndex === index
          const isDragOver = dragOverIndex === index && draggedIndex !== index
          const isHidden = hiddenList.includes(mode)
          const hideDisabled = !isHidden && visibleCount <= 2

          return (
            <div
              key={mode}
              draggable
              onDragStart={(e) => {
                setDraggedIndex(index)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', String(index))
              }}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (dragOverIndex !== index) setDragOverIndex(index)
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return
                if (dragOverIndex === index) setDragOverIndex(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                handleDrop(index)
              }}
              onDragEnd={() => {
                setDraggedIndex(null)
                setDragOverIndex(null)
              }}
              className={`flex cursor-grab flex-col gap-1.5 rounded-lg border px-3 py-2.5 transition-all active:cursor-grabbing ${
                isDragging
                  ? 'scale-[0.98] border-dashed border-gray-400 bg-gray-100 opacity-40 dark:border-white/20 dark:bg-white/10'
                  : isDragOver
                    ? 'border-primary bg-primary-fill/10 ring-2 ring-primary/25 shadow-sm'
                    : `border-white/70 bg-white/55 hover:bg-white/80 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10 ${
                        isHidden ? 'opacity-55' : ''
                      }`
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <AppIcon name="drag_indicator" size={14} className="shrink-0 text-gray-400" />
                  <AppIcon
                    name={meta.icon}
                    size={16}
                    className={`shrink-0 ${isHidden ? 'text-gray-400' : 'text-primary'}`}
                  />
                  <span
                    className={`truncate text-body font-medium ${
                      isHidden ? 'text-text-secondary' : 'text-text-primary'
                    }`}
                  >
                    {meta.label}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={hideDisabled}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleToggleVisible(mode)
                  }}
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${
                    isHidden
                      ? 'text-gray-400 hover:bg-black/5 hover:text-primary'
                      : 'text-primary hover:bg-black/5'
                  } disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-white/10`}
                  title={isHidden ? '显示' : hideDisabled ? '至少保留两个模式' : '隐藏'}
                >
                  <AppIcon name={isHidden ? 'visibility_off' : 'visibility'} size={15} />
                </button>
              </div>

              <div className="truncate pl-5 text-caption text-text-secondary">
                {meta.description}
              </div>
            </div>
          )
        })}
      </div>
      </div>
    </>
  )
}

interface ModelOrderCardProps {
  onHeaderAction: (action: { reset: () => void; visibleCount: number; totalCount: number }) => ReactNode
}

function ModelOrderCard({ onHeaderAction }: ModelOrderCardProps): JSX.Element {
  const models = useAppStore((state) => state.models)
  const reorderModels = useAppStore((state) => state.reorderModels)
  const toggleModelVisibility = useAppStore((state) => state.toggleModelVisibility)
  const resetModelsConfig = useAppStore((state) => state.resetModelsConfig)

  const [orderedList, setOrderedList] = useState<ModelConfig[]>(models)
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)

  useEffect(() => {
    setOrderedList(models)
  }, [models])

  const handleDrop = (targetIndex: number): void => {
    if (draggedIndex === null || draggedIndex === targetIndex) {
      setDraggedIndex(null)
      setDragOverIndex(null)
      return
    }
    const nextList = [...orderedList]
    const [moved] = nextList.splice(draggedIndex, 1)
    nextList.splice(targetIndex, 0, moved)
    setOrderedList(nextList)
    setDraggedIndex(null)
    setDragOverIndex(null)
    reorderModels(nextList.map((m) => m.id))
  }

  const visibleCount = orderedList.filter((m) => !m.hidden).length

  return (
    <>
      {onHeaderAction({ reset: resetModelsConfig, visibleCount, totalCount: orderedList.length })}
      <div className="overflow-hidden rounded-lg border border-white/70 bg-white/55 divide-y divide-black/[0.05] dark:border-white/10 dark:bg-white/5 dark:divide-white/10 select-none">
        {orderedList.map((model, index) => {
          const isDragging = draggedIndex === index
          const isDragOver = dragOverIndex === index && draggedIndex !== index
          const isHidden = Boolean(model.hidden)
          const hideDisabled = !isHidden && visibleCount <= 1
          const hasDeepResearch = DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(model.id)
          const hasImageGen = IMAGE_GENERATION_SUPPORTED_MODEL_IDS.has(model.id)

          return (
            <div
              key={model.id}
              draggable
              onDragStart={(e) => {
                setDraggedIndex(index)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', String(index))
              }}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (dragOverIndex !== index) setDragOverIndex(index)
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return
                if (dragOverIndex === index) setDragOverIndex(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                handleDrop(index)
              }}
              onDragEnd={() => {
                setDraggedIndex(null)
                setDragOverIndex(null)
              }}
              className={`flex cursor-grab items-center justify-between px-3.5 py-1.5 transition-colors active:cursor-grabbing ${
                isDragging
                  ? 'bg-gray-100/80 opacity-40 dark:bg-white/10'
                  : isDragOver
                    ? 'bg-primary-fill/10 ring-1 ring-inset ring-primary/50'
                    : `hover:bg-white/80 dark:hover:bg-white/10 ${isHidden ? 'opacity-55' : ''}`
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <AppIcon name="drag_indicator" size={15} className="shrink-0 text-gray-400" />
                <img
                  src={model.logo}
                  alt={model.name}
                  className="h-5 w-5 shrink-0 rounded object-contain"
                />
                <span
                  className={`truncate text-body font-medium ${
                    isHidden ? 'text-text-secondary' : 'text-text-primary'
                  }`}
                >
                  {model.name}
                </span>
              </div>

              <div className="ml-2 flex shrink-0 items-center gap-1.5">
                {hasDeepResearch && (
                  <AppIcon
                    name="biotech"
                    size={15}
                    className="text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-200"
                    title="深度研究"
                  />
                )}
                {hasImageGen && (
                  <AppIcon
                    name="image"
                    size={15}
                    className="text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-200"
                    title="AI 生图"
                  />
                )}
                <button
                  type="button"
                  disabled={hideDisabled}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleModelVisibility(model.id)
                  }}
                  className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                    isHidden
                      ? 'text-gray-400 hover:bg-black/5 hover:text-primary'
                      : 'text-primary hover:bg-black/5'
                  } disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-white/10`}
                  title={
                    isHidden
                      ? '在模型选择器中显示'
                      : hideDisabled
                        ? '至少保留一个可见模型'
                        : '在模型选择器中隐藏'
                  }
                >
                  <AppIcon name={isHidden ? 'visibility_off' : 'visibility'} size={15} />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

type AgentSettingsSection = 'models' | 'capabilities' | 'sessions' | 'context'

const AGENT_SECTIONS: Array<{ id: AgentSettingsSection; label: string }> = [
  { id: 'models', label: '模型与供应商' },
  { id: 'capabilities', label: 'Skill 和 MCP' },
  { id: 'sessions', label: '会话' },
  { id: 'context', label: '规则与记忆' }
]

/** 深链锚点 -> Agent 二级分页：跳转前先切到对应分组，锚点元素才是可见的。 */
const AGENT_ANCHOR_SECTIONS: Record<string, AgentSettingsSection> = {
  'settings-section-agent-models': 'models',
  'settings-section-agent-capabilities': 'capabilities',
  'settings-section-agent-sessions': 'sessions',
  'settings-section-agent-notify': 'sessions',
  'settings-section-agent-context': 'context'
}

interface AgentSettingsPageSectionProps {
  active: boolean
  section: AgentSettingsSection
  onSectionChange: (section: AgentSettingsSection) => void
  scrollRef: RefObject<HTMLDivElement>
}

/** Agent 分页：二级导航切换模型、扩展能力、会话与上下文，各分组常驻 DOM 以保留编辑草稿。 */
function AgentSettingsPageSection({
  active,
  section,
  onSectionChange,
  scrollRef
}: AgentSettingsPageSectionProps): JSX.Element {
  const agentState = useAgentProviderSettingsState({ inlineAuth: true })
  return (
    <div
      className={`min-h-0 flex-1 flex-col ${active ? 'flex' : 'hidden'}`}
      aria-hidden={!active}
    >
      <div className="shrink-0 px-6 pb-2 pt-3">
        <nav
          aria-label="Agent 设置分类"
          className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-black/[0.04] p-0.5 dark:bg-white/[0.06]"
        >
          {AGENT_SECTIONS.map((item) => {
            const isActive = section === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSectionChange(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`h-8 shrink-0 whitespace-nowrap rounded-md px-3.5 text-label font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  isActive
                    ? 'bg-white text-text-primary shadow-sm dark:bg-white/15'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {item.label}
              </button>
            )
          })}
        </nav>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-2">
        <div className="max-w-6xl pb-10">
          <div
            id="settings-section-agent-models"
            className={`space-y-5 ${section === 'models' ? '' : 'hidden'}`}
            aria-hidden={section !== 'models'}
          >
            <section>
              <SectionHeader icon="hub" title="模型目录与凭据" />
              <div className="space-y-3">
                <AgentProviderToolbar state={agentState} />
                <div className="rounded-xl glass-panel p-4">
                  <AgentProviderContent state={agentState} />
                </div>
              </div>
            </section>
          </div>

          <div
            id="settings-section-agent-capabilities"
            className={`space-y-6 ${section === 'capabilities' ? '' : 'hidden'}`}
            aria-hidden={section !== 'capabilities'}
          >
            <section>
              <SectionHeader icon="bolt" title="Skills" />
              <AgentSkillsSettings />
            </section>
            <section>
              <AgentMcpSettings
                renderHeader={({ canAdd, openAddForm }) => (
                  <SectionHeader
                    icon="mcp"
                    title="MCP 服务器"
                    action={canAdd ? <SectionAddButton onClick={openAddForm} /> : undefined}
                  />
                )}
              />
            </section>
          </div>

          <div
            id="settings-section-agent-sessions"
            className={`space-y-6 ${section === 'sessions' ? '' : 'hidden'}`}
            aria-hidden={section !== 'sessions'}
          >
            <section>
              <SectionHeader icon="sell" title="会话自动命名" />
              <div className="rounded-xl glass-panel p-4">
                <AgentSessionNamingSettings />
              </div>
            </section>
            <section id="settings-section-agent-notify">
              <SectionHeader icon="notifications" title="Agent 任务通知" />
              <div className="rounded-xl glass-panel p-4">
                <AgentNotifySettings />
              </div>
            </section>
          </div>

          <div
            id="settings-section-agent-context"
            className={`space-y-6 ${section === 'context' ? '' : 'hidden'}`}
            aria-hidden={section !== 'context'}
          >
            <section>
              <SectionHeader icon="edit_note" title="全局规则" />
              <div className="rounded-xl glass-panel p-4">
                <AgentGlobalRulesSettings />
              </div>
            </section>
            <section>
              <SectionHeader icon="psychology" title="全局记忆" />
              <div className="rounded-xl glass-panel p-4">
                <AgentGlobalMemorySettings />
              </div>
            </section>
          </div>

        </div>
      </div>
    </div>
  )
}

/** 权限与安全分页：执行权限、文件变更与自动审批。 */
function SecuritySettingsPageSection({
  active,
  scrollRef
}: {
  active: boolean
  scrollRef: RefObject<HTMLDivElement>
}): JSX.Element {
  return (
    <div
      ref={scrollRef}
      className={`min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3 ${active ? 'block' : 'hidden'}`}
      aria-hidden={!active}
    >
      <div className="max-w-6xl space-y-6 pb-10">
        <section id="settings-section-command-allowlist">
          <SectionHeader icon="checklist" title="命令放行名单" />
          <div className="rounded-xl glass-panel p-4">
            <AgentCommandAllowlistSettings />
          </div>
        </section>
        <section id="settings-section-diff-review">
          <SectionHeader icon="file_check" title="变更审阅" />
          <div className="rounded-xl glass-panel p-4">
            <AgentDiffReviewSettings />
          </div>
        </section>
        <section id="settings-section-auto-approval">
          <SectionHeader icon="verified_user" title="自动审批" />
          <div className="rounded-xl glass-panel p-4">
            <AgentModelApprovalSettings />
          </div>
        </section>
      </div>
    </div>
  )
}

/**
 * 二级设置页面
 * 所有配置项均在当前页内完成，无二级弹窗；左侧导航切换右侧分页，各分区块常驻 DOM，切换不丢失编辑状态
 */
export default function SettingsPage(): JSX.Element {
  const updateState = useUpdateState()
  const hasUpdate = hasUpdateCandidate(updateState) && !isUpdateActivePhase(updateState.phase)

  // 深链支持：openSettings(targetPage) 写入的一次性目标分页在挂载时消费。
  const pendingSettingsPage = useAppStore((s) => s.pendingSettingsPage)
  const pendingSettingsAnchor = useAppStore((s) => s.pendingSettingsAnchor)
  const clearPendingSettingsPage = useAppStore((s) => s.clearPendingSettingsPage)
  const [activePage, setActivePage] = useState<SettingsPageId>(pendingSettingsPage ?? 'general')
  const [agentSection, setAgentSection] = useState<AgentSettingsSection>('models')
  const agentScrollRef = useRef<HTMLDivElement>(null)
  const securityScrollRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pendingSettingsPage) return
    clearPendingSettingsPage()
    setActivePage(pendingSettingsPage)
    const agentTarget = pendingSettingsAnchor ? AGENT_ANCHOR_SECTIONS[pendingSettingsAnchor] : undefined
    if (agentTarget) setAgentSection(agentTarget)
    if (pendingSettingsAnchor) {
      // 深链目标分区（如模型审批）：等待渲染完成后滚动到位；无锚点的普通
      // 分页深链不滚动，避免劫持到其他分区的视线。
      const timer = window.setTimeout(() => {
        document
          .getElementById(pendingSettingsAnchor)
          ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }, 60)
      return () => window.clearTimeout(timer)
    }
  }, [pendingSettingsPage, pendingSettingsAnchor, clearPendingSettingsPage])

  const handleNavClick = useCallback((id: SettingsPageId) => {
    setActivePage(id)
    scrollContainerRef.current?.scrollTo({ top: 0 })
    agentScrollRef.current?.scrollTo({ top: 0 })
    securityScrollRef.current?.scrollTo({ top: 0 })
  }, [])

  const handleAgentSectionChange = useCallback((section: AgentSettingsSection) => {
    setAgentSection(section)
    agentScrollRef.current?.scrollTo({ top: 0 })
  }, [])

  // 划词悬浮工具条状态与内联反馈
  const [selectionToolbarEnabled, setSelectionToolbarEnabled] = useState<boolean>(false)
  const [selectionPermission, setSelectionPermission] = useState<string>('unknown')
  const [selectionError, setSelectionError] = useState<string | null>(null)
  const [inputMonitoringSuspected, setInputMonitoringSuspected] = useState<boolean>(false)

  useEffect(() => {
    if (window.api?.selectionToolbarGet) {
      window.api.selectionToolbarGet().then((res) => {
        if (res.success && res.data !== undefined) {
          setSelectionToolbarEnabled(res.data)
        }
      })
      if (window.api.platform === 'darwin' && window.api.selectionPermissionGet) {
        window.api.selectionPermissionGet().then((res) => {
          if (res.success && res.data) setSelectionPermission(res.data)
        })
        window.api.selectionInputMonitoringStatus?.().then((res) => {
          if (res.success && res.data) setInputMonitoringSuspected(true)
        })
      }
    }
    const off = window.api?.onInputMonitoringSuspected?.(() => setInputMonitoringSuspected(true))
    return () => { off?.() }
  }, [])

  const handleSelectionToolbarChange = async (enabled: boolean): Promise<void> => {
    setSelectionError(null)
    if (window.api?.selectionToolbarSet) {
      const result = await window.api.selectionToolbarSet(enabled)
      if (!result.success) {
        setSelectionError(result.error || '无法启用划词悬浮工具条')
        return
      }
    }
    setSelectionToolbarEnabled(enabled)
  }

  // 全局快捷键状态与内联冲突反馈
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({
    summon: 'CommandOrControl+Shift+Space',
    summarize: '',
    polish: '',
    translate: '',
    raw: '',
    search: ''
  })

  // 网页缓存清理状态
  const [cacheBytes, setCacheBytes] = useState<number | null>(null)
  const [cacheClearing, setCacheClearing] = useState(false)
  const [cacheFeedback, setCacheFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(null)

  // 旧版数据（品牌更名前目录）清理状态
  const [legacyBytes, setLegacyBytes] = useState<number | null>(null)
  const [legacyConfirming, setLegacyConfirming] = useState(false)
  const [legacyClearing, setLegacyClearing] = useState(false)
  const [legacyFeedback, setLegacyFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(null)

  const refreshCacheStats = useCallback(() => {
    if (!window.api?.cacheGetStats) return
    window.api.cacheGetStats().then((res) => {
      if (res.success && res.data) setCacheBytes(res.data.bytes)
    })
  }, [])

  const refreshLegacyStats = useCallback(() => {
    if (!window.api?.migrationGetLegacyInfo) return
    window.api.migrationGetLegacyInfo().then((res) => {
      if (res.success && res.data) {
        setLegacyBytes(res.data.exists ? res.data.bytes : null)
      }
    })
  }, [])

  useEffect(() => {
    if (activePage === 'data') {
      refreshCacheStats()
      refreshLegacyStats()
    }
  }, [activePage, refreshCacheStats, refreshLegacyStats])

  const handleClearLegacyData = useCallback(async () => {
    if (!window.api?.migrationCleanupLegacy || legacyClearing) return
    setLegacyClearing(true)
    setLegacyFeedback(null)
    try {
      const res = await window.api.migrationCleanupLegacy()
      if (res.success) {
        // 清理后重新探测：删干净则入口消失，残留（文件占用）则显示剩余体积
        const info = await window.api.migrationGetLegacyInfo()
        const remaining = info.success && info.data?.exists ? info.data.bytes : 0
        if (remaining > 0) {
          setLegacyBytes(remaining)
          setLegacyFeedback({ tone: 'error', message: '部分文件被占用未能清除，可关闭占用程序后重试' })
        } else {
          setLegacyBytes(null)
          setLegacyFeedback({ tone: 'success', message: '旧版数据已清除' })
        }
      } else {
        setLegacyFeedback({ tone: 'error', message: res.error || '清除失败' })
      }
    } catch {
      setLegacyFeedback({ tone: 'error', message: '清除失败' })
    } finally {
      setLegacyClearing(false)
      setLegacyConfirming(false)
    }
  }, [legacyClearing])

  const handleClearCache = useCallback(async () => {
    if (!window.api?.cacheClear || cacheClearing) return
    setCacheClearing(true)
    setCacheFeedback(null)
    try {
      const res = await window.api.cacheClear()
      if (res.success && res.data) {
        setCacheBytes(res.data.remainingBytes)
        setCacheFeedback({ tone: 'success', message: `已释放 ${formatFileSize(res.data.freedBytes)}` })
      } else {
        setCacheFeedback({ tone: 'error', message: res.error || '清理失败' })
      }
    } catch {
      setCacheFeedback({ tone: 'error', message: '清理失败' })
    } finally {
      setCacheClearing(false)
    }
  }, [cacheClearing])
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)

  useEffect(() => {
    if (window.api?.shortcutGet) {
      window.api.shortcutGet().then((res) => {
        if (res.success && res.data) {
          setShortcuts(res.data)
        }
      })
    }
  }, [])

  const handleShortcutChange = async (key: string, val: string): Promise<void> => {
    setShortcutNotice(null)
    if (val) {
      const conflictKey = Object.entries(shortcuts).find(
        ([k, v]) => k !== key && v && v === val
      )?.[0]
      if (conflictKey) {
        const conflictLabel = SHORTCUT_LABELS[conflictKey] || conflictKey
        setShortcutNotice(`该快捷键已被「${conflictLabel}」占用，请重新录制`)
        return
      }
    }
    const updated = { ...shortcuts, [key]: val }
    setShortcuts(updated)
    if (window.api?.shortcutSet) {
      await window.api.shortcutSet({ [key]: val })
    }
  }

  // 数据备份与跨机迁移状态
  const [storageFeedback, setStorageFeedback] = useState<{
    tone: 'error' | 'success' | 'info'
    message: string
  } | null>(null)
  const [backupBusy, setBackupBusy] = useState<'export' | 'preview' | 'restore' | null>(null)
  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null)
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResult | null>(null)
  const [backupOverwrite, setBackupOverwrite] = useState({
    records: false,
    vault: false,
    agentSessions: false,
    agentFiles: false
  })
  const [backupSafety, setBackupSafety] = useState(true)

  const handleExportBackup = async (): Promise<void> => {
    setStorageFeedback(null)
    if (!window.api?.backupExport || backupBusy) return
    await useAppStore.getState().retryHistorySave()
    const saveError = useAppStore.getState().historySaveError
    if (saveError) {
      setStorageFeedback({ tone: 'error', message: `历史尚未保存，备份未开始：${saveError}` })
      return
    }
    setBackupBusy('export')
    try {
      const result = await window.api.backupExport()
      if (result.success && result.data) {
        setStorageFeedback({ tone: 'success', message: `备份已导出至 ${result.data.filePath}` })
      } else if (result.error !== '用户取消') {
        setStorageFeedback({ tone: 'error', message: `导出失败: ${result.error}` })
      }
    } finally {
      setBackupBusy(null)
    }
  }

  const handlePickBackup = async (): Promise<void> => {
    setStorageFeedback(null)
    if (!window.api?.backupPick || !window.api.backupPreview || backupBusy) return
    setBackupBusy('preview')
    try {
      const picked = await window.api.backupPick()
      if (!picked.success || !picked.data) {
        if (picked.error && picked.error !== '用户取消') {
          setStorageFeedback({ tone: 'error', message: `导入失败: ${picked.error}` })
        }
        return
      }
      const preview = await window.api.backupPreview(picked.data)
      if (!preview.success || !preview.data) {
        setStorageFeedback({ tone: 'error', message: `备份预检失败: ${preview.error || '未知错误'}` })
        return
      }
      setBackupOverwrite({ records: false, vault: false, agentSessions: false, agentFiles: false })
      setBackupSafety(true)
      setRestoreResult(null)
      setBackupPreview(preview.data)
    } finally {
      setBackupBusy(null)
    }
  }

  const handleConfirmRestore = async (): Promise<void> => {
    if (!backupPreview || !window.api?.backupRestore || backupBusy) return
    setBackupBusy('restore')
    setStorageFeedback(null)
    try {
      const result = await window.api.backupRestore(backupPreview.file, {
        overwriteRecords: backupOverwrite.records,
        overwriteVault: backupOverwrite.vault,
        overwriteAgentSessions: backupOverwrite.agentSessions,
        overwriteAgentFiles: backupOverwrite.agentFiles,
        overwriteAgentSettings: backupOverwrite.agentFiles,
        preRestoreBackup: backupSafety
      })
      if (!result.success || !result.data) {
        setStorageFeedback({ tone: 'error', message: `恢复失败: ${result.error || '未知错误'}` })
        return
      }
      setRestoreResult(result.data)
      setBackupPreview(null)
    } finally {
      setBackupBusy(null)
    }
  }

  const handleRestartApp = async (): Promise<void> => {
    if (!window.api?.backupRestart) return
    await window.api.backupRestart()
  }

  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null)
  const feedbackNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (feedbackNoticeTimerRef.current) {
        clearTimeout(feedbackNoticeTimerRef.current)
      }
    }
  }, [])

  const handleOpenFeedbackSidebar = useCallback(async () => {
    setFeedbackNotice(null)
    const result = await openFeedbackInBrowser()
    if (!result.success) {
      setFeedbackNotice(result.error || '无法打开反馈页面')
      if (feedbackNoticeTimerRef.current) {
        clearTimeout(feedbackNoticeTimerRef.current)
      }
      feedbackNoticeTimerRef.current = setTimeout(() => {
        setFeedbackNotice(null)
        feedbackNoticeTimerRef.current = null
      }, 3000)
    }
  }, [])

  const renderNavItem = (item: NavPageItem): JSX.Element => {
    const isActive = activePage === item.id
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleNavClick(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-body transition-all duration-150 ${
          isActive
            ? 'border-white/80 bg-white/75 font-medium text-primary shadow-xs dark:border-white/15 dark:bg-white/10'
            : 'border-transparent text-text-secondary hover:bg-white/45 hover:text-text-primary dark:hover:bg-white/5'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <AppIcon
            name={item.icon}
            size={16}
            className={isActive ? 'text-primary' : 'text-text-secondary'}
          />
          <span className="truncate">{item.label}</span>
        </span>
        {item.id === 'about' && hasUpdate && (
          <span className="shrink-0 rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-tiny font-bold leading-none text-red-500 dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-300">
            NEW
          </span>
        )}
      </button>
    )
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-transparent">
      {/* 左侧导航栏容器：透明背景，透出整个 APP 的渐变背景 */}
      <aside className="flex h-full w-60 shrink-0 select-none flex-col border-r border-black/[0.05] bg-transparent pb-5 pl-5 pr-3 pt-3 dark:border-white/[0.08] lg:w-64 lg:pl-6 lg:pr-4">
        <div className="mb-4 px-1">
          <h1 className="text-title-lg font-bold tracking-tight text-text-primary">设置</h1>
        </div>

        <nav aria-label="设置导航" className="flex-1 overflow-y-auto pr-1">
          <div className="space-y-1">{NAV_PAGES.map(renderNavItem)}</div>
        </nav>

        <div className="mt-4 space-y-1.5 pt-2">
          {feedbackNotice && (
            <div className="px-2 text-caption text-amber-600 dark:text-amber-400">
              {feedbackNotice}
            </div>
          )}
          <div className="flex items-center justify-between gap-2 px-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <img src={logo} alt="MultiDeck" className="h-6 w-6 shrink-0 object-contain opacity-95" />
              <span className="truncate text-body font-semibold text-text-primary">MultiDeck</span>
            </div>
            <button
              type="button"
              onClick={() => {
                void handleOpenFeedbackSidebar()
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-body text-text-secondary transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/10"
              title={FEEDBACK_SURVEY_URL.trim() ? '在浏览器中打开飞书反馈问卷' : '反馈问卷链接待配置'}
            >
              <span>问题反馈</span>
              <AppIcon name="open_in_new" size={14} />
            </button>
          </div>
        </div>
      </aside>

      {/* 右侧分页配置内容区 */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <AgentSettingsPageSection
          active={activePage === 'agent'}
          section={agentSection}
          onSectionChange={handleAgentSectionChange}
          scrollRef={agentScrollRef}
        />
        <SecuritySettingsPageSection active={activePage === 'security'} scrollRef={securityScrollRef} />
        <div
          ref={scrollContainerRef}
          className={`min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3 ${
            activePage === 'agent' || activePage === 'security' ? 'hidden' : ''
          }`}
        >
        <div className="max-w-6xl pb-10">
            <div
              className={`space-y-8 ${activePage === 'general' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'general'}
            >
              {/* 通用 */}
              <section>
                <SectionHeader icon="dark_mode" title="外观与主题" />
                <AppearanceSettingsSection />
              </section>
              <section>
                <ProductModeOrderCard
                  onReset={(reset) => (
                    <SectionHeader
                      icon="apps"
                      title="主页模式入口"
                      description="拖拽排序 · 至少保留 2 个"
                      action={<SectionResetButton onClick={reset} />}
                    />
                  )}
                />
              </section>
              <section>
                <ModelOrderCard
                  onHeaderAction={({ reset, visibleCount, totalCount }) => (
                    <SectionHeader
                      icon="format_list_bulleted"
                      title="网页 AI 下拉列表"
                      description="拖拽排序 · 显隐联动选择器"
                      action={(
                        <>
                          <div className="hidden items-center gap-3 sm:flex">
                            <SectionMeta>
                              <AppIcon name="biotech" size={14} className="text-gray-400" />
                              <span>深度研究</span>
                            </SectionMeta>
                            <SectionMeta>
                              <AppIcon name="image" size={14} className="text-gray-400" />
                              <span>AI 生图</span>
                            </SectionMeta>
                          </div>
                          <SectionCount count={visibleCount} total={totalCount} />
                          <SectionResetButton onClick={reset} />
                        </>
                      )}
                    />
                  )}
                />
              </section>
              <section>
                <SectionHeader icon="text_select_start" title="划词工具条" />
                <div className="space-y-3 rounded-xl glass-panel p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-body font-medium text-text-primary">启用划词悬浮工具条</div>
                      <div className="mt-0.5 text-caption text-text-secondary">
                        选中文本自动弹出快捷操作栏
                      </div>
                      {window.api.platform === 'darwin' && (
                        <div className="mt-2 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <button
                              type="button"
                              className="text-label text-primary hover:underline"
                              onClick={async () => {
                                const res = await window.api.selectionPermissionRequest()
                                if (res.success && res.data) setSelectionPermission(res.data)
                              }}
                            >
                              辅助功能权限：{selectionPermission}（点击请求）
                            </button>
                            <button
                              type="button"
                              className="text-label text-primary hover:underline"
                              onClick={() => void window.api.selectionOpenPrivacySettings?.('input-monitoring')}
                            >
                              输入监控权限：前往系统设置开启
                            </button>
                          </div>
                          <div className="text-caption text-text-secondary">
                            两项权限都需要：辅助功能用于读取选中文本，输入监控用于监听全局划词；首次读取时可能还会请求“自动化”权限。授权后若仍不生效，请完全退出并重开应用。注意：应用升级重新安装后，macOS 可能仍显示已授权但实际已失效（系统按构建签名识别应用），此时此处会显示“denied”——请在系统设置中先关闭再重新开启对应权限开关（或删除旧条目后重新授权），然后完全退出并重开应用。
                          </div>
                        </div>
                      )}
                    </div>
                    <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                      <input
                        type="checkbox"
                        aria-label="启用划词悬浮工具条"
                        checked={selectionToolbarEnabled}
                        onChange={(e) => {
                          void handleSelectionToolbarChange(e.target.checked)
                        }}
                        className="peer sr-only"
                      />
                      <div className="h-5 w-9 rounded-full bg-gray-200 transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-white peer-focus:outline-none dark:bg-gray-700" />
                    </label>
                  </div>
                  {selectionError && (
                    <InlineFeedback
                      tone="error"
                      message={selectionError}
                      onDismiss={() => setSelectionError(null)}
                    />
                  )}
                  {inputMonitoringSuspected && window.api.platform === 'darwin' && (
                    <InlineFeedback
                      tone="error"
                      message="检测到系统输入活动但划词监听完全无响应——「输入监控」权限很可能未授予。请点击上方链接在系统设置中开启 MultiDeck 的输入监控，然后完全退出并重开应用。"
                      onDismiss={() => setInputMonitoringSuspected(false)}
                    />
                  )}
                </div>
              </section>

            </div>

            <div
              className={`space-y-8 ${activePage === 'shortcuts' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'shortcuts'}
            >
              {/* 全局快捷键 */}
              <section>
                <SectionHeader
                  icon="keyboard"
                  title="全局快捷键"
                  description="点击录制框按下组合键，Esc 取消"
                />
                <div className="space-y-3 rounded-xl glass-panel p-4">
                  {SHORTCUT_ITEMS.map(({ key, label, placeholder }) => (
                    <div key={key} className="flex items-center justify-between gap-4 py-0.5">
                      <label className="text-body text-text-primary">{label}</label>
                      <ShortcutRecorder
                        value={shortcuts[key] || ''}
                        onChange={(val) => {
                          void handleShortcutChange(key, val)
                        }}
                        placeholder={placeholder}
                        defaultShortcut={key === 'summon' ? 'CommandOrControl+Shift+Space' : ''}
                      />
                    </div>
                  ))}
                  {shortcutNotice && (
                    <InlineFeedback
                      tone="error"
                      message={shortcutNotice}
                      onDismiss={() => setShortcutNotice(null)}
                    />
                  )}
                </div>
              </section>

              <section>
                <SummaryPromptSettings
                  renderActions={({ addingPrompt, toggleAdd, openFolder, refresh }) => (
                    <SectionHeader
                      icon="summarize"
                      title="总结提示词模板"
                      action={
                        <>
                          <button
                            type="button"
                            onClick={openFolder}
                            className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                            title="打开模板文件夹"
                            aria-label="打开模板文件夹"
                          >
                            <AppIcon name="folder_open" size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={refresh}
                            className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                            title="刷新模板"
                            aria-label="刷新模板"
                          >
                            <AppIcon name="refresh" size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={toggleAdd}
                            className="flex h-8 items-center gap-1 rounded-lg bg-primary-fill/10 px-2.5 text-label font-medium text-primary transition-colors hover:bg-primary-fill/15"
                          >
                            <AppIcon name={addingPrompt ? 'close' : 'add'} size={14} />
                            <span>{addingPrompt ? '收起' : '新增'}</span>
                          </button>
                        </>
                      }
                    />
                  )}
                />
              </section>

            </div>

            <div
              className={`space-y-8 ${activePage === 'data' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'data'}
            >
              {/* 缓存清理 */}
              <section>
                <SectionHeader icon="delete_sweep" title="缓存" />
                <div className="space-y-3 rounded-xl glass-panel p-4">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-body font-medium text-text-primary">网页缓存</div>
                      <div className="mt-0.5 text-caption text-text-secondary">
                        仅清理缓存文件，不影响登录状态
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {cacheBytes !== null && (
                        <span className="text-body-lg font-semibold tabular-nums text-text-primary">
                          {formatFileSize(cacheBytes)}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={cacheClearing}
                        onClick={() => {
                          void handleClearCache()
                        }}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5"
                      >
                        <AppIcon name="delete_sweep" size={14} />
                        <span>{cacheClearing ? '清理中…' : '清理缓存'}</span>
                      </button>
                    </div>
                  </div>
                  {cacheFeedback && (
                    <InlineFeedback
                      tone={cacheFeedback.tone}
                      message={cacheFeedback.message}
                      onDismiss={() => setCacheFeedback(null)}
                    />
                  )}

                  {legacyBytes !== null && (
                    <>
                      <div className="border-t border-black/5 dark:border-white/5" />
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="text-body font-medium text-text-primary">旧版数据</div>
                          <div className="mt-0.5 text-caption text-text-secondary">
                            更名前 MultiChat 的数据目录，数据已迁入新版；清除不影响当前使用，装回旧版时不再显示原有数据
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="text-body-lg font-semibold tabular-nums text-text-primary">
                            {formatFileSize(legacyBytes)}
                          </span>
                          {legacyConfirming ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-caption text-rose-600 dark:text-rose-300">确认清除？</span>
                              <button
                                type="button"
                                disabled={legacyClearing}
                                onClick={() => {
                                  void handleClearLegacyData()
                                }}
                                className="rounded-lg bg-red-600 px-2.5 py-1.5 text-label font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                              >
                                {legacyClearing ? '清除中…' : '确认'}
                              </button>
                              <button
                                type="button"
                                disabled={legacyClearing}
                                onClick={() => setLegacyConfirming(false)}
                                className="rounded-lg border border-gray-200 bg-sidebar px-2.5 py-1.5 text-label text-text-secondary transition-colors hover:bg-gray-100 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setLegacyConfirming(true)}
                              className="flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:bg-white/5"
                            >
                              <AppIcon name="delete" size={14} />
                              <span>清除</span>
                            </button>
                          )}
                        </div>
                      </div>
                      {legacyFeedback && (
                        <InlineFeedback
                          tone={legacyFeedback.tone}
                          message={legacyFeedback.message}
                          onDismiss={() => setLegacyFeedback(null)}
                        />
                      )}
                    </>
                  )}
                </div>
              </section>

              <section>
                <SectionHeader icon="history" title="浏览器历史" />
                <div className="rounded-xl glass-panel p-4">
                  <BrowserHistorySettings />
                </div>
              </section>

              {/* 站点登录辅助 */}
              <section>
                <SectionHeader
                  icon="verified_user"
                  title="站点登录辅助"
                  description="仅当应用内登录受阻时使用的备用工具"
                />
                <SessionAuthSection />
              </section>

              {/* 数据与备份 */}
              <section>
                <SectionHeader icon="folder_special" title="数据与备份" />
                <div className="space-y-3 rounded-xl glass-panel p-4">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-body font-medium text-text-primary">跨机迁移备份</div>
                      <div className="mt-0.5 text-caption text-text-secondary">
                        历史、笔记、知识库、提示词与布局配置
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={backupBusy !== null}
                        onClick={() => {
                          void handleExportBackup()
                        }}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5"
                      >
                        <AppIcon name="download" size={14} />
                        <span>{backupBusy === 'export' ? '导出中…' : '备份数据'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={backupBusy !== null}
                        onClick={() => {
                          void handlePickBackup()
                        }}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5"
                      >
                        <AppIcon name="upload" size={14} />
                        <span>{backupBusy === 'preview' ? '预检中…' : '恢复数据'}</span>
                      </button>
                    </div>
                  </div>

                  {storageFeedback && (
                    <InlineFeedback
                      tone={storageFeedback.tone}
                      message={storageFeedback.message}
                      onDismiss={() => setStorageFeedback(null)}
                    />
                  )}

                  {backupPreview && (
                    <div className="space-y-3 rounded-lg border border-primary/25 bg-white/80 p-3.5 dark:border-white/15 dark:bg-white/5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-body font-medium text-text-primary">确认恢复数据</span>
                        <button
                          type="button"
                          onClick={() => setBackupPreview(null)}
                          className="text-caption text-text-secondary hover:text-text-primary"
                        >
                          取消
                        </button>
                      </div>
                      <div className="truncate text-caption text-text-secondary" title={backupPreview.file}>
                        {backupPreview.file}
                      </div>
                      <div className="space-y-1">
                        {BACKUP_GROUP_ROWS.filter((row) => {
                          const counts = backupPreview.groups[row.key]
                          return counts.added + counts.unchanged + counts.conflicts > 0
                        }).map((row) => {
                          const counts = backupPreview.groups[row.key]
                          return (
                            <div
                              key={row.key}
                              className="flex items-center justify-between rounded-lg bg-sidebar/60 px-3 py-1.5 text-label dark:bg-white/5"
                            >
                              <span className="text-text-primary">{row.label}</span>
                              <span className={`text-caption ${counts.conflicts > 0 ? 'text-amber-600 dark:text-amber-300' : 'text-text-secondary'}`}>
                                新增 {counts.added} · 相同 {counts.unchanged} · 冲突 {counts.conflicts}
                              </span>
                            </div>
                          )
                        })}
                        {backupPreview.configKeys > 0 && (
                          <div className="flex items-center justify-between rounded-lg bg-sidebar/60 px-3 py-1.5 text-label dark:bg-white/5">
                            <span className="text-text-primary">界面与布局配置</span>
                            <span className="text-caption text-text-secondary">{backupPreview.configKeys} 项恢复为备份值</span>
                          </div>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {(backupPreview.groups.history.conflicts > 0 || backupPreview.groups.notes.conflicts > 0) && (
                          <label className="flex items-center gap-2 text-label text-text-secondary">
                            <input
                              type="checkbox"
                              checked={backupOverwrite.records}
                              onChange={(e) => setBackupOverwrite((prev) => ({ ...prev, records: e.target.checked }))}
                              className="rounded accent-primary"
                            />
                            <span>以备份覆盖同 ID 冲突的历史与笔记</span>
                          </label>
                        )}
                        {backupPreview.groups.vault.conflicts > 0 && (
                          <label className="flex items-center gap-2 text-label text-text-secondary">
                            <input
                              type="checkbox"
                              checked={backupOverwrite.vault}
                              onChange={(e) => setBackupOverwrite((prev) => ({ ...prev, vault: e.target.checked }))}
                              className="rounded accent-primary"
                            />
                            <span>以备份覆盖知识库冲突文件</span>
                          </label>
                        )}
                        {backupPreview.groups.agentSessions.conflicts > 0 && (
                          <label className="flex items-center gap-2 text-label text-text-secondary">
                            <input
                              type="checkbox"
                              checked={backupOverwrite.agentSessions}
                              onChange={(e) => setBackupOverwrite((prev) => ({ ...prev, agentSessions: e.target.checked }))}
                              className="rounded accent-primary"
                            />
                            <span>以备份覆盖冲突的 Agent 会话</span>
                          </label>
                        )}
                        {(backupPreview.groups.agentTasks.conflicts > 0 ||
                          backupPreview.groups.agentFiles.conflicts > 0 ||
                          backupPreview.groups.agentSettings.conflicts > 0) && (
                          <label className="flex items-center gap-2 text-label text-text-secondary">
                            <input
                              type="checkbox"
                              checked={backupOverwrite.agentFiles}
                              onChange={(e) => setBackupOverwrite((prev) => ({ ...prev, agentFiles: e.target.checked }))}
                              className="rounded accent-primary"
                            />
                            <span>以备份覆盖冲突的 Agent 任务与产出</span>
                          </label>
                        )}
                        <label className="flex items-center gap-2 text-label text-text-secondary">
                          <input
                            type="checkbox"
                            checked={backupSafety}
                            onChange={(e) => setBackupSafety(e.target.checked)}
                            className="rounded accent-primary"
                          />
                          <span>恢复前备份将被覆盖的数据</span>
                        </label>
                        {!backupSafety && (
                          <p className="text-caption text-amber-600 dark:text-amber-300">已取消恢复前备份：覆盖与改名操作将无安全网。</p>
                        )}
                      </div>
                      {backupBusy === 'restore' && (
                        <p className="text-label font-medium text-amber-600 dark:text-amber-300">恢复进行中，请勿发送消息或进行对话</p>
                      )}
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={backupBusy !== null}
                          onClick={() => setBackupPreview(null)}
                          className="rounded-lg border border-gray-200 bg-sidebar px-3 py-1.5 text-label text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={backupBusy !== null}
                          onClick={() => {
                            void handleConfirmRestore()
                          }}
                          className="rounded-lg bg-primary-fill px-3 py-1.5 text-label font-medium text-white transition-colors hover:bg-primary-fill/90 disabled:opacity-50"
                        >
                          {backupBusy === 'restore' ? '恢复中…' : '确认恢复'}
                        </button>
                      </div>
                    </div>
                  )}

                  {restoreResult && (
                    <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3.5 dark:border-emerald-500/25 dark:bg-emerald-500/5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-body font-medium text-text-primary">恢复完成，重启后生效</span>
                        <button
                          type="button"
                          onClick={() => setRestoreResult(null)}
                          className="text-caption text-text-secondary hover:text-text-primary"
                        >
                          关闭
                        </button>
                      </div>
                      {restoreResult.renamedCopies.length > 0 && (
                        <p className="text-caption text-text-secondary">
                          {restoreResult.renamedCopies.length} 个冲突文件已保留双方，副本文件名含「导入-」
                        </p>
                      )}
                      {restoreResult.annotationFallbacks.length > 0 && (
                        <p className="text-caption text-amber-600 dark:text-amber-300">
                          {restoreResult.annotationFallbacks.length} 个批注文件超过合并上限，已保留本机
                        </p>
                      )}
                      {restoreResult.warnings.length > 0 && (
                        <div className="space-y-0.5">
                          {restoreResult.warnings.slice(0, 5).map((warning, index) => (
                            <p key={index} className="text-caption text-amber-600 dark:text-amber-300">{warning}</p>
                          ))}
                          {restoreResult.warnings.length > 5 && (
                            <p className="text-caption text-text-secondary">另有 {restoreResult.warnings.length - 5} 条警告</p>
                          )}
                        </div>
                      )}
                      {restoreResult.preRestoreBackupPath && (
                        <p className="truncate text-caption text-text-secondary" title={restoreResult.preRestoreBackupPath}>
                          恢复前备份：{restoreResult.preRestoreBackupPath}
                        </p>
                      )}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            void handleRestartApp()
                          }}
                          className="flex items-center gap-1.5 rounded-lg bg-primary-fill px-3 py-1.5 text-label font-medium text-white transition-colors hover:bg-primary-fill/90"
                        >
                          <AppIcon name="restart_alt" size={14} />
                          <span>立即重启</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              <section>
                <SectionHeader icon="terminal" title="命令行集成" />
                <CliIntegrationSection />
              </section>
            </div>

            <div
              className={`space-y-8 ${activePage === 'about' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'about'}
            >
              {/* 关于与更新 */}
              <section>
                <SectionHeader icon="info" title="关于与更新" />
                <div className="rounded-xl glass-panel p-4">
                  <a
                    href="https://github.com/max-doo/MultiChat-desk"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center justify-between rounded-lg border border-white/70 bg-white/50 p-3 transition-all hover:bg-blue-50/40 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
                  >
                    <div className="flex items-center gap-3">
                      <AppIcon name="help" size={20} className="text-primary" />
                      <div className="flex flex-col">
                        <span className="text-body font-medium text-text-primary">查看使用说明</span>
                        <span className="text-caption text-text-secondary">
                          GitHub 文档与常见问题
                        </span>
                      </div>
                    </div>
                    <AppIcon
                      name="open_in_new"
                      size={16}
                      className="text-text-secondary transition-colors group-hover:text-primary"
                    />
                  </a>
                  <AboutSection />
                </div>
              </section>

              {/* 问题反馈 */}
              <section>
                <SectionHeader icon="add_comment" title="问题反馈" />
                <FeedbackSection active={activePage === 'about'} />
              </section>

              {/* Dev-only 诊断入口 */}
              {import.meta.env.DEV && (
                <section>
                  <SectionHeader icon="build" title="开发工具" />
                  <div className="flex items-center justify-between gap-4 rounded-xl glass-panel p-4">
                    <div className="min-w-0">
                      <div className="text-body font-medium text-text-primary">选择器诊断</div>
                      <div className="mt-0.5 text-caption text-text-secondary">
                        打开平台 DOM 与选择器诊断窗口
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void window.api.diagnosticsOpenWindow()
                      }}
                      className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:bg-white/5"
                    >
                      <AppIcon name="science" size={16} />
                      <span>打开诊断窗口</span>
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
