import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import type { ReactNode } from 'react'
import {
  useAppStore,
  DEFAULT_PRODUCT_MODE_CONFIG,
  DEEP_RESEARCH_SUPPORTED_MODEL_IDS,
  IMAGE_GENERATION_SUPPORTED_MODEL_IDS,
  type SummaryPrompt,
  type ModelConfig,
  type ProductMode,
  type ProductModeConfig
} from '../store/appStore'
import { useUpdateReminder, openUpdateRelease } from '../hooks/useUpdateState'
import { formatFileSize } from '../utils/formatBytes'
import logo from '../assets/logo.png'
import ShortcutRecorder from '../components/ShortcutRecorder'
import AboutSection from '../components/AboutSection'
import CliIntegrationSection from '../components/CliIntegrationSection'
import SessionAuthSection from '../components/SessionAuthSection'
import {
  useAgentProviderSettingsState,
  AgentProviderToolbar,
  AgentProviderContent
} from '../components/workbench/agent/AgentProviderSettings'
import { AgentSkillsSettings } from '../components/workbench/agent/AgentSkillsSettings'
import { AgentMcpSettings } from '../components/workbench/agent/AgentMcpSettings'
import { AgentGlobalRulesSettings } from '../components/workbench/agent/AgentGlobalRulesSettings'
import { AgentGlobalMemorySettings } from '../components/workbench/agent/AgentGlobalMemorySettings'
import { AgentCommandAllowlistSettings } from '../components/workbench/agent/AgentCommandAllowlistSettings'
import { AppIcon, type AppIconName } from '../components/icons/AppIcon'
import type { BackupAssetGroup, BackupPreview, BackupRestoreResult } from '../../../shared/types/backup'

type SettingsPageId = 'interface' | 'models' | 'personalization' | 'agent' | 'efficiency' | 'system'

interface NavPageItem {
  id: SettingsPageId
  label: string
  icon: AppIconName
}

const NAV_PAGES: NavPageItem[] = [
  { id: 'interface', label: '界面与模式', icon: 'web_asset' },
  { id: 'models', label: '模型和供应商', icon: 'hub' },
  { id: 'personalization', label: '个性化', icon: 'psychology' },
  { id: 'agent', label: 'Skill和MCP', icon: 'blocks' },
  { id: 'efficiency', label: '效率', icon: 'speed' },
  { id: 'system', label: '系统', icon: 'settings' }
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

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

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
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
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

interface InlinePromptEditorProps {
  prompt: SummaryPrompt | null
  isNew?: boolean
  onSave: (prompt: SummaryPrompt) => Promise<void>
  onCancel: () => void
}

function InlinePromptEditor({
  prompt,
  isNew,
  onSave,
  onCancel
}: InlinePromptEditorProps): JSX.Element {
  const [name, setName] = useState(prompt?.name ?? '')
  const [description, setDescription] = useState(prompt?.description ?? '')
  const [promptText, setPromptText] = useState(prompt?.prompt ?? '')
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    setName(prompt?.name ?? '')
    setDescription(prompt?.description ?? '')
    setPromptText(prompt?.prompt ?? '')
  }, [prompt])

  const handleSubmit = async (): Promise<void> => {
    if (!name.trim() || isSaving) return
    setIsSaving(true)
    try {
      await onSave({
        id: prompt?.id || String(Date.now()),
        name: name.trim(),
        description: description.trim() ? description.trim() : undefined,
        prompt: promptText.trim(),
        isDefault: prompt?.isDefault || false
      })
      onCancel()
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-primary/25 bg-white/80 p-3.5 dark:border-white/15 dark:bg-white/5">
      <div className="flex items-center justify-between">
        <span className="text-body font-medium text-text-primary">
          {isNew ? '新增总结提示词' : `编辑提示词：${prompt?.name || ''}`}
        </span>
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">名称</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="输入提示词名称"
          className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">描述</label>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="一句话描述这个提示词的用途（可选）"
          className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">提示词内容</label>
        <textarea
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder="输入提示词内容..."
          rows={7}
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 font-mono text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSaving}
          className="h-9 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() => {
            void handleSubmit()
          }}
          disabled={!name.trim() || isSaving}
          className="h-9 rounded-lg bg-primary px-4 text-body font-medium text-white shadow-soft transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? '保存中…' : '保存'}
        </button>
      </div>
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
                  ? 'scale-[0.98] border-dashed border-gray-400 bg-gray-100 opacity-40'
                  : isDragOver
                    ? 'border-primary bg-primary/10 ring-2 ring-primary/25 shadow-sm'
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
                    ? 'bg-primary/10 ring-1 ring-inset ring-primary/50'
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
                    className="text-gray-400 transition-colors hover:text-gray-600"
                    title="深度研究"
                  />
                )}
                {hasImageGen && (
                  <AppIcon
                    name="image"
                    size={15}
                    className="text-gray-400 transition-colors hover:text-gray-600"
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

/** 模型和供应商分页：标题与供应商工具栏固定在顶部，内容区独立滚动 */
function ModelProviderSettingsPageSection({ active }: { active: boolean }): JSX.Element {
  const agentState = useAgentProviderSettingsState({ inlineAuth: true })
  return (
    <div
      className={`h-full min-h-0 flex-col ${active ? 'flex' : 'hidden'}`}
      aria-hidden={!active}
    >
      <div className="shrink-0 px-6 pb-4 pt-3">
        <div className="max-w-6xl space-y-4">
          <SectionHeader
            icon="hub"
            title="模型和供应商"
            description="内置 Agent 的模型目录、凭据与自定义网关"
          />
          <AgentProviderToolbar state={agentState} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-1">
        <div className="max-w-6xl space-y-4 pb-10">
          <div className="rounded-xl glass-panel p-4">
            <AgentProviderContent state={agentState} />
          </div>
        </div>
      </div>
    </div>
  )
}

/** Skill和MCP分页：每个配置项使用独立分节 */
function SkillMcpSettingsPageSection({ active }: { active: boolean }): JSX.Element {
  return (
    <div
      className={`h-full min-h-0 overflow-y-auto px-6 pb-6 pt-3 ${active ? 'block' : 'hidden'}`}
      aria-hidden={!active}
    >
      <div className="max-w-6xl space-y-8 pb-10">
        <section>
          <SectionHeader icon="bolt" title="Skill管理" />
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
    </div>
  )
}

function PersonalizationSettingsPageSection({ active }: { active: boolean }): JSX.Element {
  return (
    <div
      className={`h-full min-h-0 overflow-y-auto px-6 pb-6 pt-3 ${active ? 'block' : 'hidden'}`}
      aria-hidden={!active}
    >
      <div className="max-w-6xl space-y-8 pb-10">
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
        <section>
          <SectionHeader icon="checklist" title="命令放行名单" />
          <div className="rounded-xl glass-panel p-4">
            <AgentCommandAllowlistSettings />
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
  const { apiConfig, setApiConfig } = useAppStore()
  const { hasUpdate, releaseUrl } = useUpdateReminder()

  const [activePage, setActivePage] = useState<SettingsPageId>('interface')
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  const handleNavClick = useCallback((id: SettingsPageId) => {
    setActivePage(id)
    scrollContainerRef.current?.scrollTo({ top: 0 })
  }, [])

  // 总结提示词内联编辑 / 删除确认状态
  const [addingPrompt, setAddingPrompt] = useState(false)
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null)
  const [deletingPromptId, setDeletingPromptId] = useState<string | null>(null)
  const [deletingPromptBusy, setDeletingPromptBusy] = useState(false)

  // 划词悬浮工具条状态与内联反馈
  const [selectionToolbarEnabled, setSelectionToolbarEnabled] = useState<boolean>(false)
  const [selectionPermission, setSelectionPermission] = useState<string>('unknown')
  const [selectionError, setSelectionError] = useState<string | null>(null)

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
      }
    }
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
    if (activePage === 'system') {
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

  // 总结提示词列表与管理
  const summaryPrompts = apiConfig.summaryPrompts || []
  const sortedSummaryPrompts = useMemo(
    () =>
      [...uniqueById(summaryPrompts)].sort((a, b) => {
        const aNum = /^\d+$/.test(a.id)
        const bNum = /^\d+$/.test(b.id)
        if (aNum && bNum) return Number(a.id) - Number(b.id)
        if (aNum !== bNum) return aNum ? -1 : 1
        return a.name.localeCompare(b.name, 'zh-Hans-CN')
      }),
    [summaryPrompts]
  )

  const refreshSummaryPrompts = useCallback(async (): Promise<void> => {
    if (!window.api?.summaryPromptsList) return
    const prompts = (await window.api.summaryPromptsList()) as SummaryPrompt[]
    const currentApiConfig = useAppStore.getState().apiConfig
    setApiConfig({ ...currentApiConfig, summaryPrompts: prompts })
  }, [setApiConfig])

  useEffect(() => {
    refreshSummaryPrompts().catch(() => {})
  }, [refreshSummaryPrompts])

  const handleSavePrompt = async (prompt: SummaryPrompt): Promise<void> => {
    if (!window.api?.summaryPromptsWrite) return
    await window.api.summaryPromptsWrite(prompt)
    await refreshSummaryPrompts()
  }

  const handleConfirmDeletePrompt = async (id: string): Promise<void> => {
    if (deletingPromptBusy) return
    setDeletingPromptBusy(true)
    try {
      if (window.api?.summaryPromptsDelete) {
        await window.api.summaryPromptsDelete(id)
        await refreshSummaryPrompts()
      }
      setDeletingPromptId(null)
    } finally {
      setDeletingPromptBusy(false)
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
        {item.id === 'system' && hasUpdate && (
          <span className="shrink-0 rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-tiny font-bold leading-none text-red-500">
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

        <div className="mt-4 flex items-center gap-2 px-2 pt-2">
          <img src={logo} alt="MultiDeck" className="h-5 w-5 object-contain opacity-90" />
          <span className="text-label font-medium text-text-secondary">MultiDeck</span>
          {hasUpdate && (
            <button
              type="button"
              onClick={() => openUpdateRelease(releaseUrl)}
              className="ml-auto text-caption font-medium text-primary hover:underline"
            >
              发现新版
            </button>
          )}
        </div>
      </aside>

      {/* 右侧分页配置内容区 */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <ModelProviderSettingsPageSection active={activePage === 'models'} />
        <PersonalizationSettingsPageSection active={activePage === 'personalization'} />
        <SkillMcpSettingsPageSection active={activePage === 'agent'} />
        <div
          ref={scrollContainerRef}
          className={`min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3 ${
            activePage === 'agent' || activePage === 'models' || activePage === 'personalization' ? 'hidden' : ''
          }`}
        >
        <div className="max-w-6xl pb-10">
            <div
              className={`space-y-8 ${activePage === 'interface' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'interface'}
            >
              {/* 界面与模式 */}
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
            </div>

            <div
              className={`space-y-8 ${activePage === 'efficiency' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'efficiency'}
            >
              {/* 划词工具条 */}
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
                        <button
                          type="button"
                          className="mt-2 text-label text-primary hover:underline"
                          onClick={async () => {
                            const res = await window.api.selectionPermissionRequest()
                            if (res.success && res.data) setSelectionPermission(res.data)
                          }}
                        >
                          macOS 辅助功能权限：{selectionPermission}（点击请求；首次读取时可能还会请求“自动化”权限）
                        </button>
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
                      <div className="h-5 w-9 rounded-full bg-gray-200 transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary peer-checked:after:translate-x-full peer-checked:after:border-white peer-focus:outline-none dark:bg-gray-700" />
                    </label>
                  </div>
                  {selectionError && (
                    <InlineFeedback
                      tone="error"
                      message={selectionError}
                      onDismiss={() => setSelectionError(null)}
                    />
                  )}
                </div>
              </section>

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

              {/* 任务与总结 */}
              <section>
                <SectionHeader icon="account_tree" title="任务与总结" />
                <div className="rounded-xl glass-panel p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-2.5">
                      <div className="shrink-0 text-body font-medium text-text-primary">总结提示词模板</div>
                      <div className="truncate text-caption text-text-secondary">
                        共 {sortedSummaryPrompts.length} 个模板
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => window.api?.summaryPromptsOpenFolder?.()}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                        title="打开模板文件夹"
                        aria-label="打开模板文件夹"
                      >
                        <AppIcon name="folder_open" size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void refreshSummaryPrompts().catch(() => {})
                        }}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                        title="刷新模板"
                        aria-label="刷新模板"
                      >
                        <AppIcon name="refresh" size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPromptId(null)
                          setDeletingPromptId(null)
                          setAddingPrompt((prev) => !prev)
                        }}
                        className="flex h-8 items-center gap-1 rounded-lg bg-primary/10 px-2.5 text-label font-medium text-primary transition-colors hover:bg-primary/15"
                      >
                        <AppIcon name={addingPrompt ? 'close' : 'add'} size={14} />
                        <span>{addingPrompt ? '收起' : '新增'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {addingPrompt && (
                      <InlinePromptEditor
                        prompt={null}
                        isNew
                        onSave={handleSavePrompt}
                        onCancel={() => setAddingPrompt(false)}
                      />
                    )}

                    {sortedSummaryPrompts.map((prompt) => {
                      const isEditing = editingPromptId === prompt.id
                      const isConfirmingDelete = deletingPromptId === prompt.id

                      if (isEditing) {
                        return (
                          <InlinePromptEditor
                            key={prompt.id}
                            prompt={prompt}
                            onSave={handleSavePrompt}
                            onCancel={() => setEditingPromptId(null)}
                          />
                        )
                      }

                      return (
                        <div
                          key={prompt.id}
                          className="group flex items-center justify-between gap-3 rounded-lg border border-white/70 bg-white/50 px-3 py-2.5 transition-colors hover:bg-blue-50/40 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-body font-medium text-text-primary">
                                {prompt.name}
                              </span>
                              {prompt.isDefault && (
                                <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-tiny font-medium text-primary">
                                  预设
                                </span>
                              )}
                            </div>
                            {prompt.description && (
                              <div className="mt-0.5 truncate text-caption text-text-secondary">
                                {prompt.description}
                              </div>
                            )}
                          </div>

                          {isConfirmingDelete ? (
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="text-caption text-rose-600">确认删除？</span>
                              <button
                                type="button"
                                disabled={deletingPromptBusy}
                                onClick={() => {
                                  void handleConfirmDeletePrompt(prompt.id)
                                }}
                                className="rounded-lg bg-red-600 px-2.5 py-1 text-label font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                              >
                                {deletingPromptBusy ? '删除中' : '确认'}
                              </button>
                              <button
                                type="button"
                                disabled={deletingPromptBusy}
                                onClick={() => setDeletingPromptId(null)}
                                className="rounded-lg border border-gray-200 bg-sidebar px-2.5 py-1 text-label text-text-secondary transition-colors hover:bg-gray-100 dark:border-white/10 dark:bg-white/5"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                              <button
                                type="button"
                                onClick={() => {
                                  setAddingPrompt(false)
                                  setDeletingPromptId(null)
                                  setEditingPromptId(prompt.id)
                                }}
                                className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/10"
                                title="编辑"
                                aria-label={`编辑 ${prompt.name}`}
                              >
                                <AppIcon name="edit" size={16} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPromptId(null)
                                  setDeletingPromptId(prompt.id)
                                }}
                                className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"
                                title="删除"
                                aria-label={`删除 ${prompt.name}`}
                              >
                                <AppIcon name="delete" size={16} />
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </section>
            </div>

            <div
              className={`space-y-8 ${activePage === 'system' ? '' : 'hidden'}`}
              aria-hidden={activePage !== 'system'}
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
                              <span className="text-caption text-rose-600">确认清除？</span>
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
                                className="rounded-lg border border-gray-200 bg-sidebar px-2.5 py-1.5 text-label text-text-secondary transition-colors hover:bg-gray-100 dark:border-white/10 dark:bg-white/5"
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

              {/* 站点登录辅助 */}
              <section>
                <SectionHeader
                  icon="verified_user"
                  title="站点登录辅助"
                  description="应对 Google 等平台的嵌入式浏览器风控拦截"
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
                              <span className={`text-caption ${counts.conflicts > 0 ? 'text-amber-600' : 'text-text-secondary'}`}>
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
                          <p className="text-caption text-amber-600">已取消恢复前备份：覆盖与改名操作将无安全网。</p>
                        )}
                      </div>
                      {backupBusy === 'restore' && (
                        <p className="text-label font-medium text-amber-600">恢复进行中，请勿发送消息或进行对话</p>
                      )}
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={backupBusy !== null}
                          onClick={() => setBackupPreview(null)}
                          className="rounded-lg border border-gray-200 bg-sidebar px-3 py-1.5 text-label text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={backupBusy !== null}
                          onClick={() => {
                            void handleConfirmRestore()
                          }}
                          className="rounded-lg bg-primary px-3 py-1.5 text-label font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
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
                        <p className="text-caption text-amber-600">
                          {restoreResult.annotationFallbacks.length} 个批注文件超过合并上限，已保留本机
                        </p>
                      )}
                      {restoreResult.warnings.length > 0 && (
                        <div className="space-y-0.5">
                          {restoreResult.warnings.slice(0, 5).map((warning, index) => (
                            <p key={index} className="text-caption text-amber-600">{warning}</p>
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
                          className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-label font-medium text-white transition-colors hover:bg-primary/90"
                        >
                          <AppIcon name="restart_alt" size={14} />
                          <span>立即重启</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* 命令行集成 */}
              <section>
                <SectionHeader icon="terminal" title="命令行集成" />
                <CliIntegrationSection />
              </section>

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
