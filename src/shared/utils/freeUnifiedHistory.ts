// 自由工作台统一发送的会话续写判定与轮次归并（纯函数，无副作用）
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 3.2(3) Auto-Append vs Auto-Fork
//
// 这里只承载可脱离 Electron/React 独立断言的判定逻辑；
// 轮询、落盘与 webview 寻址见 src/renderer/src/store/appStore.ts 的 free 监控通道。

import type { ConversationTurn, TurnParticipant } from '../types/history'

/** 发送瞬间对每个参与面板记录的快照（3.2 节快照契约） */
export interface FreeParticipantSnapshot {
  paneId: string
  modelId: string
  displayLabel: string
  webContentsId: number | null
  baseline: string
  /** 发送前已可保存的 canonicalUrl；'' 表示尚无（新窗口刚起步/初始页） */
  canonicalUrl: string
}

export interface FreeContinuationDecision {
  kind: 'append' | 'fork'
  reason:
    | 'no-session' // 当前无活跃 freeSessionId
    | 'explicit-new' // 用户点击开启新对话
    | 'no-last-turn' // 会话没有任何已记录轮次（结构性异常兜底）
    | 'all-deviated' // 复用旧窗口的面板全部偏离上一轮 URL
    | 'switched-to-other' // 某面板被切往另一条明确不同的会话 URL
    | 'same-url' // 至少 1 个面板保持同一 canonicalUrl
    | 'no-url-anchors' // 没有任何 URL 锚点可判（全新窗口群），保守续写
}

/**
 * Auto-Append vs Auto-Fork 判定（3.2(3)）：
 * - forceNew / 无会话 → fork；
 * - 任一「复用旧窗口」面板（发送前有 canonicalUrl）的 URL 与上一轮同 paneId 记录的
 *   sourceUrl 不同 → 视为切往另一对话，fork；
 * - 复用旧窗口面板中无任何一个保持同一 canonicalUrl（全员偏离）→ fork；
 * - 上一轮 sourceUrl 缺失的面板无法比对，宽松按同源处理（首轮 URL 捕获超时/脱钩后的
 *   自然延续），不计入偏离；
 * - 发送前无 canonicalUrl 的面板（新窗口刚起步）不参与偏离判定；
 * - 满足 append 条件（至少 1 面板同源）或无锚点可判 → append。
 */
export function decideFreeContinuation(input: {
  freeSessionId: string | null
  forceNew: boolean
  snapshots: FreeParticipantSnapshot[]
  lastTurnParticipants: TurnParticipant[] | undefined
}): FreeContinuationDecision {
  const { freeSessionId, forceNew, snapshots, lastTurnParticipants } = input
  if (forceNew) return { kind: 'fork', reason: 'explicit-new' }
  if (!freeSessionId) return { kind: 'fork', reason: 'no-session' }
  if (!lastTurnParticipants || lastTurnParticipants.length === 0) {
    return { kind: 'fork', reason: 'no-last-turn' }
  }

  const prevByPane = new Map(lastTurnParticipants.map((p) => [p.paneId, p]))
  let reusedCount = 0
  let hasSameUrl = false
  let hasDeviated = false

  for (const snap of snapshots) {
    if (!snap.canonicalUrl) continue
    reusedCount += 1
    const prev = prevByPane.get(snap.paneId)
    if (!prev) {
      // 本轮新勾选的芯片：从未参与上一轮，其会话内容本就写在自己窗口里，
      // 不构成对主线对话的偏离（文档：中途临时勾选加减 AI 放行）。
      continue
    }
    if (!prev.sourceUrl) {
      // 上一轮未捕获到 URL（首轮捕获超时/detached），无法比对，宽松按同源延续
      hasSameUrl = true
      continue
    }
    if (prev.sourceUrl === snap.canonicalUrl) {
      hasSameUrl = true
    } else {
      hasDeviated = true
    }
  }

  if (reusedCount > 0 && !hasSameUrl) return { kind: 'fork', reason: 'all-deviated' }
  if (hasDeviated) return { kind: 'fork', reason: 'switched-to-other' }
  if (hasSameUrl) return { kind: 'append', reason: 'same-url' }
  // 没有任何可保存 URL 锚点（全部是刚起步的新窗口）：保守续写当前会话
  return { kind: 'append', reason: 'no-url-anchors' }
}

/** 同模型多开的展示名消歧：Claude / Claude #2（仅同名 ≥2 个时才追加序号） */
export function computeFreeDisplayLabels<T extends { paneId: string; baseLabel: string }>(
  entries: T[]
): Map<string, string> {
  const totals = new Map<string, number>()
  for (const entry of entries) {
    totals.set(entry.baseLabel, (totals.get(entry.baseLabel) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  for (const entry of entries) {
    if ((totals.get(entry.baseLabel) ?? 0) > 1) {
      const ordinal = (seen.get(entry.baseLabel) ?? 0) + 1
      seen.set(entry.baseLabel, ordinal)
      out.set(entry.paneId, `${entry.baseLabel} #${ordinal}`)
    } else {
      out.set(entry.paneId, entry.baseLabel)
    }
  }
  return out
}

/**
 * 由按 paneId 采集的回复构建 responses 兼容镜像（modelId 键）。
 * 同模型多开时先到的非空内容占键，保证旧 UI 单模型卡片读取不炸；
 * 完整数据以 responsesByPane 为准。
 */
export function buildResponsesMirror(
  participants: TurnParticipant[],
  responsesByPane: Record<string, string>
): Record<string, string> {
  const mirror: Record<string, string> = {}
  for (const participant of participants) {
    const text = responsesByPane[participant.paneId]
    if (!text || !text.trim()) continue
    if (!(participant.modelId in mirror)) mirror[participant.modelId] = text
  }
  return mirror
}

/**
 * 归并轮次快照：将各 pane 监控状态合成可落盘的 ConversationTurn patch。
 * responses/responsesByPane 只含有内容的 pane；participants 全量携带状态。
 */
export function buildFreeTurnSnapshot(input: {
  turnId: string
  userMessage: string
  timestamp: number
  participants: TurnParticipant[]
  responsesByPane: Record<string, string>
}): ConversationTurn {
  const nonEmpty: Record<string, string> = {}
  for (const [paneId, text] of Object.entries(input.responsesByPane)) {
    if (text && text.trim()) nonEmpty[paneId] = text
  }
  return {
    turnId: input.turnId,
    userMessage: input.userMessage,
    timestamp: input.timestamp,
    participants: input.participants,
    responsesByPane: nonEmpty,
    responses: buildResponsesMirror(input.participants, nonEmpty)
  }
}

/**
 * 在已有轮次上增量合并新的采集内容（节流写盘路径）：
 * - responsesByPane 按键覆盖式并入（空文本不覆盖已有内容）；
 * - participants 按 paneId 归并；
 * - responses 镜像重新按全量派生，保证与 responsesByPane 一致。
 */
export function mergeFreeTurn(
  existing: ConversationTurn,
  patch: ConversationTurn
): ConversationTurn {
  const mergedByPane: Record<string, string> = { ...(existing.responsesByPane ?? {}) }
  for (const [paneId, text] of Object.entries(patch.responsesByPane ?? {})) {
    if (text && text.trim()) mergedByPane[paneId] = text
  }
  const participantMap = new Map((existing.participants ?? []).map((p) => [p.paneId, p]))
  for (const participant of patch.participants ?? []) {
    participantMap.set(participant.paneId, participant)
  }
  const participants = [...participantMap.values()]
  return {
    turnId: existing.turnId,
    userMessage: existing.userMessage || patch.userMessage,
    timestamp: existing.timestamp,
    participants,
    responsesByPane: mergedByPane,
    responses: buildResponsesMirror(participants, mergedByPane)
  }
}
