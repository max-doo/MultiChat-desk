/**
 * SubagentWorkerCard —— 父会话消息流中 `subagent` 工具 part 的渲染桥接。
 *
 * 数据接线（workerId 关联方案，三级回退）：
 * 1. `record.toolCallId === part.toolCallId`：worker-changed 广播中的记录携带
 *    派发它的工具调用 id，是运行中（结果未回）阶段的唯一实时关联路径；
 * 2. `part.result.details.workerId`：工具结果 details 里内核嵌入的 workerId
 *    （前台/后台结果均有），完成态与跨重启冻结态的主键；
 * 3. 结果文本正则 `Worker ID: (wk-xxx)`：details 被裁剪/旧数据兜底。
 * 全部失败时退化为静态卡片（类型+描述从 args 提取，仅展示工具结果文本）。
 *
 * 实时记录到达前用 part.args 合成占位 WorkerRecord（running 态），保证卡片
 * 从工具调用出现的第一帧就以 WorkerCard 形态存在，而不是先通用工具行后跳变。
 */
import { memo, useMemo } from 'react'
import type { PiContentPart } from '../../../types/agent'
import type { WorkerRecord, WorkerType } from '../../../../../shared/types/subagent'
import { useAgentSessionStore, useAgentSessionApi } from '../../../store/agentSessionStore'
import { WorkerCard } from './WorkerCard'

const KNOWN_TYPES = new Set<WorkerType>(['scout', 'worker', 'reviewer', 'oracle', 'general'])

function extractWorkerIdFromResult(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const details = (result as { details?: unknown }).details
  if (details && typeof details === 'object') {
    const id = (details as { workerId?: unknown }).workerId
    if (typeof id === 'string' && id) return id
  }
  // 文本兜底：后台启动确认含 "Worker ID: wk-xxxxxxxx"
  const content = (result as { content?: unknown }).content
  const texts: string[] = []
  if (Array.isArray(content)) {
    for (const item of content) {
      if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
        texts.push((item as { text: string }).text)
      }
    }
  } else if (typeof content === 'string') {
    texts.push(content)
  }
  for (const text of texts) {
    const match = /Worker ID:\s*(wk-[A-Za-z0-9]+)/.exec(text)
    if (match) return match[1]
  }
  return undefined
}

function extractResultText(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const content = (result as { content?: unknown }).content
  if (Array.isArray(content)) {
    const text = content
      .map((item) => (item && typeof item === 'object' ? ((item as { text?: unknown }).text as string | undefined) : undefined))
      .filter((t): t is string => typeof t === 'string')
      .join('\n')
    return text || undefined
  }
  return typeof content === 'string' ? content : undefined
}

function parseArgs(args: PiContentPart['args']): { workerType: WorkerType; description: string; background: boolean } {
  const obj = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  const rawType = typeof obj.worker_type === 'string' ? obj.worker_type : 'general'
  const workerType = (KNOWN_TYPES as Set<string>).has(rawType) ? (rawType as WorkerType) : 'general'
  const prompt = typeof obj.prompt === 'string' ? obj.prompt : ''
  const description =
    (typeof obj.description === 'string' && obj.description.trim()) ||
    prompt.replace(/\s+/g, ' ').trim().slice(0, 48) ||
    '子任务'
  return { workerType, description, background: obj.run_in_background === true }
}

/** 从 part 合成占位/冻结态 WorkerRecord（实时记录缺失时的兜底渲染）。 */
function synthesizeRecord(part: PiContentPart, workerId: string, isRunning: boolean): WorkerRecord {
  const { workerType, description, background } = parseArgs(part.args)
  const resultText = extractResultText(part.result)
  const finished = part.result !== undefined
  // 无结果时的状态推断：父会话仍在跑则渲染运行中（占位，等 worker-changed 到达）；
  // 父会话已停而记录缺失意味着 worker 已随进程消亡（跨重启/父会话销毁），
  // 呈 aborted 而非 queued——"排队中"会误导用户以为它还会启动。
  const status = part.isError
    ? 'error'
    : finished
      ? 'completed'
      : isRunning
        ? 'running'
        : 'aborted'
  return {
    id: workerId,
    type: workerType,
    description,
    parentSessionId: '',
    status,
    isBackground: background,
    usage: { input: 0, output: 0, cacheWrite: 0, toolUses: 0, compactionCount: 0 },
    result: finished ? resultText : undefined,
    updates: [],
    startedAt: 0,
    completedAt: finished ? 0 : undefined,
    consumed: true,
    sessionReleased: true
  }
}

export interface SubagentWorkerCardProps {
  part: PiContentPart
  isRunning?: boolean
  cwd?: string
}

export const SubagentWorkerCard = memo(function SubagentWorkerCard({
  part,
  isRunning = false,
  cwd
}: SubagentWorkerCardProps): JSX.Element {
  const store = useAgentSessionApi()
  const workers = useAgentSessionStore((s) => s.workers)

  const resultWorkerId = useMemo(() => extractWorkerIdFromResult(part.result), [part.result])

  const liveRecord = useMemo(() => {
    // 主键 1：toolCallId 匹配（运行中阶段唯一实时路径）
    if (part.toolCallId) {
      for (const record of Object.values(workers)) {
        if (record.toolCallId === part.toolCallId) return record
      }
    }
    // 主键 2/3：结果中的 workerId
    if (resultWorkerId && workers[resultWorkerId]) return workers[resultWorkerId]
    return undefined
  }, [workers, part.toolCallId, resultWorkerId])

  const fallbackId = resultWorkerId ?? liveRecord?.id ?? part.toolCallId ?? 'wk-unknown'

  if (liveRecord) {
    return (
      <WorkerCard
        worker={liveRecord}
        cwd={cwd}
        onViewTranscript={(id) => store.getState().openWorkerDrawer(id)}
        onSteer={(id) => store.getState().openWorkerDrawer(id)}
        onAbort={(id) => {
          void store.getState().abortWorker(id)
        }}
        onResume={(id, prompt) => {
          void store.getState().resumeWorker(id, prompt)
        }}
      />
    )
  }

  // 实时记录未到达/已清空：冻结态静态卡片（结果文本内嵌可展开，查看过程不可用）
  const frozenRecord = synthesizeRecord(part, fallbackId, isRunning)
  return <WorkerCard worker={frozenRecord} frozen cwd={cwd} />
})
