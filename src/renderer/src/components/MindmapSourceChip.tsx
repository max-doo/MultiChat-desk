import { AppIcon } from './icons/AppIcon'
import { useAppStore } from '../store/appStore'

/**
 * 导图来源 chip：画布左下角的来源标识（pill 态）。
 * 文档来源显示文件名（去路径）；会话来源优先 platform 平台名，否则 host 缩写。
 * 失效态（来源文档已删除）置琥珀色删除线且不可点击；空 source 不渲染。
 * 定位由宿主负责（通常经 MindmapEditor 的 bottomLeftContent 落在画布左下角）。
 */
export interface MindmapSourceChipProps {
  source: string
  /** 生成平台 id：会话来源显示优先取平台名。 */
  platform?: string
  stale?: boolean
  onOpenSource?: () => void
}

export default function MindmapSourceChip({ source, platform, stale = false, onOpenSource }: MindmapSourceChipProps): JSX.Element | null {
  const models = useAppStore(state => state.models)
  if (!source) return null
  const isConversation = /^https?:\/\//.test(source)
  let text: string
  if (isConversation) {
    const platformName = platform ? models.find(model => model.id === platform)?.name : undefined
    let host = ''
    try { host = new URL(source).host.replace(/^www\./, '') } catch { host = '' }
    text = platformName || host || '会话'
  } else {
    text = source.split(/[\\/]/).filter(Boolean).pop() || source
  }
  const icon = isConversation ? 'link' : 'description'
  const clickable = !stale && !!onOpenSource
  const body = (
    <>
      <AppIcon
        name={icon}
        size={13}
        className={`shrink-0 ${stale ? 'text-amber-500' : clickable ? 'text-primary' : 'text-gray-400'}`}
      />
      <span className={`max-w-[200px] truncate ${stale ? 'text-amber-600 dark:text-amber-400 line-through' : clickable ? 'text-text-primary' : 'text-text-secondary'}`}>
        {text}
      </span>
    </>
  )
  const shell = 'rounded-full border border-black/[0.08] bg-white/90 shadow-sm backdrop-blur-sm h-7 px-2.5 flex items-center gap-1.5 text-caption'
  if (!clickable) {
    return (
      <span className={`${shell} select-none`} title={source}>
        {body}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={`${shell} hover:border-primary/40 transition-colors cursor-pointer`}
      title={source}
      onClick={onOpenSource}
    >
      {body}
    </button>
  )
}
