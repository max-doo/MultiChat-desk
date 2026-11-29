/**
 * Markdown 预览模式的块级 Git Gutter 外挂覆盖层（TipTap/BlockNote 内核迁移版）。
 *
 * 对照原版 WorkbenchGitGutterPlugin.tsx 逐行移植，差异只在数据源：
 * - diff 管线完全不变（extractMarkdownEnvelope → useGitLineDiff，>4000 行自动 Web Worker）；
 * - 块 ↔ diff 行区间对齐改走 facade getBlockMarkdownSpans()（binding 加载期 1:1 映射），
 *   原版的 patience/LIS/近似对齐机器整体退役（见 gitGutterMapping.ts 头注）；
 * - PendingInsert 排除语义保留（按 facade kind === 'pendingInsert' 过滤顶层块）；
 * - DOM 投影渲染结构/类名/删除三角 5px/标签让位规则/测量调度逐字对齐原版。
 *
 * 折叠联动差异（需报告主控的适配缺口）：
 *   原版经 isElementFoldHidden 隐藏被折叠块标记；迁移版接受可选
 *   isHiddenElement prop（默认实现沿用 data-wb-folded-hidden 属性口径）与
 *   foldChangeEventName prop（默认沿用 workbench:heading-fold-changed 事件名）——
 *   w7 折叠插件落地时按这两个适配点对接，不耦合 Lexical 命令体系。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { useGitLineDiff } from '../../../../hooks/useGitLineDiff'
import { extractMarkdownEnvelope } from '../core/envelope'
import { createBlockElementResolver } from './domResolver'
import {
  buildTopLevelLineSpans,
  computeBodyLineStarts,
  computeGutterBars,
  type GutterBar
} from './gitGutterMapping'

interface Props {
  /** 正文舞台容器（px-6 pt-6 pb-20 的相对定位层） */
  stageRef: React.RefObject<HTMLDivElement | null>
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  /** 折叠隐藏判定（w7 折叠插件适配点）；缺省沿用 data-wb-folded-hidden 口径 */
  isHiddenElement?: (element: HTMLElement) => boolean
  /** 折叠状态变化事件名（触发坐标重测）；缺省沿用 Lexical 版事件名 */
  foldChangeEventName?: string
}

const DEFAULT_FOLD_EVENT = 'workbench:heading-fold-changed'

function defaultIsHiddenElement(element: HTMLElement): boolean {
  if (element.dataset.wbFoldedHidden === 'true') return true
  return Boolean(element.closest('[data-wb-folded-hidden="true"]'))
}

export default function GitGutter({ stageRef, editor, facade, isHiddenElement, foldChangeEventName }: Props): JSX.Element | null {
  const activeFilePath = useWorkbenchStore(s => s.activeFilePath)
  const activeFileContent = useWorkbenchStore(s => s.activeFileContent)
  const gitBaselineContent = useWorkbenchStore(s => s.gitBaselineContent)
  const gitBaselineStatus = useWorkbenchStore(s => s.gitBaselineStatus)
  const gitBaselinePath = useWorkbenchStore(s => s.gitBaselinePath)

  const baselineBody = useMemo(
    () =>
      gitBaselineStatus === 'ok' &&
      typeof gitBaselineContent === 'string' &&
      gitBaselinePath === activeFilePath
        ? extractMarkdownEnvelope(gitBaselineContent).body
        : null,
    [gitBaselineStatus, gitBaselineContent, gitBaselinePath, activeFilePath]
  )
  const currentBody = useMemo(
    () => extractMarkdownEnvelope(activeFileContent).body,
    [activeFileContent]
  )

  // 复用 useGitLineDiff：超过 4,000 行自动派发至 Web Worker，避免主线程 Myers 阻塞
  const diff = useGitLineDiff(currentBody, { baselineOverride: baselineBody })

  const resolverRef = useRef<ReturnType<typeof createBlockElementResolver> | null>(null)
  if (!resolverRef.current) {
    resolverRef.current = createBlockElementResolver(editor, facade)
  }
  useEffect(() => {
    const resolver = resolverRef.current
    return () => resolver?.dispose()
  }, [])

  const [bars, setBars] = useState<GutterBar[]>([])
  const [positions, setPositions] = useState<Map<string, { top: number; height: number; left: number; kind: GutterBar['kind'] }>>(new Map())

  useEffect(() => {
    if (!diff.active || !activeFilePath) {
      setBars([])
      return
    }

    // 块级行区间：facade spans（完整文件字节坐标）→ 顶层块 body 行区间
    const spans = facade.getBlockMarkdownSpans()
    if (!spans) {
      setBars([])
      return
    }
    const envelope = extractMarkdownEnvelope(activeFileContent)
    const bodyStart = envelope.bom.length + (envelope.frontmatter?.length ?? 0)
    const lineStarts = computeBodyLineStarts(envelope.body)

    const topLevelIndexByKey = new Map<string, number>()
    for (const block of facade.topLevelBlocks()) {
      // PendingInsert 排除语义保留：暂存容器不参与 gutter 标记
      if (block.kind === 'pendingInsert') continue
      topLevelIndexByKey.set(block.key, block.topLevelIndex)
    }

    const lineSpans = buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    setBars(computeGutterBars(lineSpans, diff))
  }, [facade, activeFilePath, diff, activeFileContent])

  // 文件切换时立即清空，避免上一文档的标记闪现
  useEffect(() => {
    setBars([])
    setPositions(new Map())
    resolverRef.current?.invalidate()
  }, [activeFilePath])

  // 根据块 key 读取真实 DOM 坐标；先读后写，rAF 批量执行
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || bars.length === 0) {
      setPositions(new Map())
      return
    }

    const resolver = resolverRef.current
    if (!resolver) return
    const hiddenCheck = isHiddenElement ?? defaultIsHiddenElement
    const foldEvent = foldChangeEventName ?? DEFAULT_FOLD_EVENT

    let frameId = 0
    const measure = (): void => {
      const next = new Map<string, { top: number; height: number; left: number; kind: GutterBar['kind'] }>()
      const stageRect = stage.getBoundingClientRect()
      // 贴滚动容器右缘：stage 的 clientWidth 即 scroller 内容宽（不含滚动条），
      // 色条落在滚动条之前，与正文保持距离。
      const barLeft = Math.max(0, stage.clientWidth - 6)
      // 同一块可能被 added/modified 与 deleted 同时命中，叠加展示
      for (const bar of bars) {
        const el = resolver.resolveElement(bar.key)
        if (!el || hiddenCheck(el)) continue
        const rect = el.getBoundingClientRect()
        const key = `${bar.key}:${bar.kind}`
        next.set(key, {
          top: rect.top - stageRect.top,
          height: rect.height,
          left: barLeft,
          kind: bar.kind
        })
      }
      setPositions(next)
    }
    // 首帧直接测量：窗口被遮挡时 rAF 可能长时间不派发，不能让它阻塞首次投影
    measure()

    // 图片/公式加载或标题折叠会改变块位置，重算坐标
    const scheduleMeasure = (): void => {
      cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(measure)
    }
    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(stage)
    window.addEventListener(foldEvent, scheduleMeasure)
    return () => {
      cancelAnimationFrame(frameId)
      observer.disconnect()
      window.removeEventListener(foldEvent, scheduleMeasure)
    }
  }, [bars, stageRef, isHiddenElement, foldChangeEventName])

  const stage = stageRef.current
  if (!stage) return null

  // 同一节点同时命中修改/新增与删除锚点时，两个标签中心重合必然相撞：
  // 删除三角保留色块，标签让位给修改/新增（信息更具体）。
  const labelSuppressedKeys = new Set<string>()
  const markedNodeCounts = new Map<string, number>()
  for (const posKey of positions.keys()) {
    const nodeKey = posKey.slice(0, posKey.lastIndexOf(':'))
    markedNodeCounts.set(nodeKey, (markedNodeCounts.get(nodeKey) ?? 0) + 1)
  }
  for (const posKey of positions.keys()) {
    const sep = posKey.lastIndexOf(':')
    const nodeKey = posKey.slice(0, sep)
    if (posKey.endsWith(':deleted') && (markedNodeCounts.get(nodeKey) ?? 0) > 1) {
      labelSuppressedKeys.add(posKey)
    }
  }

  return createPortal(
    <div className="workbench-git-gutter-overlay" aria-hidden="true">
      {Array.from(positions.entries()).map(([key, pos]) => (
        <div
          key={key}
          className={`git-block-mark git-${pos.kind}`}
          style={{
            top: pos.top,
            left: pos.left,
            height: pos.kind === 'deleted' ? 5 : Math.max(pos.height, 4)
          }}
        >
          {!labelSuppressedKeys.has(key) && (
            <span className="git-block-label">
              {pos.kind === 'added' ? '新增' : pos.kind === 'modified' ? '修改' : '删除'}
            </span>
          )}
          <div className="git-block-bar" />
        </div>
      ))}
    </div>,
    stage
  )
}