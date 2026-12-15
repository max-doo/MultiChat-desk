import { agentBrandIconSvg } from '../../../assets/agents'

interface AgentBrandIconProps {
  agentId: string
  size?: number
  className?: string
}

/** 终端内 Agent 启动器的官方品牌图标（彩色 SVG 内联随尺寸缩放）。 */
export function AgentBrandIcon({ agentId, size = 15, className = '' }: AgentBrandIconProps): JSX.Element | null {
  const svg = agentBrandIconSvg(agentId)
  if (!svg) return null
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full ${className}`}
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
