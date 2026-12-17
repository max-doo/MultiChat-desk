import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { AppIcon } from '../icons/AppIcon'
import { WORKBENCH_HEADING_FOLD_CHANGED_EVENT } from './markdown/plugins/headingFoldLogic'
import { modShortcutLabel } from '../../utils/shortcutLabels'

export interface TocItem {
  /** 唯一标识，由调用方负责保证稳定（编辑器块 key 或 docx 段落索引）。 */
  key: string
  /** 1-9，与 Word outlineLevel + 1 / Markdown H1-H6 对齐。 */
  level: number
  /** 标题纯文本，悬停药丸里展示。 */
  title: string
  /** 该标题自身当前是否处于折叠状态 */
  isCollapsed?: boolean
  /** 该标题是否被某个祖先折叠标题隐藏 */
  isFoldHidden?: boolean
}

export interface TocFoldControls {
  foldableCount: number
  collapsedCount: number
  onFoldAll: () => void
  onUnfoldAll: () => void
}

interface Props {
  items: TocItem[]
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  /** 根据 item.key 反查渲染层 DOM，scrollspy 与点击定位都依赖。 */
  resolveElement: (key: string) => HTMLElement | null
  /** 点击目标标题前回调（例如自动展开被折叠的祖先章节） */
  onBeforeReveal?: (key: string) => void
  /** 悬停大纲轨道时在顶部出现的全量折叠/展开控制 */
  foldControls?: TocFoldControls
}

/**
 * 原位变形大纲轨道：透明贴左缘、静止为深度横线、hover 原位展开标题；
 * scrollspy 与点击定位依赖上层注入的 key → DOM 映射。
 */
export default function WorkbenchTocRail({
  items,
  scrollContainerRef,
  resolveElement,
  onBeforeReveal,
  foldControls
}: Props): JSX.Element | null {
  const [activeKey, setActiveKey] = useState<string>('')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const [isHoveringRail, setIsHoveringRail] = useState(false)
  const pulseTimerRef = useRef<number | null>(null)

  // 卸载时清理脉冲计时器，避免泄漏
  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current)
      }
    }
  }, [])

  // 仅保留未被祖先折叠隐藏的标题用于 ScrollSpy 二分查找，避免每帧滚动全量扫 DOM
  const visibleItems = useMemo(() => items.filter((item) => !item.isFoldHidden), [items])

  // ScrollSpy 滚动监听与当前阅读进度判定（有序标题二分查找 O(log H)）
  useEffect(() => {
    const container = scrollContainerRef?.current
    if (!container || visibleItems.length === 0) return

    let rafId = 0
    const resolveVisibleDom = (idx: number): HTMLElement | null => {
      if (idx < 0 || idx >= visibleItems.length) return null
      const dom = resolveElement(visibleItems[idx].key)
      if (!dom || dom.dataset.wbFoldedHidden === 'true') return null
      return dom
    }

    const updateActive = (): void => {
      rafId = 0
      const scrollTop = container.scrollTop
      const containerRect = container.getBoundingClientRect()
      // 视口上部 100px 黄金阅读感知线
      const threshold = scrollTop + 100

      let lo = 0
      let hi = visibleItems.length - 1
      let bestIdx = -1

      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        let v = mid
        let dom = resolveVisibleDom(v)
        let scannedRight = true
        while (!dom && v < hi) {
          v += 1
          dom = resolveVisibleDom(v)
        }
        if (!dom) {
          scannedRight = false
          v = mid - 1
          while (v >= lo && !dom) {
            dom = resolveVisibleDom(v)
            if (!dom) v -= 1
          }
        }
        if (!dom) break

        const domRect = dom.getBoundingClientRect()
        const relativeTop = scrollTop + (domRect.top - containerRect.top)
        if (relativeTop <= threshold) {
          bestIdx = v
          if (!scannedRight) break
          lo = v + 1
        } else {
          hi = scannedRight ? mid - 1 : v - 1
        }
      }

      if (bestIdx < 0) {
        for (let i = 0; i < visibleItems.length; i++) {
          if (resolveVisibleDom(i)) {
            bestIdx = i
            break
          }
        }
      }

      const currentKey = bestIdx >= 0 ? visibleItems[bestIdx].key : ''
      setActiveKey((prev) => (prev === currentKey ? prev : currentKey))
    }

    const onScroll = (): void => {
      if (rafId) return
      rafId = requestAnimationFrame(updateActive)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener(WORKBENCH_HEADING_FOLD_CHANGED_EVENT, onScroll)
    // 首次激活判定走 rAF 调度而非同步执行（工作台切换性能优化 1.5）：
    // updateActive 会读取容器与全部标题的布局矩形，文件切换的同步过程中
    // 这是一次强制排版（双链密集文档实测约 483ms）；延后到下一帧执行时，
    // 首帧排版已经完成，读取不再引发额外的整篇排版。
    if (!rafId) {
      rafId = requestAnimationFrame(updateActive)
    }

    return () => {
      container.removeEventListener('scroll', onScroll)
      window.removeEventListener(WORKBENCH_HEADING_FOLD_CHANGED_EVENT, onScroll)
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }
  }, [visibleItems, scrollContainerRef, resolveElement])

  // 点击平滑定位到小节，并附加脉冲高亮
  const handleHeadingClick = useCallback(
    (key: string) => {
      onBeforeReveal?.(key)
      const dom = resolveElement(key)
      const container = scrollContainerRef?.current
      if (!dom || !container) return

      const containerRect = container.getBoundingClientRect()
      const domRect = dom.getBoundingClientRect()
      const targetScrollTop = container.scrollTop + (domRect.top - containerRect.top) - 24
      container.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'smooth' })

      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current)
      }
      dom.classList.add('workbench-heading-pulse')
      pulseTimerRef.current = window.setTimeout(() => {
        dom.classList.remove('workbench-heading-pulse')
        pulseTimerRef.current = null
      }, 1400)
    },
    [onBeforeReveal, scrollContainerRef, resolveElement]
  )

  // 标题少于 2 个时不渲染，保持简洁不扰民
  if (items.length < 2) {
    return null
  }

  const allCollapsed = Boolean(
    foldControls && foldControls.foldableCount > 0 && foldControls.collapsedCount >= foldControls.foldableCount
  )
  const allExpanded = !foldControls || foldControls.collapsedCount === 0

  return (
    <aside
      className="absolute left-3.5 top-1/2 -translate-y-1/2 z-20 flex flex-col items-start pointer-events-auto select-none bg-transparent border-0 shadow-none outline-none max-h-[75vh]"
      aria-label="极简大纲导航"
      onMouseEnter={() => setIsHoveringRail(true)}
      onMouseLeave={() => {
        setIsHoveringRail(false)
        setHoveredIndex(null)
      }}
    >
      {/* 固定占位槽：悬停时平滑浮现双联微胶囊，避免整列大纲横线上下跳动 */}
      {foldControls && foldControls.foldableCount > 0 && (
        <div
          className={`w-0 overflow-visible h-[30px] mb-1 flex items-center shrink-0 origin-bottom-left transition-all duration-150 ease-out ${
            isHoveringRail
              ? 'opacity-100 pointer-events-auto translate-y-0 scale-100'
              : 'opacity-0 pointer-events-none translate-y-1 scale-95'
          }`}
        >
          <div
            className={`inline-flex items-center shrink-0 whitespace-nowrap rounded-full p-0.5 gap-0.5 bg-white/95 dark:bg-gray-800/95 reader-dark:bg-gray-800/95 ${
              isHoveringRail ? 'backdrop-blur-sm' : ''
            } shadow-[0_4px_20px_-2px_rgba(0,0,0,0.05),0_1px_4px_rgba(0,0,0,0.02)] dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.4),0_2px_6px_-1px_rgba(0,0,0,0.2)] reader-dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.4),0_2px_6px_-1px_rgba(0,0,0,0.2)] border border-black/[0.06] dark:border-white/10 reader-dark:border-white/10 text-caption font-medium text-text-primary dark:text-gray-100 reader-dark:text-gray-100`}
          >
            <button
              type="button"
              disabled={allCollapsed}
              onClick={(e) => {
                e.stopPropagation()
                foldControls.onFoldAll()
              }}
              title={`全部折叠 (${modShortcutLabel('[', { alt: true })})`}
              aria-label="全部折叠"
              className={`h-6 px-2 rounded-full inline-flex items-center gap-1 transition-colors ${
                allCollapsed
                  ? 'opacity-35 cursor-not-allowed'
                  : 'hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 cursor-pointer'
              }`}
            >
              <AppIcon name="unfold_less" size={14} className="text-text-secondary" />
              <span>全折</span>
            </button>
            <span className="w-px h-3.5 bg-black/10 dark:bg-white/10 reader-dark:bg-white/10" aria-hidden="true" />
            <button
              type="button"
              disabled={allExpanded}
              onClick={(e) => {
                e.stopPropagation()
                foldControls.onUnfoldAll()
              }}
              title={`全部展开 (${modShortcutLabel(']', { alt: true })})`}
              aria-label="全部展开"
              className={`h-6 px-2 rounded-full inline-flex items-center gap-1 transition-colors ${
                allExpanded
                  ? 'opacity-35 cursor-not-allowed'
                  : 'hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 cursor-pointer'
              }`}
            >
              <AppIcon name="unfold_more" size={14} className="text-text-secondary" />
              <span>
                全展{foldControls.collapsedCount > 0 ? ` (${foldControls.collapsedCount})` : ''}
              </span>
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col items-start w-auto flex-1 min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-2 -ml-2 py-2">
        {items.map((item, idx) => {
          const isHovered = hoveredIndex === idx
          const isActive = activeKey === item.key
          const isAdjacentAbove = hoveredIndex !== null && idx === hoveredIndex - 1
          const isAdjacentBelow = hoveredIndex !== null && idx === hoveredIndex + 1
          const isOther = hoveredIndex !== null && !isHovered

          // 根据层级决定静止线宽 (H1: 26px, H2: 18px, H3: 12px, H4+: 8px)
          const lineWidth =
            item.level === 1 ? '26px' : item.level === 2 ? '18px' : item.level === 3 ? '12px' : '8px'

          return (
            <div
              key={item.key}
              onClick={() => handleHeadingClick(item.key)}
              onMouseEnter={() => setHoveredIndex(idx)}
              className={`relative flex items-center justify-start cursor-pointer transition-all duration-200 ease-out ${
                isHovered ? 'h-[26px] my-[3px]' : 'h-[20px] my-[1px]'
              } ${isAdjacentAbove ? '-translate-y-[2px] scale-[0.96]' : ''} ${
                isAdjacentBelow ? 'translate-y-[2px] scale-[0.96]' : ''
              } ${
                isOther
                  ? 'opacity-35 scale-x-[0.92]'
                  : item.isFoldHidden && !isHovered
                    ? 'opacity-35'
                    : 'opacity-100'
              }`}
              title={item.title}
            >
              <div
                className={`inline-flex items-center justify-start rounded-full transition-all duration-200 ease-out origin-left whitespace-nowrap ${
                  isHovered
                    ? 'bg-white/95 dark:bg-gray-800/95 reader-dark:bg-gray-800/95 backdrop-blur-sm shadow-[0_4px_20px_-2px_rgba(0,0,0,0.05),0_1px_4px_rgba(0,0,0,0.02)] dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.4),0_2px_6px_-1px_rgba(0,0,0,0.2)] reader-dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.4),0_2px_6px_-1px_rgba(0,0,0,0.2)] border border-black/[0.06] dark:border-white/10 reader-dark:border-white/10 py-1 px-2.5 scale-[1.02]'
                    : 'bg-transparent py-0 px-1'
                }`}
              >
                {/* 静止态：左对齐横线（折叠标题右侧附微型圆点提示）；Hover 展开态：线段自然隐退，原位呈现标题 */}
                {!isHovered && (
                  <span className="inline-flex items-center shrink-0">
                    <span
                      className={`transition-all duration-200 ease-out shrink-0 rounded-full ${
                        isActive
                          ? 'bg-primary-fill h-[3.5px] shadow-[0_0_6px_rgba(59,130,246,0.35)] dark:shadow-[0_0_8px_rgba(59,130,246,0.5)] reader-dark:shadow-[0_0_8px_rgba(59,130,246,0.5)]'
                          : 'bg-slate-300 dark:bg-slate-600 reader-dark:bg-slate-600 h-[2.5px]'
                      }`}
                      style={{ width: lineWidth }}
                    />
                    {item.isCollapsed && (
                      <span
                        className="w-1 h-1 rounded-full bg-primary-fill/85 ml-1 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                )}

                {/* 原位展开的标题内容：不带多余蓝点，以纯净的 Hx 徽标开头（已折叠加 ▸ 标识） */}
                <div
                  className={`flex items-center gap-1.5 overflow-hidden transition-all duration-250 ease-out ${
                    isHovered
                      ? 'max-w-[260px] opacity-100 translate-x-0'
                      : 'max-w-0 opacity-0 -translate-x-2 pointer-events-none'
                  }`}
                >
                  {item.isCollapsed && (
                    <span className="text-tiny font-bold text-primary dark:text-blue-400 reader-dark:text-blue-400 shrink-0" aria-hidden="true">
                      ▸
                    </span>
                  )}
                  <span className="text-tiny font-mono px-1.5 py-0.5 rounded bg-blue-50 text-primary font-bold shrink-0 dark:bg-blue-950/60 dark:text-blue-300 reader-dark:bg-blue-950/60 reader-dark:text-blue-300">
                    H{item.level}
                  </span>
                  <span className="text-label font-medium text-text-primary dark:text-gray-100 reader-dark:text-gray-100 truncate">
                    {item.title}
                  </span>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}
