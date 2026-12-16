/**
 * Agent 会话自动命名的配置类型与解析契约。
 *
 * 命名模型配置持久化为 `providerId/modelId` 字符串（与压缩扩展的
 * modelOverride 同一格式），未配置时使用现有的"首条用户消息截断"命名。
 */

import { isAgentThinkingLevel, type AgentThinkingLevel } from './agentRuntime'

export interface SessionNamingConfig {
  /** `providerId/modelId`；null = 未配置，使用截断兜底命名。 */
  modelOverride: string | null
  /** 命名调用的思考强度；null = 按模型能力自动取（命名任务默认 off）。
   *  可选档位来自所选模型的 thinkingLevelMap，不做硬编码。 */
  thinkingLevel: AgentThinkingLevel | null
}

export const DEFAULT_SESSION_NAMING_CONFIG: SessionNamingConfig = {
  modelOverride: null,
  thinkingLevel: null
}

export function normalizeSessionNamingConfig(raw: unknown): SessionNamingConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SESSION_NAMING_CONFIG }
  const src = raw as { modelOverride?: unknown; thinkingLevel?: unknown }
  const override = src.modelOverride
  const thinkingLevel = isAgentThinkingLevel(src.thinkingLevel) ? src.thinkingLevel : null
  if (typeof override === 'string' && parseModelRef(override)) {
    return { modelOverride: override, thinkingLevel }
  }
  return { ...DEFAULT_SESSION_NAMING_CONFIG }
}

/** 解析 `providerId/modelId`，非法输入返回 null。modelId 允许包含 `/`（如 openrouter 路径）。 */
export function parseModelRef(ref: string): { providerId: string; modelId: string } | null {
  const idx = ref.indexOf('/')
  if (idx <= 0 || idx === ref.length - 1) return null
  return { providerId: ref.slice(0, idx), modelId: ref.slice(idx + 1) }
}

/** 命名配置读取时附带的运行期状态（不落盘）。 */
export interface SessionNamingConfigView extends SessionNamingConfig {
  /** 所选命名模型当前是否能从运行时模型目录解析。 */
  modelAvailable?: boolean
  /** 当前所选模型实际支持的档位（来自模型元数据；无模型时为空）。 */
  availableThinkingLevels?: AgentThinkingLevel[]
  /** 实际生效的档位（已按模型能力归一）。 */
  effectiveThinkingLevel?: AgentThinkingLevel
  /** 最近一次命名失败的原因（内存态，重启即清）。 */
  lastFailure?: { at: number; reason: string } | null
}

/** 批量补齐未命名 Agent 会话的结果统计。 */
export interface SessionNamingBatchResult {
  total: number
  renamed: number
  skipped: number
  failed: number
}

/** 手动测试命名模型的结果。 */
export interface SessionNamingTestResult {
  ok: boolean
  title?: string
  elapsedMs?: number
  error?: string
}
