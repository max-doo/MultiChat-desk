import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { useAppearanceStore } from '../../../store/appearanceStore'
import { AppIcon } from '../../icons/AppIcon'
import { AgentPopover } from './AgentPopover'
import { ToolGroup } from './ToolGroup'
import { SubagentWorkerGroup } from './SubagentWorkerGroup'
import { ApprovalCard } from './ApprovalCard'
import { ThinkingBlock } from './ThinkingBlock'
import ChangedFilesCard from './ChangedFilesCard'
import { MarkdownRenderer } from './MarkdownRenderer'
import { isQuotaOrRateLimitError } from './piMessageConvert'
import { WorkPhaseBlock } from './WorkPhaseBlock'
import { InlineMentionText } from './AttachmentChips'
import type { AgentApprovalRequest, AgentMessage, AgentQueuedMessage, PiContentPart } from '../../../types/agent'
import type { AgentForkOrigin, AgentTurnFileChanges } from '../../../../../shared/types/agentRuntime'
import {
  computeRenderItems,
  describeActivity,
  formatDuration,
  formatMessageTime,
  groupContentParts
} from './agentRenderUtils'

interface AgentUserMessageItemProps {
  message: AgentMessage
  cwd?: string
  canRewind: boolean
  isCopied: boolean
  onCopy: (key: string, text: string) => void
  onRewindClick: () => void
  onPreviewImage: (messageId: string, imageIndex: number) => void
}

// 用户气泡折叠策略（对齐主流 Agent 产品：Claude/ChatGPT 均为默认折叠+手动展开）：
// 按渲染高度而非行数判断——引号/链接/mention 芯片换行宽度不定，行数不可靠。
// 正文 14px × 1.6 行高 ≈ 22.4px/行：>8 行（180px）折叠；折叠后预览 5 行（112px）。
// 展开分两层：中等长度全量展示；极端超长粘贴（>480px，约 21 行）封顶为内嵌滚动，
// 否则一条消息能占满多个视口，聊天流彻底无法浏览。滚轮到底后自然链到外层聊天流。
const USER_BUBBLE_COLLAPSE_THRESHOLD_PX = 180
const USER_BUBBLE_COLLAPSED_HEIGHT_PX = 112
const USER_BUBBLE_EXPANDED_MAX_HEIGHT_PX = 480
const USER_BUBBLE_EXPANDED_PADDING_BOTTOM_PX = 22

const AgentUserMessageItem = memo(function AgentUserMessageItem({
  message,
  cwd,
  canRewind,
  isCopied,
  onCopy,
  onRewindClick,
  onPreviewImage
}: AgentUserMessageItemProps): JSX.Element {
  const userText = useMemo(
    () =>
      message.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join(''),
    [message.content]
  )
  const userImages = useMemo(
    () => message.content.filter((c) => c.type === 'image' && Boolean(c.data)),
    [message.content]
  )

  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const [collapsible, setCollapsible] = useState(false)
  const [capScroll, setCapScroll] = useState(false)
  const [expanded, setExpanded] = useState(false)

  // 观察未裁剪内层内容高度，宽度变化引起重排时也会重新评估是否需要折叠。
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const measure = (): void => {
      const h = el.offsetHeight
      setCollapsible(h > USER_BUBBLE_COLLAPSE_THRESHOLD_PX)
      setCapScroll(h > USER_BUBBLE_EXPANDED_MAX_HEIGHT_PX)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const isClipped = collapsible && !expanded
  const scrollable = expanded && capScroll

  // 收起时把内嵌滚动位置归零：overflow 从 auto 切回 hidden 后浏览器仍保留
  // scrollTop，裁剪后的气泡会继续停留在展开时滚到的位置，而不是回到开头。
  useLayoutEffect(() => {
    if (isClipped && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0
    }
  }, [isClipped])

  return (
    <div className="group my-1">
      {userImages.length > 0 && (
        <div data-agent-history-images="true" className="mb-1 flex flex-wrap justify-end gap-1.5">
          {userImages.map((img, i) => (
            <button
              key={i}
              type="button"
              onClick={() => onPreviewImage(message.id, i)}
              className="group/hist-img relative overflow-hidden rounded-lg border border-slate-200/70 shadow-sm transition-transform hover:scale-[1.02] cursor-zoom-in dark:border-white/10"
              title="点击查看大图"
              aria-label="查看大图"
            >
              <img
                src={img.data ?? ''}
                alt=""
                draggable={false}
                className="max-h-32 max-w-[220px] object-cover"
              />
            </button>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <div
          className="relative max-w-[85%] rounded-2xl rounded-tr-sm bg-primary-fill text-white text-body leading-relaxed shadow-sm"
        >
          <div
            ref={scrollContainerRef}
            className={`px-4 py-2.5 rounded-2xl rounded-tr-sm break-words whitespace-pre-wrap select-text ${
              isClipped ? 'overflow-hidden' : scrollable ? 'overflow-y-auto overflow-x-hidden' : ''
            }`}
            style={
              isClipped
                ? { maxHeight: USER_BUBBLE_COLLAPSED_HEIGHT_PX }
                : scrollable
                  ? { maxHeight: USER_BUBBLE_EXPANDED_MAX_HEIGHT_PX }
                  : undefined
            }
          >
            <div
              ref={contentRef}
              style={collapsible ? { paddingBottom: USER_BUBBLE_EXPANDED_PADDING_BOTTOM_PX } : undefined}
            >
              <InlineMentionText text={userText} cwd={cwd} />
            </div>
          </div>
          {isClipped && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 rounded-b-2xl bg-gradient-to-t from-primary to-transparent"
            />
          )}
          {collapsible && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? '收起' : '展开'}
              aria-expanded={expanded}
              className="absolute bottom-1 left-1/2 flex h-4 w-8 -translate-x-1/2 items-center justify-center rounded-full bg-white/15 text-white/80 transition-colors hover:bg-white/30 hover:text-white"
            >
              <AppIcon
                name="expand_more"
                size={14}
                className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
              />
            </button>
          )}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-end gap-0.5 pr-1 opacity-0 transition-opacity group-hover:opacity-100">
        {canRewind && (
          <button
            type="button"
            onClick={onRewindClick}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary dark:hover:bg-white/10"
            title="编辑并撤回此条消息"
          >
            <AppIcon name="undo" size={16} />
            <span>编辑</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onCopy(message.id, userText)}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary dark:hover:bg-white/10"
          title="复制消息内容"
        >
          <AppIcon name="content_copy" size={16} />
          <span>{isCopied ? '已复制' : '复制'}</span>
        </button>
      </div>
    </div>
  )
})

interface AgentQueuedMessageItemProps {
  bubbleKey: string
  item: AgentQueuedMessage
  kind: 'steer' | 'followUp' | 'pending'
  index: number
  cwd?: string
  isCancelling: boolean
  onCancel?: (kind: 'steer' | 'followUp', index: number) => void
  onPreviewImage: (bubbleKey: string, imageIndex: number) => void
}

const AgentQueuedMessageItem = memo(function AgentQueuedMessageItem({
  bubbleKey,
  item,
  kind,
  index,
  cwd,
  isCancelling,
  onCancel,
  onPreviewImage
}: AgentQueuedMessageItemProps): JSX.Element {
  const images = item.images ?? []
  const statusLabel =
    kind === 'steer'
      ? '将在下回合插入'
      : kind === 'followUp'
        ? '当前任务结束后发送'
        : '发送中'

  return (
    <div className="my-1" data-queued-bubble={kind}>
      {images.length > 0 && (
        <div data-agent-history-images="true" className="mb-1 flex flex-wrap justify-end gap-1.5">
          {images.map((img, i) => (
            <button
              key={i}
              type="button"
              onClick={() => onPreviewImage(bubbleKey, i)}
              className="group/hist-img relative overflow-hidden rounded-lg border border-primary/25 shadow-sm transition-transform hover:scale-[1.02] cursor-zoom-in dark:border-primary/30"
              title="点击查看大图"
              aria-label="查看大图"
            >
              <img
                src={img.dataUrl}
                alt=""
                draggable={false}
                className="max-h-32 max-w-[220px] object-cover opacity-90"
              />
            </button>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <div className="relative max-w-[85%] rounded-2xl rounded-tr-sm border border-dashed border-primary/45 bg-primary-fill/10 px-4 py-2.5 text-body leading-relaxed text-text-primary break-words whitespace-pre-wrap select-text dark:border-primary/40 dark:bg-primary-fill/15 dark:text-neutral-100">
          {item.text ? <InlineMentionText text={item.text} cwd={cwd} tone="subtle" /> : null}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-end gap-2 pr-1">
        <span className="inline-flex items-center gap-1 text-caption text-text-secondary dark:text-neutral-400 select-none">
          <AppIcon
            name={kind === 'pending' ? 'progress_activity' : 'schedule'}
            size={12}
            className={`shrink-0 ${kind === 'pending' ? 'animate-spin' : ''}`}
          />
          <span>{statusLabel}</span>
        </span>
        {kind !== 'pending' && onCancel && (
          <button
            type="button"
            disabled={isCancelling}
            onClick={() => onCancel(kind, index)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-medium text-text-secondary transition-colors hover:bg-neutral-100 hover:text-text-primary disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100"
            title="撤回并放回输入框编辑"
          >
            <AppIcon name="undo" size={12} />
            <span>撤回</span>
          </button>
        )}
      </div>
    </div>
  )
})

interface AgentWorkGroupItemProps {
  msgs: AgentMessage[]
  sessionId: string | null
  cwd: string | null
  isGroupRunning: boolean
  isLatestGroup: boolean
  isTurnFinal: boolean
  turnFileChanges: AgentTurnFileChanges | null
  isCopied: boolean
  isForkMenuOpen: boolean
  isForking: boolean
  onCopy: (key: string, text: string) => void
  onToggleForkMenu: (msgId: string) => void
  onCloseForkMenu: () => void
  onConfirmFork: () => Promise<void>
}

function areWorkGroupPropsEqual(
  prev: AgentWorkGroupItemProps,
  next: AgentWorkGroupItemProps
): boolean {
  if (
    prev.sessionId !== next.sessionId ||
    prev.cwd !== next.cwd ||
    prev.isGroupRunning !== next.isGroupRunning ||
    prev.isLatestGroup !== next.isLatestGroup ||
    prev.isTurnFinal !== next.isTurnFinal ||
    prev.turnFileChanges !== next.turnFileChanges ||
    prev.isCopied !== next.isCopied ||
    prev.isForkMenuOpen !== next.isForkMenuOpen ||
    prev.isForking !== next.isForking ||
    prev.onCopy !== next.onCopy ||
    prev.onToggleForkMenu !== next.onToggleForkMenu ||
    prev.onCloseForkMenu !== next.onCloseForkMenu ||
    prev.onConfirmFork !== next.onConfirmFork
  ) {
    return false
  }
  if (prev.msgs.length !== next.msgs.length) return false
  for (let i = 0; i < prev.msgs.length; i++) {
    if (prev.msgs[i] !== next.msgs[i]) return false
  }
  return true
}

const AgentWorkGroupItem = memo(function AgentWorkGroupItem({
  msgs: groupMsgs,
  sessionId,
  cwd,
  isGroupRunning,
  isLatestGroup,
  isTurnFinal,
  turnFileChanges,
  isCopied,
  isForkMenuOpen,
  isForking,
  onCopy,
  onToggleForkMenu,
  onCloseForkMenu,
  onConfirmFork
}: AgentWorkGroupItemProps): JSX.Element {
  const appTheme = useAppearanceStore((state) => state.resolvedTheme)
  const finalMsg = groupMsgs[groupMsgs.length - 1]
  // Session-level running state gates the file revert/redo buttons: writing
  // files while the agent is mid-turn could overwrite in-flight edits.
  const sessionIsRunning = useAgentSessionStore((s) => s.isRunning)
  const isCompacting = useAgentSessionStore((s) => s.isCompacting)
  const retryState = useAgentSessionStore((s) =>
    isLatestGroup && sessionId ? s.retryingBySession[sessionId] : undefined
  )
  const needsModelBanner = isLatestGroup && (finalMsg.status === 'aborted' || finalMsg.status === 'error')
  const currentModelLabel = useAgentSessionStore((s) => {
    if (!needsModelBanner) return ''
    return (
      s.sessionStatus?.active?.modelName ||
      s.snapshot?.providers
        ?.find((p) => p.id === s.activeProvider)
        ?.models.find((m) => m.id === s.activeModel)?.name ||
      s.activeModel ||
      '当前模型'
    )
  })
  const currentModelKey = useAgentSessionStore((s) => {
    if (!needsModelBanner) return ''
    return s.activeProvider && s.activeModel ? `${s.activeProvider}:${s.activeModel}` : s.activeModel || ''
  })
  const continueTask = useAgentSessionStore((s) => s.continueTask)
  const requestOpenModelPicker = useAgentSessionStore((s) => s.requestOpenModelPicker)

  const errorModelKey =
    finalMsg.provider && finalMsg.model
      ? `${finalMsg.provider}:${finalMsg.model}`
      : finalMsg.model || ''
  const modelSwitchedSinceError = Boolean(
    errorModelKey && currentModelKey && errorModelKey !== currentModelKey
  )
  const showRetryBanner = isLatestGroup && Boolean(retryState)
  const showPausedBanner =
    isLatestGroup &&
    !isGroupRunning &&
    !sessionIsRunning &&
    !isCompacting &&
    !retryState &&
    finalMsg.status === 'aborted'
  const showQuotaSwitchGuide =
    isLatestGroup &&
    !isGroupRunning &&
    !sessionIsRunning &&
    !retryState &&
    finalMsg.status === 'error' &&
    isQuotaOrRateLimitError(finalMsg.error)

  // 先找组内"最后一个非空 text part"作为 final answer 外显；
  // 其余 text 视为中间过渡，进折叠区。
  let lastTextPart: PiContentPart | null = null
  for (const m of groupMsgs) {
    for (const p of m.content) {
      if (p.type === 'text' && p.text?.trim()) lastTextPart = p
    }
  }
  const assistantText = lastTextPart?.text?.trim() ?? ''

  // 折叠区内容：组内所有 reasoning + tool-group + 非 final 的 text
  const workBlocks: { key: string; node: JSX.Element }[] = []
  // subagent 工具调用不折叠进 WorkPhaseBlock：子 Agent 卡片是用户观察/操作 worker
  // 的主入口，若随折叠收起，运行进度与完成结果全部不可见。分流策略：整个回合的
  // subagent part 从各 tool-group 拆出，合并为一张聚合卡片渲染在折叠区与 final
  // answer 之间；同组其余普通工具不受影响。
  const workerBlocks: { key: string; node: JSX.Element }[] = []
  const blockSubagentParts: PiContentPart[] = []
  const textBlocks: { key: string; node: JSX.Element }[] = []
  let activityPart: PiContentPart | null = null
  for (const m of groupMsgs) {
    const mRunning = m.status === 'running'
    const blocks = groupContentParts(m.content, mRunning)
    blocks.forEach((block, bIdx) => {
      const key = `${m.id}:${bIdx}`
      if (block.type === 'reasoning') {
        if (block.isRunning) activityPart = block.part
        workBlocks.push({
          key,
          node: (
            <ThinkingBlock
              thinking={block.reasoning}
              isRunning={block.isRunning}
            />
          )
        })
      } else if (block.type === 'tool-group') {
        // 运行判定以组级信号为准（agent run 存活即权威），消息级 status 只做辅助。
        // 根因背景：pi 的 message_end 在 tool_execution_start 之前到达，个别形态
        // 下消息的 allToolsDone 会被误判/误翻转；长任务（image_gen 60-90s）期间
        // 若只信消息级 running，工具行会提前停止闪烁并显示"成功"。
        const toolGroupRunning = isGroupRunning || block.isRunning
        const subagentParts = block.parts.filter(
          (p) => (p.toolName || '').toLowerCase() === 'subagent'
        )
        const normalParts = block.parts.filter(
          (p) => (p.toolName || '').toLowerCase() !== 'subagent'
        )
        // 同一回合跨 tool-group 收集：主 Agent 常分多批派发子 Agent，
        // 每批各成一个 tool-group；全部归入一张聚合卡片，避免逐张摊开。
        blockSubagentParts.push(...subagentParts)
        if (normalParts.length === 0) return
        const running = block.parts.find(
          (p) => toolGroupRunning && p.result === undefined && !p.isError
        )
        if (running) activityPart = running
        workBlocks.push({
          key,
          node: <ToolGroup parts={normalParts} isRunning={toolGroupRunning} cwd={cwd ?? undefined} />
        })
      } else if (block.type === 'text') {
        if (block.part === lastTextPart) {
          textBlocks.push({
            key,
            node: (
              // data-agent-reply：划词胶囊（AgentReplySelectionCapsule）的选区捕获边界，
              // 仅 assistant 正文参与「添加到对话 / 在侧边栏提问」
              <div data-agent-reply="true" className="w-full">
                <MarkdownRenderer content={block.text} theme={appTheme} cwd={cwd ?? undefined} isStreaming={isGroupRunning} />
              </div>
            )
          })
        } else {
          workBlocks.push({
            key,
            node: (
              <div className="py-0.5 text-caption italic text-slate-400 select-text">
                {block.text}
              </div>
            )
          })
        }
      }
    })
  }

  // 本回合的全部 subagent 调用合并为一张聚合卡片（单次派发时即单条记录）。
  if (blockSubagentParts.length > 0) {
    workerBlocks.push({
      key: `${groupMsgs[0]?.id ?? 'group'}:subagents`,
      node: <SubagentWorkerGroup parts={blockSubagentParts} isRunning={isGroupRunning} />
    })
  }

  let workDurationMs = finalMsg.turnDurationMs
  if (workDurationMs === undefined && finalMsg.timestamp !== undefined) {
    const end = finalMsg.timestamp + (finalMsg.durationMs ?? 0)
    const firstTs = groupMsgs[0]?.timestamp
    if (firstTs !== undefined) {
      const d = end - firstTs
      if (d > 0) workDurationMs = d
    }
  }
  let workStartedAt = groupMsgs[0]?.timestamp ?? groupMsgs[0]?.createdAt
  if (workStartedAt === undefined) {
    for (let i = groupMsgs.length - 1; i >= 0; i--) {
      const createdAt = groupMsgs[i].createdAt
      if (createdAt !== undefined) {
        workStartedAt = createdAt
        break
      }
    }
  }

  return (
    <div className="group space-y-2.5 my-2">
      {isGroupRunning && workBlocks.length === 0 && textBlocks.length === 0 && (
        <WorkPhaseBlock isRunning startedAt={workStartedAt}>
          <ThinkingBlock thinking="" isRunning />
        </WorkPhaseBlock>
      )}

      {workBlocks.length > 0 && (
        <WorkPhaseBlock
          isRunning={isGroupRunning}
          durationMs={workDurationMs}
          startedAt={workStartedAt}
          activity={isGroupRunning && activityPart ? describeActivity(activityPart) : undefined}
        >
          {workBlocks.map((b) => (
            <div key={b.key}>{b.node}</div>
          ))}
        </WorkPhaseBlock>
      )}

      {workerBlocks.map((b) => (
        <div key={b.key}>{b.node}</div>
      ))}

      {textBlocks.map((b) => (
        <div key={b.key}>{b.node}</div>
      ))}

      {turnFileChanges && sessionId && cwd && (
        <ChangedFilesCard
          sessionId={sessionId}
          cwd={cwd}
          record={turnFileChanges}
          interactive={!sessionIsRunning}
        />
      )}

      {showRetryBanner && retryState && (
        <div
          data-agent-status-banner="retrying"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/90 bg-amber-50/90 px-3 py-2 text-body text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AppIcon name="progress_activity" size={14} className="shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
            <span className="truncate">
              限流或网络异常，正在自动重试（第 {retryState.attempt}/{retryState.maxAttempts} 次，约{' '}
              {Math.max(1, Math.ceil(retryState.delayMs / 1000))}s 后重发）
            </span>
          </div>
          <button
            type="button"
            onClick={requestOpenModelPicker}
            className="shrink-0 rounded-md border border-amber-300/80 bg-white/80 px-2 py-0.5 text-caption font-medium text-amber-800 transition-colors hover:bg-amber-100/80 dark:border-amber-500/40 dark:bg-white/10 dark:text-amber-200 dark:hover:bg-white/15"
            title="切换到其他可用模型并立即重连"
          >
            切换模型
          </button>
        </div>
      )}

      {showPausedBanner && (
        <div
          data-agent-status-banner="paused"
          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/90 px-3 py-2 text-body text-text-secondary dark:border-white/10 dark:bg-white/5 dark:text-slate-300"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AppIcon name="pause" size={14} className="shrink-0 text-slate-500 dark:text-slate-400" />
            <span className="truncate">任务已暂停</span>
          </div>
          <button
            type="button"
            onClick={() => void continueTask()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary-fill px-2.5 py-1 text-caption font-medium text-white transition-opacity hover:opacity-90"
            title={`继续未完成的任务（使用 ${currentModelLabel}）`}
          >
            <AppIcon name="play_arrow" size={12} className="fill-current" />
            <span>继续</span>
          </button>
        </div>
      )}

      {!showRetryBanner && finalMsg.error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-600 text-body font-medium select-text whitespace-pre-wrap break-words dark:bg-rose-500/10 dark:border-rose-500/30 dark:text-rose-300">
          <div>{finalMsg.error}</div>
          {showQuotaSwitchGuide && (
            <div className="mt-2.5 pt-2 border-t border-red-200/80 dark:border-rose-500/25 flex flex-wrap items-center justify-between gap-2 font-normal">
              <span className="text-caption text-red-700/90 dark:text-rose-200/90">
                {modelSwitchedSinceError
                  ? `已切换至 ${currentModelLabel}，可直接接着上文重试`
                  : '当前模型额度不足或触发限流，可切换其他模型继续'}
              </span>
              {modelSwitchedSinceError ? (
                <button
                  type="button"
                  onClick={() => void continueTask()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary-fill px-2.5 py-1 text-caption font-medium text-white transition-opacity hover:opacity-90"
                >
                  <AppIcon name="refresh" size={12} />
                  <span>使用 {currentModelLabel} 重试本轮</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={requestOpenModelPicker}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-300/90 bg-white/80 px-2.5 py-1 text-caption font-medium text-red-700 transition-colors hover:bg-red-100/70 dark:border-rose-400/40 dark:bg-white/10 dark:text-rose-200 dark:hover:bg-white/15"
                >
                  <span>切换模型</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!isGroupRunning && isTurnFinal && (
        <div className="relative flex items-center gap-0.5 -ml-1.5 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={() => onToggleForkMenu(finalMsg.id)}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary dark:hover:bg-white/10"
            title="从当前位置创建分支会话"
          >
            <AppIcon name="git_branch" size={16} />
            <span>分支</span>
          </button>
          <AgentPopover
            open={isForkMenuOpen}
            onClose={onCloseForkMenu}
            align="left"
            placement="top"
            className="w-36 py-1"
          >
            <button
              type="button"
              disabled={isForking}
              onClick={() => {
                void onConfirmFork().finally(() => onCloseForkMenu())
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-text-primary transition-colors hover:bg-gray-50 dark:hover:bg-white/5 disabled:opacity-50"
            >
              <AppIcon
                name={isForking ? 'progress_activity' : 'git_branch'}
                size={14}
                className={`text-primary ${isForking ? 'animate-spin' : ''}`}
              />
              <span>{isForking ? '正在创建分支…' : '创建分支'}</span>
            </button>
          </AgentPopover>
          <button
            type="button"
            onClick={() => onCopy(finalMsg.id, assistantText || finalMsg.error || '')}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary dark:hover:bg-white/10"
            title="复制本轮回复文本"
          >
            <AppIcon name="content_copy" size={16} />
            <span>{isCopied ? '已复制' : '复制'}</span>
          </button>
          {(finalMsg.timestamp || finalMsg.createdAt) && (
            <span
              className="px-1 text-caption text-text-secondary select-none"
              title={
                finalMsg.turnDurationMs !== undefined
                  ? `完成于 ${formatMessageTime(finalMsg.timestamp ?? finalMsg.createdAt!)} · 用时 ${formatDuration(finalMsg.turnDurationMs)}`
                  : `开始于 ${formatMessageTime(finalMsg.timestamp ?? finalMsg.createdAt!)}`
              }
            >
              {formatMessageTime(finalMsg.timestamp ?? finalMsg.createdAt!)}
              {finalMsg.turnDurationMs !== undefined &&
                ` · ${formatDuration(finalMsg.turnDurationMs)}`}
            </span>
          )}
        </div>
      )}
    </div>
  )
}, areWorkGroupPropsEqual)

interface ForkOriginDividerProps {
  parentSessionId?: string
  parentSessionTitle?: string
  parentExists: boolean
  onJumpToParent: (sessionId: string) => void
}

function AgentSystemEventItem({ message }: { message: AgentMessage }): JSX.Element | null {
  if (message.systemKind !== 'compaction') return null
  return (
    <div className="my-1 flex items-center justify-center gap-1.5 select-none text-caption text-text-secondary">
      <AppIcon name="compress_horizontal" size={12} className="shrink-0" />
      <span>上下文已压缩</span>
      {(message.timestamp || message.createdAt) && (
        <>
          <span className="w-px h-2.5 bg-gray-300 dark:bg-white/15" aria-hidden="true" />
          <span>{formatMessageTime(message.timestamp ?? message.createdAt!)}</span>
        </>
      )}
    </div>
  )
}

function AgentCompactingEventItem(): JSX.Element {
  return (
    <div className="my-1 flex items-center justify-center gap-1.5 select-none text-caption text-text-secondary" role="status">
      <AppIcon name="progress_activity" size={12} className="shrink-0 animate-spin" />
      <span>正在压缩上下文…</span>
    </div>
  )
}

function ForkOriginDivider({
  parentSessionId,
  parentSessionTitle,
  parentExists,
  onJumpToParent
}: ForkOriginDividerProps): JSX.Element {
  const titleText = parentSessionTitle || '原对话'
  const canJump = Boolean(parentExists && parentSessionId)

  return (
    <div className="my-2 flex items-center gap-2 select-none" data-fork-origin-divider>
      <div className="h-px flex-1 bg-gradient-to-r from-transparent via-gray-200 to-gray-200 dark:via-white/15 dark:to-white/15" />
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-50/90 dark:bg-white/[0.04] border border-gray-200/80 dark:border-white/10 text-caption text-text-secondary dark:text-gray-400 max-w-[90%]">
        <AppIcon name="git_branch" size={12} className="text-primary shrink-0" />
        <span className="shrink-0">分支自</span>
        {canJump ? (
          <button
            type="button"
            onClick={() => onJumpToParent(parentSessionId!)}
            className="inline-flex items-center gap-0.5 font-medium text-text-primary dark:text-gray-200 hover:text-primary dark:hover:text-blue-400 underline decoration-gray-300 dark:decoration-white/25 underline-offset-2 transition-colors max-w-[160px] truncate"
            title={`点击返回原对话：${titleText}`}
          >
            <span className="truncate">「{titleText}」</span>
            <AppIcon name="arrow_outward" size={12} className="shrink-0" />
          </button>
        ) : (
          <span
            className="truncate max-w-[160px] text-text-secondary/80 dark:text-gray-500"
            title={`原对话已删除：${titleText}`}
          >
            「{titleText}」(原对话已删除)
          </span>
        )}
      </div>
      <div className="h-px flex-1 bg-gradient-to-l from-transparent via-gray-200 to-gray-200 dark:via-white/15 dark:to-white/15" />
    </div>
  )
}

interface AgentTranscriptProps {
  messages: AgentMessage[]
  isRunning: boolean
  isCompacting: boolean
  currentCwd: string | null
  currentSessionId: string | null
  hasPendingApproval: boolean
  visibleApprovals: AgentApprovalRequest[]
  queuedSteering: readonly AgentQueuedMessage[]
  queuedFollowUp: readonly AgentQueuedMessage[]
  optimisticQueued: readonly (AgentQueuedMessage & { id: string })[]
  cancellingQueuedKey: string | null
  fileChangesRecord: AgentTurnFileChanges | null
  copiedId: string | null
  forkMenuOpenFor: string | null
  isForking: boolean
  effectiveForkOrigin: AgentForkOrigin | null
  canJumpToParent: boolean
  handleSelectSession: (sessionId: string) => void
  handleCopy: (key: string, text: string) => void
  handleRewindClick: () => Promise<void>
  handlePreviewUserImage: (messageId: string, imageIndex: number) => void
  handleCancelQueued: (kind: 'steer' | 'followUp', index: number) => Promise<void>
  handleToggleForkMenu: (msgId: string) => void
  handleCloseForkMenu: () => void
  handleConfirmFork: () => Promise<void>
}

/** Agent 会话流：消息分组、工作段、系统事件、审批卡与排队消息的原位渲染。 */
export function AgentTranscript({
  messages,
  isRunning,
  isCompacting,
  currentCwd,
  currentSessionId,
  hasPendingApproval,
  visibleApprovals,
  queuedSteering,
  queuedFollowUp,
  optimisticQueued,
  cancellingQueuedKey,
  fileChangesRecord,
  copiedId,
  forkMenuOpenFor,
  isForking,
  effectiveForkOrigin,
  canJumpToParent,
  handleSelectSession,
  handleCopy,
  handleRewindClick,
  handlePreviewUserImage,
  handleCancelQueued,
  handleToggleForkMenu,
  handleCloseForkMenu,
  handleConfirmFork
}: AgentTranscriptProps): JSX.Element {
  const renderItems = useMemo(() => computeRenderItems(messages), [messages])

  return (
    <>
              {(() => {
              const totalRenderableCount = renderItems.reduce(
                (sum, item) =>
                  sum + (item.kind === 'user' ? 1 : item.kind === 'work' ? item.msgs.length : 0),
                0
              )
              const inheritedCount = effectiveForkOrigin?.inheritedMessageCount
              const hasKnownBoundary = inheritedCount !== undefined
              const targetBoundaryCount = hasKnownBoundary
                ? Math.min(Math.max(0, inheritedCount), totalRenderableCount)
                : undefined

              let cumulativeCount = 0
              let dividerInserted = false
              const forkDividerEl = effectiveForkOrigin ? (
                <ForkOriginDivider
                  key="fork-origin-divider"
                  parentSessionId={effectiveForkOrigin.parentSessionId}
                  parentSessionTitle={effectiveForkOrigin.parentSessionTitle}
                  parentExists={canJumpToParent}
                  onJumpToParent={handleSelectSession}
                />
              ) : null

              const showDividerAtTop =
                Boolean(forkDividerEl) &&
                ((hasKnownBoundary && targetBoundaryCount === 0) ||
                  (!hasKnownBoundary && renderItems.length > 0))
              if (showDividerAtTop) {
                dividerInserted = true
              }

              return (
                <>
                  {showDividerAtTop && forkDividerEl}
                  {renderItems.map((item) => {
                    const prevCount = cumulativeCount
                    cumulativeCount += item.kind === 'user' ? 1 : item.kind === 'work' ? item.msgs.length : 0
                    const insertDividerAfter =
                      Boolean(forkDividerEl) &&
                      !dividerInserted &&
                      targetBoundaryCount !== undefined &&
                      targetBoundaryCount > 0 &&
                      prevCount < targetBoundaryCount &&
                      cumulativeCount >= targetBoundaryCount
                    if (insertDividerAfter) {
                      dividerInserted = true
                    }

                    if (item.kind === 'system') {
                      return (
                        <Fragment key={item.msg.id}>
                          <AgentSystemEventItem message={item.msg} />
                          {insertDividerAfter && forkDividerEl}
                        </Fragment>
                      )
                    }

                    if (item.kind === 'user') {
                      const canRewind = !isRunning && item.isLastUserMessage
                      return (
                        <Fragment key={item.msg.id}>
                          <AgentUserMessageItem
                            message={item.msg}
                            cwd={currentCwd ?? undefined}
                            canRewind={canRewind}
                            isCopied={copiedId === item.msg.id}
                            onCopy={handleCopy}
                            onRewindClick={handleRewindClick}
                            onPreviewImage={handlePreviewUserImage}
                          />
                          {insertDividerAfter && forkDividerEl}
                        </Fragment>
                      )
                    }

                    const finalMsg = item.msgs[item.msgs.length - 1]
                    const isGroupRunning =
                      item.hasRunningMsg || (item.isLatestGroup && (isRunning || hasPendingApproval))
                    const turnFileChanges =
                      !isGroupRunning &&
                      item.isTurnFinal &&
                      currentSessionId &&
                      currentCwd &&
                      fileChangesRecord &&
                      fileChangesRecord.files.length > 0 &&
                      (fileChangesRecord.turnIndex !== undefined
                        ? fileChangesRecord.turnIndex === item.messageTurnIndex
                        : item.isLastTurnFinal)
                        ? fileChangesRecord
                        : null
                    const isForkMenuOpen = forkMenuOpenFor === finalMsg.id

                    return (
                      <Fragment key={item.firstMsgId}>
                        <AgentWorkGroupItem
                          msgs={item.msgs}
                          sessionId={currentSessionId}
                          cwd={currentCwd}
                          isGroupRunning={isGroupRunning}
                          isLatestGroup={item.isLatestGroup}
                          isTurnFinal={item.isTurnFinal}
                          turnFileChanges={turnFileChanges}
                          isCopied={copiedId === finalMsg.id}
                          isForkMenuOpen={isForkMenuOpen}
                          isForking={isForkMenuOpen ? isForking : false}
                          onCopy={handleCopy}
                          onToggleForkMenu={handleToggleForkMenu}
                          onCloseForkMenu={handleCloseForkMenu}
                          onConfirmFork={handleConfirmFork}
                        />
                        {insertDividerAfter && forkDividerEl}
                      </Fragment>
                    )
                  })}
                </>
              )
            })()}

            {/* 用户消息已发出、assistant message_start 还没到的间隙 */}
            {isCompacting && <AgentCompactingEventItem />}

            {isRunning &&
              messages.length > 0 &&
              messages[messages.length - 1].role === 'user' && (
                <div className="my-2">
                  <ThinkingBlock thinking="" isRunning />
                </div>
              )}

            {visibleApprovals.map((req) => (
              <ApprovalCard key={req.requestId} request={req} />
            ))}

            {queuedSteering.map((q, i) => (
              <AgentQueuedMessageItem
                key={`q-steer-${i}`}
                bubbleKey={`q-steer-${i}`}
                item={q}
                kind="steer"
                index={i}
                cwd={currentCwd ?? undefined}
                isCancelling={cancellingQueuedKey === `steer:${i}`}
                onCancel={(kind, idx) => void handleCancelQueued(kind, idx)}
                onPreviewImage={handlePreviewUserImage}
              />
            ))}
            {queuedFollowUp.map((q, i) => (
              <AgentQueuedMessageItem
                key={`q-followUp-${i}`}
                bubbleKey={`q-followUp-${i}`}
                item={q}
                kind="followUp"
                index={i}
                cwd={currentCwd ?? undefined}
                isCancelling={cancellingQueuedKey === `followUp:${i}`}
                onCancel={(kind, idx) => void handleCancelQueued(kind, idx)}
                onPreviewImage={handlePreviewUserImage}
              />
            ))}
            {optimisticQueued.map((q, i) => (
              <AgentQueuedMessageItem
                key={q.id}
                bubbleKey={`q-pending-${q.id}`}
                item={q}
                kind="pending"
                index={i}
                cwd={currentCwd ?? undefined}
                isCancelling={false}
                onPreviewImage={handlePreviewUserImage}
              />
            ))}
    </>
  )
}
