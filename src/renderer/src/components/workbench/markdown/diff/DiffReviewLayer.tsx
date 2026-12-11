/**
 * DiffReviewLayer —— Agent Diff Review 的审阅交互层。
 *
 * 三层 UI：
 * - hover 逐 hunk ✓/✗ 按钮：共享单一浮动覆盖层（portal 进 stage，DOM 覆盖层，
 *   不进文档 DOM——天然免疫文档模型生命周期问题）；
 * - 顶部审阅 pill：N 处变更 + 全部接受/全部拒绝/撤回（portal 进 pillHost，不随滚动）；
 * - frontmatter hunk 操作条：插在 frontmatter 面板之前（内联渲染，强制展开语义由装配层保证）。
 *
 * pill 导航（find 式定位）：
 * - ↑/↓ 箭头与计数文字按文档序循环跳转变更（fm 为最前节点），滚动居中；
 * - 首个跳转以视口中线为基准选最近目标（对齐浏览器 find 直觉）；有定位后以定位项为基准；
 * - 定位命中的 hunk 经 Decoration 通道持续点亮（nav-focus），直到跳转下一处或 hunk 消亡。
 *
 * 交互规则（设计 5.7）：
 * - hover 进 hunk 块或按钮区保持显示；移出两者即隐藏；编辑器滚动立即隐藏；
 * - 单行块（高 ≤42px）按钮垂直居中于右侧；多行块位于右下角；右缘内缩 8px；
 * - isNewFile / perHunkEnabled=false / conflict / readonly 时 hover 按钮不呈现；
 * - 全部拒绝有二次确认（会修改正文）；全部接受无需确认（不改正文，只收敛基线）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BlockNoteEditor } from '@blocknote/core'
import ConfirmModal from '../../../ConfirmModal'
import { AppIcon } from '../../../icons/AppIcon'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { createBlockElementResolver } from '../consumers/domResolver'
import type { DiffHunk, DiffReviewActions, FrontmatterHunk } from '../../../../utils/diffReviewContract'
import type { DiffReviewRecord } from '../../../../../../shared/types/diffReview'
import type { AttributedHunk, DiffProjectionData } from './diffProjectionTypes'
import { computeFrontmatterHunkLf } from './useDiffReviewComputation'
import { useDiffPillAnchorTop } from './useDiffPillAnchorTop'
import { setDiffProjectionActionOnTr } from './diffProjectionDecorations'

const SINGLE_LINE_BLOCK_HEIGHT_PX = 42
const RIGHT_INSET_PX = 8
const NOTICE_DISMISS_MS = 2600

export interface DiffReviewLayerProps {
  filePath: string
  data: DiffProjectionData | null
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  actions: DiffReviewActions
  undoDepth: number
  record: DiffReviewRecord | null
  conflicted: boolean
  readOnly: boolean
  /** 悬浮 pill 的宿主（滚动容器外的非滚动祖先）；未就绪不渲染 pill */
  pillHost: HTMLElement | null
  /** hover 覆盖层宿主（随内容滚动的 stage）；未就绪不渲染 hover 按钮 */
  stageRef: React.RefObject<HTMLDivElement | null>
  /**
   * fm 操作的防陈旧刷新数据源：点击时刻惰性读取当前 activeFileContent 与基线。
   * 渲染层捕获的 frontmatterHunk 是上一次 debounce 重算代际的产物——防抖窗口内
   * 点击会拿着过代际 currText 触发 staleness 误失效，fm 操作必须即时重提取。
   */
  getActiveFileContent: () => string
  getBaselineText: () => string | null
}

interface HoverState {
  hunkId: string
  top: number
  left: number
  singleLine: boolean
  /** 当前定位的锚元素（跨块 hunk 内 hover 移动时的重定位判据） */
  anchorTarget?: HTMLElement
}

/**
 * 从命中元素解析 diff hunk hover 归属与浮动按钮定位锚：
 * - 常规块/幽灵块：锚即带 `[data-diff-hunk]` 的元素本身；
 * - codeBlock（renderFrame 嵌套）：`[data-diff-hunk]` 落在内层 `.node-codeBlock`，
 *   而 `.mc-codeblock` 卡片另包含 header 与行号列——统一起锚到整张 `.mc-codeblock` 卡片，
 *   保证悬停 header/行号也能触发操作按钮且右缘对齐整卡。
 */
function resolveDiffHunkHoverTarget(el: Element | null): { hunkId: string; anchor: HTMLElement } | null {
  if (!el) return null
  const direct = el.closest('[data-diff-hunk]')
  if (direct instanceof HTMLElement) {
    const hunkId = direct.getAttribute('data-diff-hunk')
    if (hunkId) {
      const codeCard = direct.closest('.mc-codeblock')
      return { hunkId, anchor: codeCard instanceof HTMLElement ? codeCard : direct }
    }
  }
  const codeCard = el.closest('.mc-codeblock')
  if (codeCard instanceof HTMLElement) {
    const tagged = codeCard.querySelector('[data-diff-hunk]')
    if (tagged instanceof HTMLElement) {
      const hunkId = tagged.getAttribute('data-diff-hunk')
      if (hunkId) return { hunkId, anchor: codeCard }
    }
  }
  return null
}

function opNotice(reason: string | undefined): string {
  switch (reason) {
    case 'stale':
      return '内容已有新编辑，操作失效'
    case 'conflict':
      return '存在外部修改冲突'
    case 'readonly':
      return '只读状态'
    default:
      return '操作失败'
  }
}

export default function DiffReviewLayer(props: DiffReviewLayerProps): React.JSX.Element | null {
  const { filePath, data, editor, facade, actions, undoDepth, record, conflicted, readOnly, pillHost, stageRef, getActiveFileContent, getBaselineText } = props
  const [hover, setHover] = useState<HoverState | null>(null)
  const [confirmRejectAll, setConfirmRejectAll] = useState(false)
  const [confirmRejectNewFile, setConfirmRejectNewFile] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverRef = useRef<HoverState | null>(null)
  hoverRef.current = hover
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const pillAnchor = useDiffPillAnchorTop()
  const fmStripRef = useRef<HTMLDivElement | null>(null)
  const [focusHunkId, setFocusHunkId] = useState<string | null>(null)

  const isNewFile = record?.isNewFile === true
  const totalHunks = data ? data.hunks.length + (data.frontmatterHunk ? 1 : 0) : 0
  const hasChanges = totalHunks > 0 && !data?.truncated
  const operationsBlocked = conflicted || readOnly
  const interactiveHunksVisible = hasChanges && !isNewFile && !operationsBlocked

  const showNotice = useCallback((text: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    setNotice(text)
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      setNotice(null)
    }, NOTICE_DISMISS_MS)
  }, [])

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    },
    []
  )

  const resolver = useMemo(() => createBlockElementResolver(editor, facade), [editor, facade])
  useEffect(() => () => resolver.dispose(), [resolver])

  const hunksById = useMemo(() => {
    const map = new Map<string, AttributedHunk>()
    for (const hunk of data?.hunks ?? []) {
      map.set(hunk.id, hunk)
    }
    return map
  }, [data])

  // —— hover 显隐与定位 ——
  const computeAndShowHover = useCallback(
    (hunkId: string, target: HTMLElement) => {
      const stage = stageRef.current
      if (!stage) return
      const hunk = hunksById.get(hunkId)
      if (!hunk || !hunk.perHunkEnabled) {
        setHover(null)
        return
      }
      const stageRect = stage.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      const singleLine = rect.height <= SINGLE_LINE_BLOCK_HEIGHT_PX
      // 右上定位基准：右缘内缩 8px；单行垂直居中，多行右下角
      const overlayWidth = overlayRef.current?.offsetWidth ?? 60
      const overlayHeight = overlayRef.current?.offsetHeight ?? 24
      const top = singleLine
        ? rect.top - stageRect.top + rect.height / 2 - overlayHeight / 2
        : rect.bottom - stageRect.top - overlayHeight - 6
      const left = rect.right - stageRect.left - RIGHT_INSET_PX - overlayWidth
      setHover({ hunkId, top, left, singleLine, anchorTarget: target })
    },
    [stageRef, hunksById]
  )

  useEffect(() => {
    const root = resolver.rootDom()
    if (!root) return

    const onMouseOver = (event: MouseEvent): void => {
      const resolved = resolveDiffHunkHoverTarget(event.target instanceof Element ? event.target : null)
      if (resolved) {
        // 同 hunk 相邻块共享 hunkId：hover 在块间移动时重定位到当前块（跨块 hunk 的多块投影形态）
        if (hoverRef.current?.hunkId === resolved.hunkId && hoverRef.current.anchorTarget === resolved.anchor) return
        // 常规块锚为视觉染色层 .bn-block-content / React NodeView；codeBlock 经
        // resolveDiffHunkHoverTarget 统一锚到整张 .mc-codeblock 卡片。
        computeAndShowHover(resolved.hunkId, resolved.anchor)
        return
      }
      // 命中编辑器内非 hunk 区域：仅当指针也不在覆盖层上时隐藏
      if (!overlayRef.current?.contains(event.target as Node)) {
        setHover(null)
      }
    }

    root.addEventListener('mouseover', onMouseOver)
    return () => root.removeEventListener('mouseover', onMouseOver)
  }, [resolver, hunksById, computeAndShowHover])

  // 编辑器滚动立即隐藏（滚动中坐标失效，避免悬浮错位）
  useEffect(() => {
    const scrollContainer = stageRef.current?.closest('.wb-reader-canvas')
    if (!scrollContainer) return
    const onScroll = (): void => setHover(null)
    scrollContainer.addEventListener('scroll', onScroll, { passive: true })
    return () => scrollContainer.removeEventListener('scroll', onScroll)
  }, [stageRef])

  // 跨块 hunk 联动强调：hover 中的 hunk 其全部投影块（含幽灵 widget）同步点亮，
  // 给「操作将作用于整个 hunk」一个明确预告（原型 .hovered 语义）。
  // 必须经 meta-only 事务走 Decoration 通道（仓内禁止 DOM 直写 class 的实证禁令
  // 在本功能亲自复现：直写触发 MutationObserver 回读 → PM 每帧销毁重建染色元素，
  // 强调 class 随元素销毁永不可见，且形成自激循环）。
  useEffect(() => {
    // hover 按钮只在可交互投影呈现时出现；非交互态不做强调（无操作可预告）
    const emphasisHunkId = interactiveHunksVisible && hover ? hover.hunkId : null
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: emphasisHunkId })
    })
    return () => {
      // 清理时刻强调清零：组件卸载（文件切换/pill 消亡）时不留下游离强调态。
      // 常态 hover 迁移由下一轮 effect 的 hunkId 覆盖，这里的清零事务是幂等 no-op
      // （插件内同 id 早退）。
      editor.transact((tr) => {
        setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: null })
      })
    }
    // data 依赖：diff 重算重建装饰时强调态经插件状态延续（与 effect 重跑双保险）
  }, [hover, interactiveHunksVisible, data, editor])

  // —— pill 导航（find 式循环跳转） ——
  // fm 操作条在 conflict/readonly 时不渲染，此时不可滚动定位，退出导航节点序列
  const fmInNav = Boolean(data?.frontmatterHunk && !operationsBlocked)
  const navNodeIds = useMemo(() => {
    const ids: string[] = []
    if (fmInNav) ids.push('frontmatter')
    for (const hunk of data?.hunks ?? []) ids.push(hunk.id)
    return ids
  }, [data, fmInNav])

  const resolveNavTarget = useCallback(
    (id: string): HTMLElement | null => {
      if (id === 'frontmatter') return fmStripRef.current
      const root = resolver.rootDom()
      if (!root) return null
      const el = root.querySelector(`[data-diff-hunk="${CSS.escape(id)}"]`)
      if (!(el instanceof HTMLElement)) return null
      // 与 hover 定位同口径：codeBlock 锚到整张卡片，避免滚动后行号列压在视口外
      const codeCard = el.closest('.mc-codeblock')
      return codeCard instanceof HTMLElement ? codeCard : el
    },
    [resolver]
  )

  // 定位点亮经 Decoration 通道（与 hover 强调同构；仓内实证禁止 DOM 直写 class）
  useEffect(() => {
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'focus', hunkId: focusHunkId })
    })
    return () => {
      // 组件卸载（文件切换/pill 消亡）或 focus 迁移时清零；同 id 幂等早退
      editor.transact((tr) => {
        setDiffProjectionActionOnTr(tr, { type: 'focus', hunkId: null })
      })
    }
  }, [focusHunkId, data, editor])

  // 定位的 hunk 消亡（被接受/拒绝、外部重算）后自动解除点亮
  useEffect(() => {
    if (!focusHunkId) return
    if (!navNodeIds.includes(focusHunkId)) setFocusHunkId(null)
  }, [focusHunkId, navNodeIds])

  const stepFocus = useCallback(
    (forward: boolean) => {
      if (navNodeIds.length === 0) return
      let targetId: string
      const focusedIndex = focusHunkId ? navNodeIds.indexOf(focusHunkId) : -1
      if (focusedIndex >= 0) {
        // 有定位：以定位项为基准循环
        const delta = forward ? 1 : navNodeIds.length - 1
        targetId = navNodeIds[(focusedIndex + delta) % navNodeIds.length]
      } else {
        // 无定位：以滚动画布视口中线为基准选最近目标（对齐浏览器 find 的直觉）
        const canvas = stageRef.current?.closest('.wb-reader-canvas')
        const midline = canvas
          ? canvas.getBoundingClientRect().top + canvas.clientHeight / 2
          : window.innerHeight / 2
        const positions = navNodeIds.map((id) => ({
          id,
          top: resolveNavTarget(id)?.getBoundingClientRect().top ?? null
        }))
        if (forward) {
          const below = positions.find((p) => p.top !== null && p.top >= midline)
          targetId = below ? below.id : navNodeIds[0]
        } else {
          const above = [...positions].reverse().find((p) => p.top !== null && p.top < midline)
          targetId = above ? above.id : navNodeIds[navNodeIds.length - 1]
        }
      }
      setFocusHunkId(targetId)
      resolveNavTarget(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    },
    [navNodeIds, focusHunkId, resolveNavTarget, stageRef]
  )

  const focusedNavIndex = focusHunkId ? navNodeIds.indexOf(focusHunkId) : -1

  const runOp = useCallback(
    async (op: () => Promise<{ ok: boolean; reason?: string }>): Promise<void> => {
      setHover(null)
      const result = await op()
      if (!result.ok) {
        showNotice(opNotice(result.reason))
      }
    },
    [showNotice]
  )

  const acceptHunk = useCallback(
    (hunk: DiffHunk | FrontmatterHunk) => void runOp(() => actions.acceptHunk(filePath, hunk)),
    [actions, filePath, runOp]
  )
  const rejectHunk = useCallback(
    (hunk: DiffHunk | FrontmatterHunk) => void runOp(() => actions.rejectHunk(filePath, hunk)),
    [actions, filePath, runOp]
  )

  // fm strip 操作：点击时刻用当前 activeFileContent 即时重提取 fm hunk——
  // 渲染闭包里的 frontmatterHunk 是上一次 debounce 代际产物，直接使用在
  // 防抖窗口内必触发 staleness 误失效（端到端实证）。fm 规模极小，同步重算成本可忽略。
  const acceptFmHunk = useCallback(() => {
    const fresh = computeFrontmatterHunkLf(getBaselineText(), getActiveFileContent())
    if (!fresh) {
      showNotice('该变更已不存在')
      return
    }
    void runOp(() => actions.acceptHunk(filePath, fresh))
  }, [actions, filePath, runOp, getActiveFileContent, getBaselineText, showNotice])

  const rejectFmHunk = useCallback(() => {
    const fresh = computeFrontmatterHunkLf(getBaselineText(), getActiveFileContent())
    if (!fresh) {
      showNotice('该变更已不存在')
      return
    }
    void runOp(() => actions.rejectHunk(filePath, fresh))
  }, [actions, filePath, runOp, getActiveFileContent, getBaselineText, showNotice])

  const acceptAll = useCallback(() => void runOp(() => actions.acceptAll(filePath)), [actions, filePath, runOp])
  const undo = useCallback(() => void runOp(() => actions.undoLastOperation(filePath)), [actions, filePath, runOp])

  // Ctrl+Alt+Z 撤回的监听已全局化到 diffReviewStore 模块级单例（撤回"最近一次审阅操作"，
  // 与文件是否打开无关——拒绝新建文件后 pill/标签消失的链路由此可达）；
  // 层内按挂载实例监听会让多面板场景同一按键多重触发，故不再保留本地绑定。

  // —— hover 覆盖层（portal 进 stage） ——
  const stage = stageRef.current
  const hoverOverlay =
    stage && interactiveHunksVisible
      ? createPortal(
          <div
            ref={overlayRef}
            className={`mc-diff-hunk-actions${hover ? ' visible' : ''}`}
            style={
              hover
                ? { top: hover.top, left: hover.left }
                : { top: -9999, left: -9999 }
            }
            onMouseLeave={(event) => {
              // 移出按钮区：若回落到 hunk 块（含 codeBlock header/行号）上保持，否则隐藏
              const related = event.relatedTarget instanceof Element ? event.relatedTarget : null
              if (resolveDiffHunkHoverTarget(related)) return
              setHover(null)
            }}
          >
            <button
              type="button"
              className="mc-pending-btn mc-pending-accept"
              aria-label="接受"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const hunk = hover ? hunksById.get(hover.hunkId) : undefined
                if (hunk) acceptHunk(hunk)
              }}
            >
              ✓
            </button>
            <button
              type="button"
              className="mc-pending-btn mc-pending-reject"
              aria-label="拒绝"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const hunk = hover ? hunksById.get(hover.hunkId) : undefined
                if (hunk) rejectHunk(hunk)
              }}
            >
              ✗
            </button>
          </div>,
          stage
        )
      : null

  // —— frontmatter hunk 操作条（内联渲染于面板区域） ——
  const fmStrip =
    data?.frontmatterHunk && !operationsBlocked ? (
      <div
        ref={fmStripRef}
        className={`mc-diff-fm-strip${focusHunkId === 'frontmatter' ? ' mc-diff-fm-nav-focus' : ''}`}
        data-diff-fm-strip="true"
      >
        <span className="mc-diff-fm-badge">frontmatter</span>
        <button
          type="button"
          className="mc-pending-btn mc-pending-accept"
          aria-label="接受 frontmatter 变更"
          onClick={acceptFmHunk}
        >
          ✓
        </button>
        <button
          type="button"
          className="mc-pending-btn mc-pending-reject"
          aria-label="拒绝 frontmatter 变更"
          onClick={rejectFmHunk}
        >
          ✗
        </button>
      </div>
    ) : null

  // —— 顶部 pill（portal 进 pillHost） ——
  const pill =
    pillHost && hasChanges && record
      ? createPortal(
          <div
            ref={pillAnchor.pillRef}
            className="mc-diff-review-pill"
            data-diff-review-pill="true"
            style={pillAnchor.top !== null ? { top: pillAnchor.top } : undefined}
          >
            <button
              type="button"
              className="mc-diff-pill-count"
              title="下一个变更"
              onClick={() => stepFocus(true)}
            >
              {focusedNavIndex >= 0 ? `${focusedNavIndex + 1} / ${totalHunks}` : totalHunks} 处变更
            </button>
            <button
              type="button"
              className="mc-diff-pill-nav"
              title="上一个变更"
              aria-label="上一个变更"
              onClick={() => stepFocus(false)}
            >
              <AppIcon name="keyboard_arrow_up" size={16} />
            </button>
            <button
              type="button"
              className="mc-diff-pill-nav"
              title="下一个变更"
              aria-label="下一个变更"
              onClick={() => stepFocus(true)}
            >
              <AppIcon name="keyboard_arrow_down" size={16} />
            </button>
            {notice ? <span className="mc-diff-pill-notice">{notice}</span> : null}
            <button
              type="button"
              className="mc-diff-pill-btn mc-diff-pill-accept"
              disabled={operationsBlocked}
              onClick={acceptAll}
            >
              ✓ 全部接受
            </button>
            <button
              type="button"
              className="mc-diff-pill-btn mc-diff-pill-reject"
              disabled={operationsBlocked}
              onClick={() => {
                if (isNewFile) {
                  setConfirmRejectNewFile(true)
                } else {
                  setConfirmRejectAll(true)
                }
              }}
            >
              ✗ 全部拒绝
            </button>
            <span className="mc-diff-pill-sep" aria-hidden="true" />
            <button
              type="button"
              className="mc-diff-pill-btn mc-diff-pill-undo"
              disabled={undoDepth <= 0}
              onClick={undo}
            >
              ↶
            </button>
          </div>,
          pillHost
        )
      : null

  const fileName = filePath.split(/[\\/]/).pop() ?? filePath

  return (
    <>
      {fmStrip}
      {hoverOverlay}
      {pill}
      {confirmRejectAll && (
        <ConfirmModal
          isOpen
          title="全部拒绝"
          message={`将把「${fileName}」的全部未审阅变更回退到审阅前状态。`}
          confirmText="全部拒绝"
          cancelText="取消"
          type="warning"
          onConfirm={() => {
            setConfirmRejectAll(false)
            void runOp(() => actions.rejectAll(filePath))
          }}
          onCancel={() => setConfirmRejectAll(false)}
        />
      )}
      {confirmRejectNewFile && (
        <ConfirmModal
          isOpen
          title="拒绝新建文件"
          message={`将删除新建文件「${fileName}」。`}
          confirmText="删除文件"
          cancelText="取消"
          type="warning"
          onConfirm={() => {
            setConfirmRejectNewFile(false)
            void runOp(() => actions.rejectAll(filePath))
          }}
          onCancel={() => setConfirmRejectNewFile(false)}
        />
      )}
    </>
  )
}
