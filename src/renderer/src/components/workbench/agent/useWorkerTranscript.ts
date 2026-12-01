/**
 * useWorkerTranscript —— Worker 过程查看的数据装配层。
 *
 * 策略（方案 7.2 的落地取舍）：
 * - 打开时先经 `agent:worker-transcript` 拉一次全量（pi 原始消息数组），
 *   用与主会话恢复管线同一实现 convertPiMessages 归一化为 AgentMessage 序列——
 *   toolResult 注入、stopReason 还原、turn 耗时回填口径一致；
 * - 运行中的实时性：不在渲染层重建流式事件状态机（重复实现且易漂移），
 *   而是订阅两个廉价触发源做节流重取——
 *   ① workerLiveEvents[workerId] 长度增长（事件到达即有新内容）；
 *   ② WorkerRecord 对象身份变化（worker-changed 心跳/完成广播，约 1s 粒度，
 *      覆盖事件流遗漏与终态冲刺）；
 *   重取节流 500ms（trailing 合并），drawer 场景足够顺滑且开销有界；
 * - 归档/终态 worker 记录不再变化，自然退化为纯单次 fetch 路径。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentMessage } from '../../../types/agent'
import type { AgentTurnFileChanges } from '../../../../../shared/types/agentRuntime'
import type { WorkerRecord } from '../../../../../shared/types/subagent'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { convertPiMessages } from './piMessageConvert'
import type { PiRawMessage } from './piMessageConvert'

const REFETCH_THROTTLE_MS = 500

export function useWorkerTranscript(worker: WorkerRecord | undefined): {
  messages: AgentMessage[]
  loading: boolean
  /** worker 会话的文件变更记录（方案 5.2）；无 workerSessionId 或未产生变更时为 null。 */
  fileChanges: AgentTurnFileChanges | null
  /** 直读 worker 会话刷新记录（ChangedFilesCard undo/redo 后的专用通道，不写父会话切片）。 */
  refreshFileChanges: () => Promise<void>
} {
  const workerId = worker?.id ?? null
  const workerSessionId = worker?.workerSessionId ?? null
  const liveEventCount = useAgentSessionStore((s) =>
    workerId ? (s.workerLiveEvents[workerId]?.length ?? 0) : 0
  )
  const fetchWorkerTranscript = useAgentSessionStore((s) => s.fetchWorkerTranscript)
  const [messages, setMessages] = useState<AgentMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [fileChanges, setFileChanges] = useState<AgentTurnFileChanges | null>(null)

  // 转换时刻的最新运行态（status 决定未决 tool-call 是否还原为 running）。
  const runningRef = useRef(false)
  runningRef.current = worker?.status === 'running'

  const lastFetchAtRef = useRef(0)
  const trailingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const generationRef = useRef(0)

  const doFetch = useCallback(async () => {
    if (!workerId) return
    const generation = generationRef.current
    lastFetchAtRef.current = Date.now()
    // transcript 与文件变更同帧拉取：两者都随节流重取更新，
    // undo/redo 后的即时刷新走 refreshFileChanges 直读通道。
    const [raw, changes] = await Promise.all([
      fetchWorkerTranscript(workerId),
      fetchWorkerFileChanges(workerSessionId)
    ])
    // worker 切换/抽屉关闭后的迟到响应直接丢弃，防串台。
    if (generation !== generationRef.current) return
    if (raw) {
      const converted = convertPiMessages(raw as PiRawMessage[], runningRef.current)
      setMessages(converted)
    }
    setFileChanges(changes)
  }, [workerId, workerSessionId, fetchWorkerTranscript])

  const refreshFileChanges = useCallback(async (): Promise<void> => {
    const changes = await fetchWorkerFileChanges(workerSessionId)
    setFileChanges(changes)
  }, [workerSessionId])

  const scheduleFetch = useCallback(() => {
    const elapsed = Date.now() - lastFetchAtRef.current
    if (elapsed >= REFETCH_THROTTLE_MS) {
      void doFetch()
      return
    }
    if (trailingTimerRef.current !== null) return
    trailingTimerRef.current = setTimeout(() => {
      trailingTimerRef.current = null
      void doFetch()
    }, REFETCH_THROTTLE_MS - elapsed)
  }, [doFetch])

  // worker 切换：重置本地快照并立即全量拉取。
  useEffect(() => {
    generationRef.current += 1
    setMessages([])
    setFileChanges(null)
    if (!workerId) {
      setLoading(false)
      return
    }
    setLoading(true)
    void doFetch().finally(() => {
      setLoading(false)
    })
    return () => {
      if (trailingTimerRef.current !== null) {
        clearTimeout(trailingTimerRef.current)
        trailingTimerRef.current = null
      }
    }
  }, [workerId, doFetch])

  // 实时触发源 ①：事件流长度增长。
  useEffect(() => {
    if (workerId && liveEventCount > 0) scheduleFetch()
  }, [workerId, liveEventCount, scheduleFetch])

  // 实时触发源 ②：WorkerRecord 身份变化（心跳/完成广播）。
  const recordRef = useRef<WorkerRecord | undefined>(undefined)
  useEffect(() => {
    if (!worker || worker === recordRef.current) return
    const first = recordRef.current === undefined
    recordRef.current = worker
    // 首帧已由全量拉取覆盖，跳过一次重复拉取。
    if (!first) scheduleFetch()
  }, [worker, scheduleFetch])

  return { messages, loading, fileChanges, refreshFileChanges }
}

/** 直读 worker 会话的文件变更记录；workerSessionId 缺失/无记录/IPC 失败均归一为 null。 */
async function fetchWorkerFileChanges(workerSessionId: string | null): Promise<AgentTurnFileChanges | null> {
  if (!workerSessionId) return null
  try {
    const res = await window.api.agentGetFileChanges(workerSessionId)
    return res.success ? (res.data ?? null) : null
  } catch {
    return null
  }
}
