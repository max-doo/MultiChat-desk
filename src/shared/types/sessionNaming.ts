/**
 * Agent 会话自动命名的配置类型与解析契约。
 *
 * 命名模型配置持久化为 `providerId/modelId` 字符串（与压缩扩展的
 * modelOverride 同一格式），未配置时使用现有的"首条用户消息截断"命名。
 */

export interface SessionNamingConfig {
  /** `providerId/modelId`；null = 未配置，使用截断兜底命名。 */
  modelOverride: string | null
}

export const DEFAULT_SESSION_NAMING_CONFIG: SessionNamingConfig = {
  modelOverride: null
}

export function normalizeSessionNamingConfig(raw: unknown): SessionNamingConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SESSION_NAMING_CONFIG }
  const override = (raw as { modelOverride?: unknown }).modelOverride
  if (typeof override === 'string' && parseModelRef(override)) {
    return { modelOverride: override }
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
  /** 最近一次命名失败的原因（内存态，重启即清）。 */
  lastFailure?: { at: number; reason: string } | null
}

/** 手动测试命名模型的结果。 */
export interface SessionNamingTestResult {
  ok: boolean
  title?: string
  elapsedMs?: number
  error?: string
}