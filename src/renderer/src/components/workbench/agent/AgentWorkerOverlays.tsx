/**
 * AgentWorkerOverlays —— Agent 面板级 Worker 覆盖层宿主（方案 7.2/7.3 接入点）。
 *
 * 一个 fragment 承载两件东西：
 * - WorkerFleetIndicator：常规流内渲染，挂在 composer 上方（插入点即位置）；
 * - WorkerTranscriptDrawer：portal 挂 body、fixed 定位锚定面板右缘（纵向范围
 *   与面板内容区一致），宽于面板时向左覆盖 workbench 区域——transient overlay
 *   语义。锚点由本组件经 anchorRef 测量面板容器 rect 持续提供（rAF 轮询仅在
 *   抽屉打开期间运行，检测面板拖拽/分栏/窗口变化引起的位置漂移）。
 *
 * 数据全部走实例 store：workers 切片驱动 Fleet 过滤与抽屉记录，
 * useWorkerTranscript 负责 transcript 装配，操作直通 store 动作。
 * 无后台活动且无打开的抽屉时渲染空 fragment，零布局占用。
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { isWorkerActive } from '../../../../../shared/types/subagent'
import { WorkerFleetIndicator } from './WorkerFleetIndicator'
import { WorkerTranscriptDrawer } from './WorkerTranscriptDrawer'
import type { WorkerDrawerAnchor } from './WorkerTranscriptDrawer'
import { useWorkerTranscript } from './useWorkerTranscript'

export const AgentWorkerOverlays = memo(function AgentWorkerOverlays(): JSX.Element {
  const workers = useAgentSessionStore((s) => s.workers)
  const workerDrawerId = useAgentSessionStore((s) => s.workerDrawerId)
  const closeWorkerDrawer = useAgentSessionStore((s) => s.closeWorkerDrawer)
  const openWorkerDrawer = useAgentSessionStore((s) => s.openWorkerDrawer)
  const steerWorker = useAgentSessionStore((s) => s.steerWorker)
  const abortWorker = useAgentSessionStore((s) => s.abortWorker)
  const resumeWorker = useAgentSessionStore((s) => s.resumeWorker)
  const cwd = useAgentSessionStore((s) => s.currentCwd) ?? undefined
  const currentSessionId = useAgentSessionStore((s) => s.currentSessionId)
  const pendingApprovals = useAgentSessionStore((s) => s.pendingApprovals)

  const fleetWorkers = useMemo(
    () =>
      Object.values(workers)
        .filter((w) => w.isBackground && isWorkerActive(w))
        .sort((a, b) => a.startedAt - b.startedAt),
    [workers]
  )

  const drawerWorker = workerDrawerId ? workers[workerDrawerId] : undefined
  const { messages, fileChanges, refreshFileChanges } = useWorkerTranscript(drawerWorker)

  // 零宽锚点：parentElement 即面板内容区容器（flex-1 列），测量其视口 rect。
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const [anchor, setAnchor] = useState<WorkerDrawerAnchor | null>(null)

  // 抽屉打开期间持续测量面板容器位置：分栏拖拽/窗口缩放/面板重排都会改变 rect，
  // 而 ResizeObserver 只覆盖尺寸变化不覆盖位置变化，rAF 轮询是唯一全覆盖手段。
  // getBoundingClientRect 无强制重排成本敏感区外的开销可忽略；值不变时跳过 setState。
  useEffect(() => {
    if (!drawerWorker) return
    let raf = 0
    const measure = (): void => {
      const container = anchorRef.current?.parentElement
      if (container) {
        const rect = container.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          const next: WorkerDrawerAnchor = {
            top: Math.round(rect.top),
            height: Math.round(rect.height),
            rightGap: Math.round(window.innerWidth - rect.right)
          }
          setAnchor((prev) =>
            prev && prev.top === next.top && prev.height === next.height && prev.rightGap === next.rightGap
              ? prev
              : next
          )
        }
      }
      raf = requestAnimationFrame(measure)
    }
    raf = requestAnimationFrame(measure)
    return () => cancelAnimationFrame(raf)
  }, [drawerWorker])

  // 归档判定：会话已释放（终态语义）——操作全隐藏、transcript 只读。
  // sessionReleased 是唯一权威信号；status 终态但会话未释放时仍可续跑。
  const archived = drawerWorker?.sessionReleased === true

  // 审批镜像过滤与 AgentCard.visibleApprovals 同口径：只镜像归属当前会话的请求，
  // 路由兜底广播进来的他会话审批不在抽屉内误显。
  const drawerApprovals = useMemo(
    () =>
      currentSessionId
        ? pendingApprovals.filter(
            (r) =>
              r.sessionId === currentSessionId ||
              (r as unknown as { parentSessionId?: string }).parentSessionId === currentSessionId
          )
        : [],
    [pendingApprovals, currentSessionId]
  )

  return (
    <>
      <span ref={anchorRef} className="hidden" aria-hidden />
      <WorkerFleetIndicator
        workers={fleetWorkers}
        onOpenTranscript={(workerId) => openWorkerDrawer(workerId)}
      />
      {drawerWorker && anchor && (
        <WorkerTranscriptDrawer
          worker={drawerWorker}
          messages={messages}
          anchor={anchor}
          archived={archived}
          cwd={cwd}
          fileChanges={fileChanges}
          onRefreshFileChanges={refreshFileChanges}
          pendingApprovals={drawerApprovals}
          onClose={closeWorkerDrawer}
          onSteerSubmit={(workerId, message) => {
            void steerWorker(workerId, message)
          }}
          onAbort={(workerId) => {
            void abortWorker(workerId)
          }}
          onResume={(workerId, prompt) => {
            void resumeWorker(workerId, prompt)
          }}
        />
      )}
    </>
  )
})
