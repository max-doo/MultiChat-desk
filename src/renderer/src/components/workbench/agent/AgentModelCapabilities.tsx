import type { AgentProviderModel } from '../../../types/agent'
import { modelSupportsImageInput } from './agentModelCapabilityUtils'

function CapabilityIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8.5" cy="9.5" r="1.4" fill="currentColor" stroke="none" />
      <path d="m4.5 17 4.8-4.5 3.6 3.3 2.8-2.4 3.8 3.3" strokeWidth={1.7} />
    </svg>
  )
}

export function AgentModelImageInputIcon({
  model,
  className = ''
}: {
  model: Pick<AgentProviderModel, 'input'>
  className?: string
}): JSX.Element | null {
  if (!modelSupportsImageInput(model)) return null
  return (
    <span
      role="img"
      aria-label="支持图像输入"
      title="支持图像输入"
      data-agent-model-capability="image-input"
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center text-fg-muted ${className}`}
    >
      <CapabilityIcon />
    </span>
  )
}
