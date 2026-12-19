/**
 * Agent 工具调用模型审批的配置类型与解析契约。
 *
 * 与命名模型配置同一持久化格式：`modelOverride` 为 `providerId/modelId`。
 * 选择了模型即启用（与命名模型同一交互模型，无独立开关）：自动模式下的灰色
 * 地带审批（规则管线判定为"需人工确认"的非豁免动作）优先交给审批模型判定；
 * 全放行模式下只对人工确认操作提供解释，不参与放行判定；模型调用失败、超时
 * 或输出不合格时回落到现行的人工确认流程。
 */

import { isAgentThinkingLevel, type AgentThinkingLevel } from './agentRuntime'

export interface ModelApprovalConfig {
  /** `providerId/modelId`；null = 未选择模型，功能不生效。 */
  modelOverride: string | null
  /** 审批调用的思考强度；null = 按模型能力自动取（优先 low，其次 off，最后最低档）。
   *  可选档位来自所选模型的 thinkingLevelMap，不做硬编码。 */
  thinkingLevel: AgentThinkingLevel | null
}

export const DEFAULT_MODEL_APPROVAL_CONFIG: ModelApprovalConfig = {
  modelOverride: null,
  thinkingLevel: null
}

export function normalizeModelApprovalConfig(raw: unknown): ModelApprovalConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MODEL_APPROVAL_CONFIG }
  const src = raw as { modelOverride?: unknown; thinkingLevel?: unknown }
  const override =
    typeof src.modelOverride === 'string' && src.modelOverride.includes('/')
      ? src.modelOverride
      : null
  const thinkingLevel = isAgentThinkingLevel(src.thinkingLevel) ? src.thinkingLevel : null
  return { modelOverride: override, thinkingLevel }
}

/** 配置读取时附带的运行期状态（不落盘）。 */
export interface ModelApprovalConfigView extends ModelApprovalConfig {
  /** 当前所选模型实际支持的档位（来自模型元数据；无模型时为空）。 */
  availableThinkingLevels?: AgentThinkingLevel[]
  /** 实际生效的档位（已按模型能力归一）。 */
  effectiveThinkingLevel?: AgentThinkingLevel
  /** 最近一次模型审批调用失败的原因（内存态，重启即清）。 */
  lastFailure?: { at: number; reason: string } | null
}

/** 手动测试审批模型的结果。 */
export interface ModelApprovalTestResult {
  ok: boolean
  verdict?: 'approve' | 'deny' | 'ask'
  reason?: string
  elapsedMs?: number
  error?: string
}
