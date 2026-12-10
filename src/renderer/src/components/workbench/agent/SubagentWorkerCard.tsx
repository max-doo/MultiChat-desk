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
import { memo, useCallback, useMemo } from 'react'
import type { PiContentPart } from '../../../types/agent'
import type { WorkerRecord, WorkerType } from '../../../../../shared/types/subagent'
import { useAgentSessionStore, useAgentSessionApi } from '../../../store/agentSessionStore'
import { WorkerCard } from './WorkerCard'

const KNOWN_TYPES = new Set<WorkerType>(['scout', 'worker', 'reviewer', 'oracle', 'general'])

export function extractWorkerIdFromResult(result: unknown): string | undefined {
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

export function extractResultText(result: unknown): string | undefined {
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

export function parseArgs(args: PiContentPart['args']): { workerType: WorkerType; description: string; background: boolean } {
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
export function synthesizeRecord(part: PiContentPart, workerId: string, isRunning: boolean): WorkerRecord {
  const { workerType, description, background } = parseArgs(part.args)
  const resultText = extractResultText(part.result)
  const finished = part.result !== undefined
  // details.model 由主进程在结果落地时嵌入（派发后派发的新 Worker 才有）；
  // 该通道是跨重启冻结卡片恢复模型展示的唯一事实源，缺失时安静省略。
  const details = (part.result as { details?: unknown } | undefined)?.details
  const rawModel = details && typeof details === 'object' ? (details as { model?: unknown }).model : undefined
  const model =
    rawModel && typeof rawModel === 'object' && typeof (rawModel as { modelId?: unknown }).modelId === 'string'
      ? {
          providerId: String((rawModel as { providerId?: unknown }).providerId ?? ''),
          modelId: (rawModel as { modelId: string }).modelId,
          ...(typeof (rawModel as { name?: unknown }).name === 'string'
            ? { name: (rawModel as { name: string }).name }
            : {})
        }
      : undefined
  // 统计字段的同一持久化通道：toolUses/tokensTotal/durationMs 从首版 details 就存在
  // （存量数据即可恢复），turns/maxTurns 是后补字段（缺失时该段安静省略）。
  // tokensTotal 全部计入 input——统计串只展示三者之和，构成拆分不清不影响显示。
  const detailNumber = (key: string): number | undefined => {
    if (!details || typeof details !== 'object') return undefined
    const value = (details as Record<string, unknown>)[key]
    return typeof value === 'number' && value > 0 ? value : undefined
  }
  const toolUses = detailNumber('toolUses') ?? 0
  const tokensTotal = detailNumber('tokensTotal') ?? 0
  const durationMs = detailNumber('durationMs')
  const turns = detailNumber('turns')
  const maxTurns = detailNumber('maxTurns')
  const turnBudget =
    turns !== undefined
      ? { used: turns, ...(maxTurns !== undefined ? { maxTurns } : {}), phase: 'within' as const }
      : undefined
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
    usage: { input: tokensTotal, output: 0, cacheWrite: 0, toolUses, compactionCount: 0 },
    turnBudget,
    result: finished ? resultText : undefined,
    updates: [],
    startedAt: 0,
    completedAt: finished ? 0 : undefined,
    consumed: true,
    sessionReleased: true,
    model,
    durationMs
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
  const resultWorkerId = useMemo(() => extractWorkerIdFromResult(part.result), [part.result])

  // 精确订阅单条记录：避免其他 Worker 心跳导致本卡片失效重渲染。
  const liveRecord = useAgentSessionStore(
    useCallback(
      (s) => {
        if (part.toolCallId) {
          for (const record of Object.values(s.workers)) {
            if (record.toolCallId === part.toolCallId) return record
          }
        }
        if (resultWorkerId && s.workers[resultWorkerId]) return s.workers[resultWorkerId]
        return undefined
      },
      [part.toolCallId, resultWorkerId]
    )
  )

  const handleViewTranscript = useCallback((id: string) => {
    store.getState().openWorkerDrawer(id)
  }, [store])

  const handleSteer = useCallback((id: string) => {
    store.getState().openWorkerDrawer(id)
  }, [store])

  const handleAbort = useCallback((id: string) => {
    void store.getState().abortWorker(id)
  }, [store])

  const handleResume = useCallback((id: string, prompt: string) => {
    void store.getState().resumeWorker(id, prompt)
  }, [store])

  const fallbackId = resultWorkerId ?? liveRecord?.id ?? part.toolCallId ?? 'wk-unknown'
  const frozenRecord = useMemo(
    () => (liveRecord ? undefined : synthesizeRecord(part, fallbackId, isRunning)),
    [liveRecord, part, fallbackId, isRunning]
  )

  if (liveRecord) {
    return (
      <WorkerCard
        worker={liveRecord}
        cwd={cwd}
        onViewTranscript={handleViewTranscript}
        onSteer={handleSteer}
        onAbort={handleAbort}
        onResume={handleResume}
      />
    )
  }

  // 实时记录未到达/已清空：冻结态静态卡片（结果文本内嵌可展开，查看过程不可用）
  return <WorkerCard worker={frozenRecord!} frozen cwd={cwd} />
})
