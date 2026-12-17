/**
 * WorkerTranscriptDrawer —— Worker 完整过程查看抽屉（方案 7.2）。
 *
 * 定位契约：抽屉经 createPortal 挂到 document.body、fixed 定位（与 AgentPopover/
 * WorkbenchDropDown 同模式——面板链路上的 overflow-hidden 会把 absolute 裁剪到
 * 面板宽度内，窄侧边栏（~230px）下 480px 默认宽与拖拽调宽全部失效，transcript 不可读）。
 * 右缘锚定 Agent 面板右缘（`anchor` 由宿主测量传入），宽度向左延伸可覆盖
 * workbench 区域——transient overlay 语义，与 IDE 查看详情抽屉一致。
 *
 * 数据流契约（接入层实现方请遵守）：
 * - `messages` 与主会话 AgentMessage 同构（agent:worker-transcript IPC 返回 + 运行中经
 *   agent:event 的 workerId 事件流增量合并），组件只渲染不拉取。
 * - 运行中的实时性由接入层保证（worker 事件流入 store 切片）；组件内部只做
 *   滚动跟随（用户上翻则不跟随）与 steer 输入提交转发。
 * - `archived`（会话已释放/跨重启冻结）时隐藏全部操作与转向输入，标注"会话已归档"。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import type { AgentApprovalRequest, AgentMessage, PiContentPart } from '../../../types/agent'
import type { AgentTurnFileChanges } from '../../../../../shared/types/agentRuntime'
import type { WorkerRecord } from '../../../../../shared/types/subagent'
import { isWorkerActive, isWorkerAwaitingAnswer } from '../../../../../shared/types/subagent'
import { ApprovalCard } from './ApprovalCard'
import ChangedFilesCard from './ChangedFilesCard'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolGroup } from './ToolGroup'
import { WorkerTypeBadge, formatWorkerStats, workerStatusVisual } from './workerShared'
import { useAppearanceStore } from '../../../store/appearanceStore'

/** 面板锚点：宿主测量面板容器视口位置传入，驱动 fixed 定位。 */
export interface WorkerDrawerAnchor {
  /** 面板容器顶缘视口 y。 */
  top: number
  /** 面板容器高度（抽屉纵向范围与面板一致，归属语义）。 */
  height: number
  /** 视口右缘到面板右缘的距离（fixed 的 right 值）。 */
  rightGap: number
}

export interface WorkerTranscriptDrawerProps {
  worker: WorkerRecord
  /** Worker 会话的完整消息流（与主会话 AgentMessage 同构）。 */
  messages: AgentMessage[]
  /** 面板锚点（见上）。 */
  anchor: WorkerDrawerAnchor
  /** 归档态：只读查看，操作按钮与转向输入全部隐藏。 */
  archived?: boolean
  /** 会话 cwd：read/edit 工具行与 Markdown 文件 chip 的路径解析基准。 */
  cwd?: string
  /** worker 会话的文件变更记录（方案 5.2：按 worker 会话独立聚合，transcript 末尾展示）。 */
  fileChanges?: AgentTurnFileChanges | null
  /** 文件变更 undo/redo 后的记录刷新（直读 worker 会话，不污染父会话切片）。 */
  onRefreshFileChanges?: () => Promise<void> | void
  onClose: () => void
  /** 用户直达转向提交（运行中可用）。 */
  onSteerSubmit?: (workerId: string, message: string) => void
  onAbort?: (workerId: string) => void
  /** 续跑必须携带新 prompt（与卡片续跑契约一致）；提问挂起时 prompt 即用户的回答。 */
  onResume?: (workerId: string, prompt: string) => void
  /**
   * 父会话实例的待审批列表镜像：抽屉（宽于面板时向左覆盖 workbench 区域）会遮住
   * 消息流内审批卡的允许按钮，而抽屉承载转向输入是高频开态——审批必须抽屉内可达。
   * 镜像与主流同源 pendingApprovals：决议经 approval-resolved 广播双边同时消失，
   * 渲染两份不存在双写问题。
   */
  pendingApprovals?: AgentApprovalRequest[]
}

const MIN_WIDTH = 360
const MAX_WIDTH = 860
const DEFAULT_WIDTH = 480
/** 抽屉左侧至少给视口留出的边距，防小窗口下完全遮罩。 */
const VIEWPORT_MARGIN = 24

/** 距底部多少 px 内视为"用户在跟随"，滚动到底策略与主会话一致。 */
const FOLLOW_THRESHOLD_PX = 80

type SimpleBlock =
  | { kind: 'text'; text: string; key: string }
  | { kind: 'thinking'; text: string; running: boolean; key: string }
  | { kind: 'tools'; parts: PiContentPart[]; running: boolean; key: string }

/** 把一条 assistant 消息的 content 分组成渲染块（连续 tool-call 并为一组，与主流水线同哲学）。 */
function groupParts(parts: PiContentPart[], msgId: string, isRunning: boolean): SimpleBlock[] {
  const blocks: SimpleBlock[] = []
  parts.forEach((part, idx) => {
    const key = `${msgId}:${idx}`
    if (part.type === 'reasoning' && part.reasoning?.trim()) {
      blocks.push({ kind: 'thinking', text: part.reasoning, running: isRunning, key })
    } else if (part.type === 'text' && part.text?.trim()) {
      blocks.push({ kind: 'text', text: part.text, key })
    } else if (part.type === 'tool-call') {
      const partRunning = isRunning && part.result === undefined && !part.isError
      const last = blocks[blocks.length - 1]
      if (last && last.kind === 'tools') {
        last.parts.push(part)
        last.running = last.running || partRunning
      } else {
        blocks.push({ kind: 'tools', parts: [part], running: partRunning, key })
      }
    }
  })
  return blocks
}

function extractPlainText(message: AgentMessage): string {
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')
}

export const WorkerTranscriptDrawer = memo(function WorkerTranscriptDrawer({
  worker,
  messages,
  anchor,
  archived = false,
  cwd,
  fileChanges,
  onRefreshFileChanges,
  onClose,
  onSteerSubmit,
  onAbort,
  onResume,
  pendingApprovals
}: WorkerTranscriptDrawerProps): JSX.Element {
  const appTheme = useAppearanceStore((state) => state.resolvedTheme)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const [steerDraft, setSteerDraft] = useState('')
  const [resumeInputOpen, setResumeInputOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const followRef = useRef(true)
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null)

  const visual = workerStatusVisual(worker)
  const active = isWorkerActive(worker)
  const running = worker.status === 'running'
  const awaiting = isWorkerAwaitingAnswer(worker)
  const stats = formatWorkerStats(worker)
  const resumable = !archived && !worker.sessionReleased && !active
  // 宽度上限随视口动态收敛：窗口缩小后重拖/重渲染不溢出左缘。
  const maxWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN))
  const effectiveWidth = Math.min(width, maxWidth)

  // 滚动跟随：用户上翻脱离跟随后不再强制回底，回到底部阈值内恢复跟随。
  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !followRef.current) return
    el.scrollTop = el.scrollHeight
  }, [messages, worker.currentActivity])

  // 打开瞬间定位到底部（worker 切换时重置跟随）
  useEffect(() => {
    followRef.current = true
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [worker.id])

  // 左缘拖拽调宽（向左拖变宽）
  const handleResizeStart = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault()
      dragStateRef.current = { startX: event.clientX, startWidth: width }
      const onMove = (ev: PointerEvent): void => {
        const start = dragStateRef.current
        if (!start) return
        const next = start.startWidth + (start.startX - ev.clientX)
        // 上限随视口收敛：允许拖宽覆盖 workbench 区域，但左侧始终留出边距不完全遮罩。
        const cap = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN))
        setWidth(Math.min(cap, Math.max(MIN_WIDTH, next)))
      }
      const onUp = (): void => {
        dragStateRef.current = null
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [width]
  )

  const submitSteer = useCallback(() => {
    const text = steerDraft.trim()
    if (!text) return
    if (active && onSteerSubmit) {
      onSteerSubmit(worker.id, text)
    } else if (resumable && onResume) {
      onResume(worker.id, text)
      setResumeInputOpen(false)
    } else {
      return
    }
    setSteerDraft('')
  }, [steerDraft, active, resumable, onSteerSubmit, onResume, worker.id])

  const drawer = (
    <div
      className="fixed z-40 flex flex-col bg-app border-l border-slate-200/80 shadow-2xl dark:border-slate-700/60"
      style={{
        width: effectiveWidth,
        top: anchor.top,
        height: anchor.height,
        right: anchor.rightGap
      }}
      role="complementary"
      aria-label="Worker 过程"
    >
      {/* 左缘调宽手柄 */}
      <div
        className="absolute inset-y-0 left-0 w-1 cursor-ew-resize hover:bg-primary-fill/30 active:bg-primary-fill/50 transition-colors"
        onPointerDown={handleResizeStart}
      />

      {/* 顶部信息条 */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-100 dark:border-slate-800 shrink-0">
        <AppIcon
          name={visual.icon}
          size={15}
          className={`${visual.className} ${visual.spin ? 'animate-spin' : ''} shrink-0`}
          title={visual.label}
        />
        <WorkerTypeBadge type={worker.type} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-label font-medium text-text-primary">{worker.description}</div>
          {(stats || worker.model) && (
            <div
              className="text-caption text-text-secondary tabular-nums"
              title={worker.model ? `${worker.model.providerId}/${worker.model.modelId}` : undefined}
            >
              {[worker.model?.modelId, stats].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
        {!archived && running && onAbort && (
          <button
            type="button"
            onClick={() => onAbort(worker.id)}
            className="p-1 rounded-md text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10"
            title="停止"
          >
            <AppIcon name="stop" size={14} />
          </button>
        )}
        {resumable && onResume && (
          <button
            type="button"
            onClick={() => setResumeInputOpen((v) => !v)}
            className="p-1 rounded-md text-text-secondary hover:bg-slate-100 dark:hover:bg-slate-800"
            title="续跑"
          >
            <AppIcon name="refresh" size={14} />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md text-slate-400 hover:bg-slate-100 hover:text-text-secondary dark:hover:bg-slate-800"
          title="关闭"
        >
          <AppIcon name="close" size={15} />
        </button>
      </div>

      {archived && (
        <div className="px-3 py-1.5 text-caption text-text-secondary bg-slate-50 border-b border-slate-100 dark:bg-slate-900/40 dark:border-slate-800 shrink-0">
          会话已归档
        </div>
      )}

      {worker.pendingQuestion && (
        <div className="px-3 py-2 border-b border-blue-100 bg-blue-50/70 dark:border-blue-500/20 dark:bg-blue-500/10 shrink-0">
          <div className="flex items-center gap-1.5 text-caption font-medium text-blue-700 dark:text-blue-300">
            <AppIcon name="help" size={13} />
            等待回答
          </div>
          <div className="mt-1 text-caption text-text-primary whitespace-pre-wrap leading-relaxed">
            {worker.pendingQuestion}
          </div>
        </div>
      )}

      {/* transcript 主体 */}
      <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-3 py-2 min-h-0">
        {messages.length === 0 && (
          <div className="py-8 text-center text-caption text-slate-400">
            {running ? '等待输出…' : '无记录'}
          </div>
        )}
        {messages.map((message) => {
          if (message.role === 'user') {
            return (
              <div key={message.id} className="my-2 flex justify-end">
                <div className="max-w-[88%] px-2.5 py-1.5 rounded-xl bg-primary-fill/10 text-label text-text-primary whitespace-pre-wrap leading-relaxed select-text">
                  {extractPlainText(message)}
                </div>
              </div>
            )
          }
          if (message.role !== 'assistant') return null
          const msgRunning = message.status === 'running'
          return (
            <div key={message.id} className="my-1">
              {groupParts(message.content, message.id, msgRunning).map((block) => {
                if (block.kind === 'thinking') {
                  return <ThinkingBlock key={block.key} thinking={block.text} isRunning={block.running} />
                }
                if (block.kind === 'tools') {
                  return <ToolGroup key={block.key} parts={block.parts} isRunning={block.running} cwd={cwd} />
                }
                return (
                  <div key={block.key} className="w-full text-body select-text">
                    <MarkdownRenderer content={block.text} theme={appTheme} cwd={cwd} isStreaming={msgRunning} />
                  </div>
                )
              })}
            </div>
          )
        })}
        {/* 文件变更（方案 5.2）：按 worker 会话独立聚合，置于 transcript 末尾。
            运行中不可交互（与主会话一致：进行中的快照随时还会变）。 */}
        {fileChanges && fileChanges.files.length > 0 && worker.workerSessionId && cwd && (
          <div className="my-2">
            <ChangedFilesCard
              sessionId={worker.workerSessionId}
              cwd={cwd}
              record={fileChanges}
              interactive={!running}
              onRefreshRecord={onRefreshFileChanges}
            />
          </div>
        )}
      </div>

      {/* 审批镜像区：钉在抽屉底部（转向输入上方）。抽屉覆盖面板时消息流内审批卡
          点不到，这里重复渲染同源请求保证审批链路不被抽屉阻断。 */}
      {pendingApprovals && pendingApprovals.length > 0 && (
        <div className="shrink-0 max-h-[45%] overflow-y-auto px-2 pt-1 border-t border-slate-100 dark:border-slate-800">
          {pendingApprovals.map((req) => (
            <ApprovalCard key={req.requestId} request={req} />
          ))}
        </div>
      )}
      {/* 底部输入：运行中=转向；已终结可续跑且用户点了续跑=续跑 prompt（提问挂起时即作答）。归档隐藏。 */}
      {!archived && ((active && onSteerSubmit !== undefined) || (resumable && onResume !== undefined && resumeInputOpen)) && (
        <div className="shrink-0 border-t border-slate-100 dark:border-slate-800 p-2">
          <div className="flex items-end gap-1.5">
            <textarea
              value={steerDraft}
              onChange={(e) => setSteerDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submitSteer()
                }
              }}
              rows={1}
              placeholder={
                active
                  ? '转向…'
                  : awaiting
                    ? '回答 Worker 的问题…'
                    : '续跑指令…'
              }
              className="flex-1 resize-none px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-label text-text-primary placeholder:text-slate-400 focus:outline-none focus:border-primary/50 dark:border-slate-700 dark:bg-slate-900"
            />
            <button
              type="button"
              onClick={submitSteer}
              disabled={!steerDraft.trim()}
              className="p-1.5 rounded-lg text-primary hover:bg-primary-fill/10 disabled:text-slate-300 disabled:hover:bg-transparent dark:disabled:text-slate-600"
              title={active ? '发送转向' : '发送续跑'}
            >
              <AppIcon name="send" size={15} />
            </button>
          </div>
        </div>
      )}
    </div>
  )

  // portal 挂 body、fixed 定位：面板 overflow-hidden 会把 absolute 裁进面板宽度，
  // 窄侧边栏下抽屉的阅读与调宽全部失效（见文件头定位契约）。
  return createPortal(drawer, document.body)
})
