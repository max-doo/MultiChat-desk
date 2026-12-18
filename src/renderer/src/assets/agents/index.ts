/**
 * 终端 Agent 启动器的品牌图标。
 * - codex.svg：OpenAI Codex 图标（lobehub/lobe-icons `codex-color.svg`，24 网格）
 * - claude-code.svg：Anthropic Claude Code 的 Claude 星芒标（claude.com/icon.svg，
 *   与 code.claude.com 官方 favicon 同源；采用 lobe-icons 的 24 网格版本）
 * - pi.svg：Pi Coding Agent 官方标志（https://pi.dev/logo-auto.svg，仅收紧 viewBox 留白）
 * - antigravity.svg：Google Antigravity 官方全彩图标
 *   （https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg，
 *   仅收紧 viewBox 留白）
 * - opencode.svg：OpenCode 官方标志（anomalyco/opencode `packages/identity/mark.svg`，
 *   收紧 viewBox 留白以适配终端菜单的 15px 图标）
 */
import codex from './codex.svg?raw'
import claudeCode from './claude-code.svg?raw'
import pi from './pi.svg?raw'
import antigravity from './antigravity.svg?raw'
import opencode from './opencode.svg?raw'

const AGENT_BRAND_ICON_SVGS: Record<string, string> = {
  codex,
  claude: claudeCode,
  pi,
  antigravity,
  opencode
}

export function agentBrandIconSvg(agentId: string): string | undefined {
  return AGENT_BRAND_ICON_SVGS[agentId]
}
