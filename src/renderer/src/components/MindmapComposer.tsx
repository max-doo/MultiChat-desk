import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import CustomDropdown from './CustomDropdown'
import { AppIcon } from './icons/AppIcon'
import { useAppStore } from '../store/appStore'
import { MINDMAP_REQUIREMENTS_LIMIT } from '../../../shared/utils/mindmap'

/** 平台模型最小形状（与 appStore.models 元素兼容）。 */
type MindmapPlatformModel = { id: string; name: string; logo?: string; hidden?: boolean }

/**
 * 平台登录态查询：挂载与下拉打开时刷新（legacy 行为共享）。
 * 返回 authStates 与可直接传给 CustomDropdown.onOpenChange 的处理器。
 */
export function useMindmapPlatformAuth(models: MindmapPlatformModel[]): {
  authStates: Record<string, { signedIn?: boolean }>
  handleModelDropdownOpenChange: (open: boolean) => void
} {
  const visibleModels = models.filter(model => !model.hidden)
  const dropdownModels = visibleModels.length > 0 ? visibleModels : models
  const modelIdsKey = dropdownModels.map(model => model.id).join(',')
  const modelIds = useMemo(() => (modelIdsKey ? modelIdsKey.split(',') : []), [modelIdsKey])
  const [authStates, setAuthStates] = useState<Record<string, { signedIn?: boolean }>>({})
  const authRefreshSeq = useRef(0)
  const refresh = useMemo(() => () => {
    if (modelIds.length === 0) return
    const seq = ++authRefreshSeq.current
    void window.api.getPlatformAuthStates(modelIds).then(result => {
      if (seq !== authRefreshSeq.current || !result.success || !result.data) return
      setAuthStates(result.data)
    }).catch(() => {})
  }, [modelIds])
  useEffect(() => {
    refresh()
  }, [refresh])
  const handleModelDropdownOpenChange = useMemo(() => (open: boolean) => {
    if (open) refresh()
  }, [refresh])
  return { authStates, handleModelDropdownOpenChange }
}

/** 平台下拉项渲染（logo + 已登录徽章 + 选中勾）：composer 与 legacy 空态表单共用。 */
export function renderMindmapPlatformOption(
  models: MindmapPlatformModel[],
  authStates: Record<string, { signedIn?: boolean }>,
  option: { value: string; label: string; logo?: string },
  isSelected: boolean,
  onSelect: () => void
): JSX.Element {
  const model = models.find(item => item.id === option.value)
  const isSignedIn = authStates[option.value]?.signedIn === true
  return (
    <button
      key={String(option.value)}
      type="button"
      onClick={onSelect}
      className={`w-full flex items-center gap-2 px-3 py-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors text-left ${
        isSelected ? 'bg-primary-fill/5 text-primary font-medium' : 'text-text-primary'
      }`}
    >
      {model?.logo ? (
        <img src={model.logo} alt={model.name} className="w-4 h-4 object-contain rounded-xs shrink-0" />
      ) : (
        <AppIcon name="smart_toy" size={14} className="text-gray-400 shrink-0" />
      )}
      <span className="text-label truncate min-w-0 flex-1">{option.label}</span>
      {isSignedIn && (
        <span
          className="shrink-0 rounded-full bg-black/5 px-1.5 py-0.5 text-tiny font-semibold text-text-secondary dark:bg-white/10 dark:text-gray-400 reader-dark:bg-white/10 reader-dark:text-gray-400"
          title="当前平台已登录"
        >
          已登录
        </span>
      )}
      {isSelected && (
        <AppIcon name="check" size={14} className="text-primary shrink-0" />
      )}
    </button>
  )
}

/**
 * 思维导图生成/调整共享 composer（UI shell + 行为回调注入）：
 * 视觉与 CustomDropdown 用法以 legacy 会话面板 pill composer 为蓝本，
 * 三个宿主（free 面板 / 文件标签页 / legacy 侧栏）的状态机不合并，
 * 只注入 mode/platform/request 受控值与 submit 回调。
 * 平台下拉与登录态查询自含（authStates 随打开刷新），各宿主表现一致。
 */
export interface MindmapComposerProps {
  mode: 'generate' | 'modify'
  modeOptions: Array<{ value: 'generate' | 'modify'; label: string }>
  onModeChange: (mode: 'generate' | 'modify') => void
  platform: string
  onPlatformChange: (platformId: string) => void
  request: string
  onRequestChange: (value: string) => void
  onSubmit: () => void
  busy: boolean
  preparing: boolean
  /** 发送键禁用（宿主按各自状态机计算）。 */
  submitDisabled?: boolean
  submitLabel: string
  placeholder: string
  /** 生成模式来源选择控件：插在模式药丸与平台下拉之间。 */
  middleSlot?: ReactNode
  /** pill 下方行左侧内容（modify 选项等宿主差异部分）。 */
  footerSlot?: ReactNode
  /** 宿主需要程序性聚焦 textarea 时传入（legacy 候选「继续调整」）。 */
  textareaRef?: React.RefObject<HTMLTextAreaElement>
  /** 模式药丸禁用（legacy 候选待裁决时锁模式切换）。 */
  modeDisabled?: boolean
  /** 受控收起态：宿主需要程序性展开（候选「继续调整」自动展开）时传入。 */
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

export default function MindmapComposer({
  mode,
  modeOptions,
  onModeChange,
  platform,
  onPlatformChange,
  request,
  onRequestChange,
  onSubmit,
  busy,
  preparing,
  submitDisabled = false,
  submitLabel,
  placeholder,
  middleSlot,
  footerSlot,
  textareaRef: hostTextareaRef,
  modeDisabled = false,
  collapsed: controlledCollapsed,
  onCollapsedChange
}: MindmapComposerProps): JSX.Element {
  const models = useAppStore(state => state.models)
  const [innerCollapsed, setInnerCollapsed] = useState(false)
  const collapsed = controlledCollapsed ?? innerCollapsed
  const setCollapsed = (next: boolean): void => {
    if (controlledCollapsed === undefined) setInnerCollapsed(next)
    onCollapsedChange?.(next)
  }
  const ownTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const textareaRef = hostTextareaRef || ownTextareaRef

  // 单行自适应高度：32~72px，超出后内部滚动。
  useEffect(() => {
    const input = textareaRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(72, Math.max(32, input.scrollHeight))}px`
  }, [request, collapsed, textareaRef])

  const visibleModels = models.filter(model => !model.hidden)
  const dropdownModels = visibleModels.length > 0 ? visibleModels : models
  const { authStates, handleModelDropdownOpenChange } = useMindmapPlatformAuth(models)

  const disabled = busy || preparing
  if (collapsed) {
    return (
      <div className="shrink-0 px-2 py-2 bg-sidebar">
        <button className="w-full text-xs text-text-secondary hover:text-primary py-1" onClick={() => setCollapsed(false)}>展开输入区 ↑</button>
      </div>
    )
  }
  return (
    <div className="shrink-0 px-2 py-2 bg-sidebar">
      <div className="flex items-end gap-1.5 p-1.5 bg-sidebar/85 border border-black/10 dark:border-white/10 reader-dark:border-white/10 rounded-2xl shadow-sm focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10 transition-colors">
        <CustomDropdown
          value={mode}
          disabled={disabled || modeDisabled}
          onChange={value => onModeChange(value)}
          options={modeOptions}
          direction="up"
          dropdownWidth="min-w-max"
          className="shrink-0"
          buttonClassName="h-8 px-2 rounded-full text-xs font-medium flex items-center gap-1 bg-primary-fill/10 border border-primary/30 text-primary hover:bg-primary-fill/15 disabled:opacity-50"
        />
        {middleSlot}
        <CustomDropdown
          value={platform}
          disabled={disabled}
          onChange={value => onPlatformChange(String(value))}
          options={dropdownModels.map(model => ({ value: model.id, label: model.name, logo: model.logo }))}
          onOpenChange={handleModelDropdownOpenChange}
          renderOption={(option, isSelected, onSelect) => renderMindmapPlatformOption(models, authStates, option, isSelected, onSelect)}
          direction="up"
          dropdownWidth="w-56"
          hideArrow
          className="shrink-0"
          buttonClassName="h-8 w-7 rounded-full flex items-center justify-center text-text-secondary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] disabled:opacity-50"
          renderButton={() => {
            const current = models.find(model => model.id === platform)
            const label = `生成模型：${current?.name || platform}`
            return (
              <span title={label} aria-label={label}>
                {current?.logo ? <img src={current.logo} alt="生成模型" className="w-4 h-4 object-contain" /> : <AppIcon name="smart_toy" size={16} />}
              </span>
            )
          }}
        />
        <textarea
          ref={textareaRef}
          aria-label={mode === 'generate' ? '新图要求（选填）' : '导图修改要求'}
          rows={1}
          maxLength={mode === 'modify' ? MINDMAP_REQUIREMENTS_LIMIT : undefined}
          value={request}
          disabled={disabled}
          onChange={event => onRequestChange(event.target.value)}
          placeholder={placeholder}
          className="flex-1 min-w-0 resize-none bg-transparent text-sm text-text-primary placeholder:text-text-secondary/50 focus:outline-none leading-5 py-1.5 px-1 max-h-[72px] disabled:opacity-50"
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              onSubmit()
            }
          }}
        />
        <button
          type="button"
          disabled={disabled || submitDisabled || !platform || !models.some(model => model.id === platform)}
          aria-label={submitLabel}
          title={submitLabel}
          className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 bg-primary-fill text-white hover:brightness-95 disabled:bg-black/5 disabled:text-text-secondary/50 dark:disabled:bg-white/10 reader-dark:disabled:bg-white/10"
          onClick={onSubmit}
        >
          <AppIcon name={disabled ? 'sync' : 'arrow_upward'} size={18} className={disabled ? 'animate-spin' : ''} />
        </button>
      </div>
      <div className="mt-1.5 px-1 flex items-center justify-between gap-2 text-xs text-text-secondary">
        <div className="flex flex-wrap gap-x-3 gap-y-1 items-center min-w-0 flex-1">
          {footerSlot}
        </div>
        <button
          type="button"
          aria-label="折叠输入区"
          title="折叠输入区"
          className="ml-auto flex items-center gap-0.5 text-xs text-text-secondary hover:text-primary transition-colors py-0.5 px-1 rounded hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] select-none shrink-0"
          onClick={() => setCollapsed(true)}
        >
          <span>折叠</span>
          <AppIcon name="expand_more" size={15} />
        </button>
      </div>
    </div>
  )
}
