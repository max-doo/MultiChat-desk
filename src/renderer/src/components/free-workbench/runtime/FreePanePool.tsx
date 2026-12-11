// 零重载扁平渲染池（文档 4.2/4.3、第五章 Layer 2）
//
// - 布局拓扑（二叉树）与面板实例化解耦：所有 PaneHost 平铺在 canvas 内绝对定位，
//   React key=pane.id 稳定，拖拽换位/改列只更新几何 style，<webview> 不卸载不重载。
// - 横向滚动画布：canvasWidth = max(stageWidth, treeMinW)，窄窗平滑横滚，绝不压碎面板；
//   Zen 最大化时锁死滚动并以视口尺寸铺满。
// - 拖拽遮罩：dragState 激活时挂全屏透明捕获遮罩，配合 body[data-free-pane-dragging]
//   的 webview pointer-events 压制（见 useFreePaneDrag）。
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  computeLayoutRects,
  countPanes,
  defaultPaneMinSize,
  treeMinWidth
} from '../../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { FREE_LAYOUT_GAP } from '../freePaneConstants'
import FreePaneHost from './FreePaneHost'
import FreeSplitHandles from './FreeSplitHandles'

// 舞台内出血留白（px）：为靠边面板的 ring-2 描边与外投影预留缓冲，
// 避免被舞台的 overflow-x-auto / overflow-y-hidden（及最大化时的 overflow-hidden）裁切。
const STAGE_BLEED_X = 12
const STAGE_BLEED_TOP = 12
const STAGE_BLEED_BOTTOM = 8

// 退休面板角位堆放样式：4 个角位的几何是静态常量（index % 4 取值），
// 模块级复用保证引用稳定——FreePaneHost 的 memo 依赖 rectStyle 引用相等才生效。
const RETIRED_RECT_STYLES: CSSProperties[] = [0, 1, 2, 3].map((corner) => ({
  left: corner % 2 === 0 ? 0 : undefined,
  right: corner % 2 === 1 ? 0 : undefined,
  top: corner < 2 ? 0 : undefined,
  bottom: corner >= 2 ? 0 : undefined,
  width: 320,
  height: 240,
  opacity: 0.02,
  pointerEvents: 'none'
}))

interface PaneRectStyleKey {
  x: number
  y: number
  w: number
  h: number
  maximized: boolean
}

function FreePanePoolInner(): JSX.Element | null {
  const layout = useFreeWorkbenchStore((s) => s.layout)
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const retiredPanes = useFreeWorkbenchStore((s) => s.retiredPanes)
  const maximizedPaneId = useFreeWorkbenchStore((s) => s.maximizedPaneId)
  const dragActive = useFreeWorkbenchStore((s) => Boolean(s.dragState))
  const isResizingSplit = useFreeWorkbenchStore((s) => s.isResizingSplit)

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const stageElRef = useRef<HTMLDivElement | null>(null)
  // rectStyle 引用稳定缓存：FreePaneHost 是 memo 组件，但池内每次 render 都新建
  // 几何对象字面量会击穿浅比较（panes 引用随 agent 草稿/标签回流高频变化）。
  // 按「矩形数值 + 最大化态」缓存：几何未变的面板在任意 store 提交间复用同一对象。
  // 注意：hook 必须位于下方 `if (!layout) return null` 提前返回之前（layout 经 IPC
  // 异步恢复，首帧必为 null—— hook 置后会导致第二次渲染多调 hook 直接崩溃）。
  const rectStyleCacheRef = useRef(
    new Map<string, { key: PaneRectStyleKey; style: CSSProperties }>()
  )

  // 舞台尺寸测量：弃用 ResizeObserver，改用「回调 ref + window resize + 轻量轮询」三通道。
  // 原因有二，均为实证而非推测——
  // - 原实现（mount effect + RO）存在致命挂载时序竞态：layout 经 IPC 异步恢复，
  //   首帧必有 layout=null → stage 未渲染 → effect 取不到元素且永不重试，
  //   生产环境测量从未启动，面板几何完全冻结（dev 下靠 HMR 重挂载侥幸蒙混）；
  // - 实测本渲染进程（内嵌多 <webview>）里全新挂载的 RO 连初始回调都不派发，
  //   疑似 Chromium occlusion 合成抑制渲染帧回调，RO 机制在本环境整体不可靠。
  // 另：页面 display:none 期间（切到其他模式）clientHeight 归零——若照单全收，
  // geometry 变 null 会导致所有 <webview> 卸载重载（违背零重载铁律），
  // 因此零值一律跳过，保留最后有效尺寸。
  const measureStage = useCallback((el: HTMLElement): void => {
    const w = el.clientWidth
    const h = el.clientHeight
    if (w <= 0 || h <= 0) return
    setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
  }, [])

  const measureStageRef = useRef(measureStage)
  measureStageRef.current = measureStage

  const remeasureNow = useCallback((): void => {
    if (stageElRef.current) measureStageRef.current(stageElRef.current)
  }, [])

  useEffect(() => {
    let raf = 0
    const remeasure = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (stageElRef.current) measureStageRef.current(stageElRef.current)
      })
    }
    // 通道 1：窗口 resize（覆盖最大化/拖拽边框/显隐后因零值跳过而错过的尺寸变化）
    window.addEventListener('resize', remeasure)
    // 通道 2：轻量轮询兜底（500ms 一次读取 clientWidth/Height，零成本级别），
    // 覆盖所有未被事件捕获的尺寸变化路径（底栏折叠、标题栏高度变化、滚动条出现等）。
    const poll = window.setInterval(remeasure, 500)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', remeasure)
      window.clearInterval(poll)
    }
  }, [])

  const stageRef = useCallback(
    (node: HTMLDivElement | null): void => {
      stageElRef.current = node
      if (!node) return
      // 通道 3：回调 ref 在 stage 首次插入 DOM（layout 异步恢复后）时立即测量，
      // rAF 复核一次覆盖同帧内兄弟节点撑开父容器的边角时序。
      measureStageRef.current(node)
      requestAnimationFrame(() => {
        if (stageElRef.current === node) measureStageRef.current(node)
      })
    },
    []
  )

  // 通道 4：layout 就绪（含切回本页 isActive 翻正）后再复核一次。
  useEffect(() => {
    if (!layout) return
    const raf = requestAnimationFrame(remeasureNow)
    return () => cancelAnimationFrame(raf)
  }, [layout, remeasureNow])

  const minSizeOf = useMemo(
    () => (paneId: string) => {
      const pane = panes[paneId]
      return pane ? defaultPaneMinSize(pane.type) : { width: 240, height: 220 }
    },
    [panes]
  )

  const geometry = useMemo(() => {
    if (!layout || stageSize.w <= 0 || stageSize.h <= 0) return null
    const innerW = Math.max(0, stageSize.w - STAGE_BLEED_X * 2)
    const innerH = Math.max(0, stageSize.h - STAGE_BLEED_TOP - STAGE_BLEED_BOTTOM)
    const treeMinW = treeMinWidth(layout, FREE_LAYOUT_GAP, minSizeOf)
    const contentW = maximizedPaneId ? innerW : Math.max(innerW, treeMinW)
    const canvasW = contentW + STAGE_BLEED_X * 2
    const raw = computeLayoutRects(layout, contentW, innerH, FREE_LAYOUT_GAP, minSizeOf)
    return {
      innerW,
      innerH,
      canvasW,
      rects: {
        panes: raw.panes.map((r) => ({ ...r, x: r.x + STAGE_BLEED_X, y: r.y + STAGE_BLEED_TOP })),
        handles: raw.handles.map((h) => ({ ...h, x: h.x + STAGE_BLEED_X, y: h.y + STAGE_BLEED_TOP }))
      }
    }
  }, [layout, stageSize.w, stageSize.h, minSizeOf, maximizedPaneId])

  // 当横向溢出状态切换（出现/消失横向滚动条）时，同步复测 stage 高度，避免底部瞬时裁切
  useLayoutEffect(() => {
    remeasureNow()
  }, [geometry?.canvasW, maximizedPaneId, remeasureNow])

  if (!layout) return null

  const paneCount = countPanes(layout)
  const canClose = paneCount > 1
  // 退休温存池（7.1 切预设 15s LRU 卸载）必须与 live 面板在同一扁平层渲染：
  // Electron <webview> 一旦被 DOM 重排（含跨容器 reparent）即销毁重建——把退休面板
  // 挂到独立隐藏层会导致回切时 remount，温存期零重载复用形同虚设。因此退休面板
  // 与 live 面板合并进同一 key 序列、同一 DOM 父级，仅以透明度/几何/指针态区分；
  // opacity 近 0 而非 display:none/visibility:hidden——后者会让 Chromium 将 webview
  // 标记为 occluded 并触发后台节流/渲染停顿。key 必须保持 pane.id 原值（无前缀），
  // 否则回切时 key 变化同样 remount。
  const retiredEntries = Object.entries(retiredPanes).filter(([, entry]) =>
    Boolean(entry?.pane) && !panes[entry.pane.id]
  )
  const liveRectByPaneId = new Map(geometry?.rects.panes.map((r) => [r.paneId, r]) ?? [])
  const unifiedKeys = [
    ...new Set([
      ...[...liveRectByPaneId.keys()],
      ...retiredEntries.map(([, entry]) => entry.pane.id)
    ])
  ].sort()

  // 离场面板条目随渲染修剪（live+退休池之外的 paneId 不再保留缓存）
  {
    const cache = rectStyleCacheRef.current
    const aliveKeys = new Set(unifiedKeys)
    for (const key of cache.keys()) {
      if (!aliveKeys.has(key)) cache.delete(key)
    }
  }
  const stableRectStyle = (
    paneId: string,
    x: number,
    y: number,
    w: number,
    h: number,
    maximized: boolean
  ): CSSProperties => {
    const cache = rectStyleCacheRef.current
    const hit = cache.get(paneId)
    if (
      hit &&
      hit.key.x === x &&
      hit.key.y === y &&
      hit.key.w === w &&
      hit.key.h === h &&
      hit.key.maximized === maximized
    ) {
      return hit.style
    }
    const style: CSSProperties = { left: x, top: y, width: w, height: h }
    cache.set(paneId, { key: { x, y, w, h, maximized }, style })
    return style
  }

  return (
    <div
      ref={stageRef}
      className={`flex-1 min-h-0 w-full relative ${
        maximizedPaneId ? 'overflow-hidden' : 'overflow-x-auto overflow-y-hidden'
      }`}
    >
      {geometry && (
        <div className="relative h-full" style={{ width: geometry.canvasW, minWidth: '100%' }}>
          {/* 关键：渲染顺序必须与布局树解耦。Electron <webview> 一旦被 DOM 重排（reparent）
              就会销毁重建 guest 进程——即使 React key 稳定也救不了。因此按 paneId 字典序
              固定 DOM 顺序，拖拽换位只更新绝对定位 style，绝不移动 DOM 节点。
              退休温存面板同层混排（同一 key 序列），退休 ↔ 复活仅改几何与透明度。 */}
          {unifiedKeys.map((paneId, index) => {
            const rect = liveRectByPaneId.get(paneId)
            const retiredEntry = retiredEntries.find(([, entry]) => entry.pane.id === paneId)?.[1]
            const pane = rect ? panes[paneId] : retiredEntry?.pane
            if (!pane) return null
            if (!rect && retiredEntry) {
              // 退休态：与 live 同一扁平层级渲染 FreePaneHost（绝不包额外容器——
              // 外层 div 结构变化即 DOM reparent，webview 销毁、温存期零重载失效），
              // 仅靠 rectStyle 收拢到画布角落近透明堆放（保持合成，不遮挡交互）。
              const corner = index % 4
              return (
                <FreePaneHost
                  key={paneId}
                  pane={retiredEntry.pane}
                  rectStyle={RETIRED_RECT_STYLES[corner]}
                  canClose={false}
                  zIndex={0}
                  suppressTransition={true}
                />
              )
            }
            if (!rect) return null
            const isMaximized = maximizedPaneId === rect.paneId
            const style = isMaximized
              ? stableRectStyle(
                  paneId,
                  STAGE_BLEED_X,
                  STAGE_BLEED_TOP,
                  geometry.innerW,
                  geometry.innerH,
                  true
                )
              : stableRectStyle(paneId, rect.x, rect.y, rect.w, rect.h, false)
            return (
              <FreePaneHost
                key={pane.id}
                pane={pane}
                rectStyle={style}
                canClose={canClose}
                zIndex={isMaximized ? 30 : maximizedPaneId ? 1 : 2}
                suppressTransition={isResizingSplit}
              />
            )
            })}
          {!maximizedPaneId && <FreeSplitHandles handles={geometry.rects.handles} />}
        </div>
      )}

      {/* 拖拽透明捕获遮罩：覆盖画布阻断底层误触，webview 压制由 body 属性样式承担 */}
      {dragActive && <div className="absolute inset-0 cursor-grabbing" style={{ zIndex: 40 }} />}
    </div>
  )
}

const FreePanePool = memo(FreePanePoolInner)
export default FreePanePool
