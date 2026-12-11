// Agent 回复正文的划词胶囊（选中即现的顶部悬浮条）：
// - 只捕获落在 [data-agent-reply]（assistant 正文）内的选区，用户气泡/工具卡片不参与；
// - 选中文本在捕获点冻结进 state，胶囊按钮点击导致的选区折叠不影响动作；
// - 胶囊内 mousedown preventDefault，避免点击按钮时浏览器先折叠选区、窗口失焦；
// - 知识库侧边栏与自由工作台共用本组件：「在侧边栏提问」在 free 模式无侧边栏，
//   收口为伴读注入（host.runQuickAction），多目标歧义时展开 CompanionMenu 选目标；
// - 位置按克隆 Range 实时矩形计算，流式输出导致文档位移时经节流计时器重测。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '../../../store/appStore'
import { useAgentSessionApi } from '../../../store/agentSessionStore'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { formatCompanionQuote } from '../shared/companion'
import { freeCompanionHost } from '../../free-workbench/companion/freeCompanionHost'
import CompanionMenu from '../shared/CompanionMenu'
import { requestAskWebview } from '../workbenchAiEvents'

interface SelectionCapture {
  text: string
  range: Range
}

const VIEWPORT_PADDING = 8
const CAPSULE_GAP = 8
/** 流式输出持续改变文档高度时的位置重测节流（ms） */
const REMEASURE_INTERVAL = 200

export function AgentReplySelectionCapsule({
  viewportRef
}: {
  viewportRef: RefObject<HTMLDivElement>
}): JSX.Element | null {
  const agentApi = useAgentSessionApi()
  const productMode = useAppStore((s) => s.productMode)
  const isFreeMode = productMode === 'free_workbench'

  const [capture, setCapture] = useState<SelectionCapture | null>(null)
  const [companionMenu, setCompanionMenu] = useState<{ x: number; y: number; text: string } | null>(null)
  const capsuleRef = useRef<HTMLDivElement | null>(null)
  const captureRef = useRef<SelectionCapture | null>(null)
  captureRef.current = capture

  /** 读取当前选区；仅当两端点都在同一回复正文容器内时返回捕获 */
  const readReplySelection = useCallback((): SelectionCapture | null => {
    const viewport = viewportRef.current
    const selection = window.getSelection()
    if (!viewport || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    const anchorReply = (range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
    )?.closest('[data-agent-reply]')
    const endReply = (range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement
    )?.closest('[data-agent-reply]')
    if (!anchorReply || anchorReply !== endReply) return null
    if (!viewport.contains(anchorReply)) return null
    const text = selection.toString().trim()
    if (!text) return null
    return { text, range: range.cloneRange() }
  }, [viewportRef])

  // 划词监听：拖拽进行中不展示（避免胶囊跟随鼠标抖动），松手/键盘选区落定后出现
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    let dragging = false

    const sync = (): void => {
      setCapture(readReplySelection())
    }
    const handleMouseDown = (): void => {
      if (!captureRef.current) dragging = true
    }
    const handleMouseUp = (): void => {
      dragging = false
      sync()
    }
    const handleSelectionChange = (): void => {
      if (dragging) return
      sync()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setCapture(null)
    }

    viewport.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('mouseup', handleMouseUp)
    document.addEventListener('selectionchange', handleSelectionChange)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      viewport.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('mouseup', handleMouseUp)
      document.removeEventListener('selectionchange', handleSelectionChange)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [viewportRef, readReplySelection])

  /** 按克隆 Range 的实时矩形直接写胶囊样式；端点宿主被卸载（会话切换等）时丢弃捕获 */
  const measureCapsule = useCallback((): void => {
    const current = captureRef.current
    const capsule = capsuleRef.current
    if (!current || !capsule) return
    if (!current.range.startContainer.isConnected || !current.range.endContainer.isConnected) {
      setCapture(null)
      return
    }
    const rect = current.range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      setCapture(null)
      return
    }
    const width = capsule.offsetWidth
    const height = capsule.offsetHeight
    const center = rect.left + rect.width / 2
    const half = width / 2
    const clampedCenter = Math.min(
      Math.max(center, VIEWPORT_PADDING + half),
      window.innerWidth - VIEWPORT_PADDING - half
    )
    const placeAbove = rect.top - CAPSULE_GAP - height >= VIEWPORT_PADDING
    capsule.style.left = `${Math.round(clampedCenter)}px`
    capsule.style.top = placeAbove
      ? `${Math.round(rect.top - CAPSULE_GAP)}px`
      : `${Math.round(rect.bottom + CAPSULE_GAP)}px`
    capsule.style.transform = placeAbove ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
  }, [])

  // 挂载/捕获变化后先测一次；之后滚动、resize 与流式排版位移全部走 DOM 直写，不经 React 重渲染
  useLayoutEffect(() => {
    measureCapsule()
  })

  // 重测触发：祖先容器滚动、窗口 resize；流式输出持续改变文档高度，用节流计时器兜底
  useEffect(() => {
    if (!capture) return
    let raf = 0
    const scheduleMeasure = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(measureCapsule)
    }
    window.addEventListener('scroll', scheduleMeasure, true)
    window.addEventListener('resize', scheduleMeasure)
    const timer = window.setInterval(scheduleMeasure, REMEASURE_INTERVAL)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', scheduleMeasure, true)
      window.removeEventListener('resize', scheduleMeasure)
      window.clearInterval(timer)
    }
  }, [capture, measureCapsule])

  // 点击胶囊外任意处丢弃捕获（胶囊内 mousedown 已 preventDefault，不会走到这里误清）
  useEffect(() => {
    if (!capture) return
    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (target && capsuleRef.current?.contains(target)) return
      setCapture(null)
    }
    document.addEventListener('mousedown', handleMouseDown, true)
    return () => document.removeEventListener('mousedown', handleMouseDown, true)
  }, [capture])

  const focusComposer = useCallback((): void => {
    window.requestAnimationFrame(() => {
      const textarea = viewportRef.current?.parentElement?.querySelector('textarea')
      if (!(textarea instanceof HTMLTextAreaElement)) return
      textarea.focus()
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    })
  }, [viewportRef])

  const handleAppendToConversation = useCallback((): void => {
    const current = captureRef.current
    if (!current) return
    // 引号包装与「发送到 Agent」右键入口同一格式，标识这是引用内容而非用户指令
    agentApi.getState().appendPromptText(formatCompanionQuote(current.text))
    focusComposer()
    setCapture(null)
  }, [agentApi, focusComposer])

  const handleAskInSidebar = useCallback((): void => {
    const current = captureRef.current
    if (!current) return
    const anchorRect = current.range.getBoundingClientRect()
    setCapture(null)
    if (!isFreeMode) {
      const targetPanel = useWorkbenchStore.getState().routeKbPanel('ai')
      requestAskWebview({ text: current.text, target: targetPanel })
      return
    }
    const outcome = freeCompanionHost.runQuickAction(current.text, 'raw')
    if (outcome === 'ambiguous') {
      setCompanionMenu({
        x: Math.min(anchorRect.left + anchorRect.width / 2, window.innerWidth - 250),
        y: Math.max(10, anchorRect.bottom + 6),
        text: current.text
      })
    }
  }, [isFreeMode])

  return (
    <>
      {capture &&
        createPortal(
          <div
            ref={capsuleRef}
            role="toolbar"
            aria-label="选中文本操作"
            className="fixed z-popover flex items-center gap-0.5 rounded-full border border-gray-200 bg-white p-1 shadow-md select-none dark:border-white/10 dark:bg-gray-800"
            style={{ left: 0, top: 0, transform: 'translate(-50%, -100%)' }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              type="button"
              onClick={handleAppendToConversation}
              title="追加到 Agent 输入框"
              className="flex items-center gap-1 rounded-full px-2 py-1 text-label font-medium text-text-primary transition-colors hover:bg-black/[0.06] dark:hover:bg-white/10"
            >
              <span>添加到对话</span>
            </button>
            <span className="h-3.5 w-px bg-black/10 dark:bg-white/15" aria-hidden="true" />
            <button
              type="button"
              onClick={handleAskInSidebar}
              title={isFreeMode ? '注入到 AI 面板输入框' : '在侧边栏网页 AI 中提问'}
              className="flex items-center gap-1 rounded-full px-2 py-1 text-label font-medium text-text-primary transition-colors hover:bg-black/[0.06] dark:hover:bg-white/10"
            >
              <span>{isFreeMode ? '向 AI 提问' : '在侧边栏提问'}</span>
            </button>
          </div>,
          document.body
        )}
      {companionMenu && (
        <CompanionMenu
          host={freeCompanionHost}
          x={companionMenu.x}
          y={companionMenu.y}
          text={companionMenu.text}
          onClose={() => setCompanionMenu(null)}
        />
      )}
    </>
  )
}
