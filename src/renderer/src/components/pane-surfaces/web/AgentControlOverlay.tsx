// Agent 控制遮罩（browser-use 演出层，纯展示组件）
//
// ── 挂载说明（供 W3 集成）──
// 1. 父容器需 `relative` 定位。web 面板内容区（FreeWebPaneContent 的 flex-1 relative
//    容器）已满足；若挂到 WebTabView 内部（absolute inset-0 容器）同样满足。
// 2. 组件须放在 <webview> 元素之后（DOM 顺序后者居上），叠加 z-20 稳压 webview 与
//    起始页（z-10）；不覆盖面板的标签条/地址栏 chrome。
// 3. 事件订阅由集成方负责：监听 `browseruse:overlay-state`（wcId 匹配 → active）、
//    `browseruse:cursor-move`（wcId 匹配 → 按契约换算坐标）后驱动 props。
//    坐标换算契约：scale = webview 元素 CSS 宽度 / vw，元素内偏移 (x*scale, y*scale)。
// 4. onRelease 语义：仅退出「接管演出」遮罩（用户重新获得页面操作权），
//    不中止 Agent 任务本身——中止走既有 agent abort 通道。
//
// 行为要点：
// - active=false 渲染 null；active 时四边缘深色渐晕（中间完全透明，不遮挡观察）。
// - 拦截全部鼠标/触摸/滚轮/contextmenu 事件与按键（Esc 例外，用于退出接管），
//   接管按钮本身保持可点。
// - 指针平滑移动（CSS transition），click 播放扩散涟漪 + 徽章收紧脉冲，
//   type 时机器人眨眼 + 徽章呼吸（动画注入于 agentCursorSvg.ts）。
import { memo, useEffect, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { AgentCursor, type AgentCursorKind } from './agentCursorSvg'

export interface AgentControlCursorState {
  /** 已换算好的元素内 CSS 像素坐标（换算由集成方完成） */
  x: number
  y: number
  kind: AgentCursorKind
}

export interface AgentControlOverlayProps {
  active: boolean
  cursor?: AgentControlCursorState | null
  onRelease: () => void
}

// 涟漪扩散 + 点击收紧动画（注入一次；光标自身的眨眼/呼吸样式在 agentCursorSvg.ts）。
const OVERLAY_STYLE_ID = 'agent-control-overlay-style'
const OVERLAY_STYLE_CSS = `
.agent-cursor-click-pulse .agent-cursor-badge {
  animation: agent-cursor-press-kf 0.3s ease-out;
}
@keyframes agent-cursor-press-kf {
  0% { transform: scale(0.8); }
  100% { transform: scale(1); }
}
@keyframes agent-control-ripple-kf {
  0% { transform: scale(0.22); opacity: 0.9; }
  100% { transform: scale(1); opacity: 0; }
}
.agent-control-ripple {
  animation: agent-control-ripple-kf 0.5s ease-out forwards;
}
`

function ensureOverlayStyle(): void {
  if (document.getElementById(OVERLAY_STYLE_ID)) return
  const styleEl = document.createElement('style')
  styleEl.id = OVERLAY_STYLE_ID
  styleEl.textContent = OVERLAY_STYLE_CSS
  document.head.appendChild(styleEl)
}

function AgentControlOverlayInner({ active, cursor, onRelease }: AgentControlOverlayProps): JSX.Element | null {
  const rootRef = useRef<HTMLDivElement | null>(null)
  // 点击涟漪的递增 key：kind='click' 期间同一坐标连击也要重播动画
  const [ripple, setRipple] = useState<{ key: number; x: number; y: number } | null>(null)
  const lastRippleRef = useRef<{ x: number; y: number } | null>(null)

  // 激活时把焦点收进遮罩根节点，保证按键拦截（含 Esc）可靠触发；
  // 停用后恢复先前焦点，不打断用户原有上下文。
  useEffect(() => {
    if (!active) return
    ensureOverlayStyle()
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    rootRef.current?.focus({ preventScroll: true })
    return () => {
      previous?.focus({ preventScroll: true })
    }
  }, [active])

  useEffect(() => {
    if (!active || !cursor || cursor.kind !== 'click') {
      // 离开 click 态即复位去重基准：下一次点击即使在同一坐标也要重播涟漪
      lastRippleRef.current = null
      return
    }
    const last = lastRippleRef.current
    if (last && Math.hypot(cursor.x - last.x, cursor.y - last.y) < 2) return
    lastRippleRef.current = { x: cursor.x, y: cursor.y }
    setRipple({ key: Date.now() + Math.random(), x: cursor.x, y: cursor.y })
  }, [active, cursor])

  // 键盘全量拦截（Esc 例外）：Agent 操作期间用户输入不得落入页面，
  // Esc 作为明确的退出接管通道放行并触发释放。修饰键组合（Ctrl+C 等）一并吞掉，
  // 避免误触发页面/宿主快捷键。
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onRelease()
        return
      }
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [active, onRelease])

  if (!active) return null

  // 指针/滚轮/触摸/右键全量拦截：swallow 冒泡阶段统一吞掉，接管按钮在自身
  // onClick 中先 stopPropagation，不会误伤控件可用性。
  const swallow = (event: React.SyntheticEvent): void => {
    event.preventDefault()
    event.stopPropagation()
  }

  const transitionDuration = cursor?.kind === 'click' ? 110 : 200

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="presentation"
      data-agent-control-overlay="true"
      aria-label="AI 正在操作此页面"
      className="absolute inset-0 z-20 select-none outline-none"
      style={{ cursor: 'none' }}
      onClick={swallow}
      onDoubleClick={swallow}
      onMouseDown={swallow}
      onMouseUp={swallow}
      onMouseMove={swallow}
      onMouseEnter={swallow}
      onMouseLeave={swallow}
      onWheel={swallow}
      onContextMenu={swallow}
      onPointerDown={swallow}
      onPointerUp={swallow}
      onPointerMove={swallow}
      onTouchStart={swallow}
      onTouchMove={swallow}
      onTouchEnd={swallow}
      onDragStart={swallow}
      onDrop={swallow}
    >
      {/* ── 四边缘深色渐晕：边缘半透明压边，中间完全透明不遮挡观察 ── */}
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
        <div
          className="absolute inset-x-0 top-0 h-14"
          style={{ background: 'linear-gradient(to bottom, rgba(38, 38, 38, 0.15), rgba(38, 38, 38, 0))' }}
        />
        <div
          className="absolute inset-x-0 bottom-0 h-14"
          style={{ background: 'linear-gradient(to top, rgba(38, 38, 38, 0.15), rgba(38, 38, 38, 0))' }}
        />
        <div
          className="absolute inset-y-0 left-0 w-12"
          style={{ background: 'linear-gradient(to right, rgba(38, 38, 38, 0.12), rgba(38, 38, 38, 0))' }}
        />
        <div
          className="absolute inset-y-0 right-0 w-12"
          style={{ background: 'linear-gradient(to left, rgba(38, 38, 38, 0.12), rgba(38, 38, 38, 0))' }}
        />
        {/* 主色细描边：控制态的边界提示，深浅底都可辨 */}
        <div
          className="absolute inset-0"
          style={{ boxShadow: 'inset 0 0 0 1.5px rgba(59, 130, 246, 0.45)' }}
        />
      </div>

      {/* ── 接管控件（右上角）：唯一可点出口，Esc 等价 ── */}
      <button
        type="button"
        title="接管页面（Esc）——退出 AI 操作演出，Agent 任务继续在后台运行"
        onClick={(event) => {
          event.stopPropagation()
          onRelease()
        }}
        className="absolute top-2.5 right-2.5 z-10 h-7 pl-2 pr-2.5 rounded-full flex items-center gap-1
          bg-white/90 dark:bg-gray-800/90 backdrop-blur-sm
          border border-black/[0.08] dark:border-white/10 shadow-md
          text-caption font-medium text-text-secondary
          hover:bg-white dark:hover:bg-gray-700 hover:text-text-primary hover:border-black/[0.16] dark:hover:border-white/20 transition-colors"
      >
        <AppIcon name="smart_toy" size={14} className="text-primary" />
        接管
        <kbd className="ml-0.5 px-1 rounded border border-black/[0.08] dark:border-white/10 bg-black/[0.04] dark:bg-white/10 text-tiny font-normal text-text-secondary">
          Esc
        </kbd>
      </button>

      {/* ── Agent 指针演出 ── */}
      {cursor && (
        <div
          aria-hidden="true"
          className={`absolute left-0 top-0 pointer-events-none${
            cursor.kind === 'click' ? ' agent-cursor-click-pulse' : ''
          }`}
          style={{
            transform: `translate(${cursor.x}px, ${cursor.y}px)`,
            transitionProperty: 'transform',
            transitionDuration: `${transitionDuration}ms`,
            transitionTimingFunction: 'ease-out',
            willChange: 'transform'
          }}
        >
          {/* 点击涟漪：以热点为中心向外扩散 */}
          {cursor.kind === 'click' && ripple && (
            <span
              key={ripple.key}
              className="agent-control-ripple absolute rounded-full"
              style={{
                left: ripple.x - cursor.x - 14,
                top: ripple.y - cursor.y - 14,
                width: 28,
                height: 28,
                border: '2px solid rgba(59, 130, 246, 0.85)',
                boxShadow: '0 0 6px rgba(59, 130, 246, 0.35)'
              }}
            />
          )}
          <AgentCursor kind={cursor.kind} />
        </div>
      )}
    </div>
  )
}

const AgentControlOverlay = memo(AgentControlOverlayInner)
export default AgentControlOverlay
