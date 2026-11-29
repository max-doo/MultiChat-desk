/**
 * Workbench 极简原位变形 Markdown 大纲导航（TipTap/BlockNote 内核迁移版）。
 *
 * 对照原版 WorkbenchMinimalToc.tsx 逐行移植：
 * - UI 复用共享器件 WorkbenchTocRail（docx 同用），本组件只负责数据源与 DOM 解析；
 * - 标题扫描改为 facade.getHeadingTree()（flat DFS 序，level/text 直出），
 *   200ms 防抖重建与结果浅比较 dedupe 语义保留；
 * - key → DOM 解析经 consumers/domResolver（data-id 查询），scrollspy 与点击定位不变。
 *
 * 折叠联动差异（需报告主控的适配缺口）：
 *   原版的折叠体系是 Lexical 内核耦合（WORKBENCH_FOLD/UNFOLD_ALL_HEADINGS_COMMAND、
 *   getEditorHeadingFoldSnapshot、WORKBENCH_HEADING_FOLD_CHANGED_EVENT）。
 *   迁移版不耦合该命令体系，改为可选 foldAdapter prop 注入：
 *   有 adapter → 折叠徽标/隐藏态/全折全展控制/点击自动展开 全部生效；
 *   无 adapter → 折叠 UI 整体不出现（纯大纲），w7 折叠插件落地时实现此接口对接。
 */
import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import WorkbenchTocRail, { type TocFoldControls, type TocItem } from '../../WorkbenchTocRail'
import { createBlockElementResolver } from './domResolver'

/** 折叠态快照（key 为 facade 块 key；与 Lexical 版 HeadingFoldSnapshot 同构） */
export interface TocFoldSnapshot {
  foldableCount: number
  collapsedCount: number
  collapsedKeys: ReadonlySet<string>
  hiddenKeys: ReadonlySet<string>
}

/** 折叠体系适配口（w7 折叠插件实现并注入） */
export interface TocFoldAdapter {
  getSnapshot(): TocFoldSnapshot
  foldAll(): void
  unfoldAll(): void
  /** 点击跳转前展开该标题的被折叠祖先（原版 WORKBENCH_REVEAL_NODE_COMMAND 语义） */
  revealBlock(key: string): void
  /** 订阅折叠状态变化；返回退订函数 */
  subscribe(listener: () => void): () => void
}

interface Props {
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  foldAdapter?: TocFoldAdapter
}

/** facade 标题树 → TocItem 序列（空标题过滤，与原版一致） */
export function headingsToTocItems(
  headings: { key: string; level: number; text: string }[]
): TocItem[] {
  const items: TocItem[] = []
  for (const heading of headings) {
    const title = heading.text.trim()
    if (!title) continue
    items.push({ key: heading.key, level: heading.level, title })
  }
  return items
}

export default function MinimalToc({ scrollContainerRef, editor, facade, foldAdapter }: Props): JSX.Element | null {
  const [headings, setHeadings] = useState<TocItem[]>([])
  const [foldSnapshot, setFoldSnapshot] = useState<TocFoldSnapshot | null>(() =>
    foldAdapter ? foldAdapter.getSnapshot() : null
  )

  // editor/facade 身份跟随文件切换重建（useCreateBlockNote deps=[activeFilePath]）——
  // resolver 必须 useMemo 跟随换绑；useRef 一次性捕获会让 key→DOM 解析永远落在
  // 首个编辑器已 detached 的 DOM 上（文件切换后 TOC 跳转静默失效的实锤根因）。
  const resolver = useMemo(() => createBlockElementResolver(editor, facade), [editor, facade])
  useEffect(() => () => resolver.dispose(), [resolver])

  // 扫描与监听所有标题块（200ms 防抖重建；浅比较避免重复渲染——逐字对齐原版语义）
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null

    const updateHeadings = (): void => {
      const items = headingsToTocItems(facade.getHeadingTree())
      setHeadings((prev) => {
        if (
          prev.length === items.length &&
          prev.every(
            (item, idx) =>
              item.key === items[idx].key &&
              item.level === items[idx].level &&
              item.title === items[idx].title
          )
        ) {
          return prev
        }
        return items
      })
    }

    const scheduleUpdate = (): void => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        updateHeadings()
      }, 200)
    }

    updateHeadings()
    // 原版用 dirty 节点祖先检查做「仅标题相关变更才重建」的性能裁剪；
    // facade onDocumentChange 无 dirty 信息，防抖窗口已摊薄成本（200ms 内连打合一），
    // 全量扫描本身 O(块数)——可接受的语义等价降级。
    const unsubscribe = facade.onDocumentChange(scheduleUpdate)

    return () => {
      unsubscribe()
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
    }
  }, [facade])

  useEffect(() => {
    if (!foldAdapter) {
      setFoldSnapshot(null)
      return
    }
    const syncFoldSnapshot = (): void => {
      setFoldSnapshot(foldAdapter.getSnapshot())
    }
    syncFoldSnapshot()
    return foldAdapter.subscribe(syncFoldSnapshot)
  }, [foldAdapter])

  const tocItems = useMemo<TocItem[]>(
    () =>
      headings.map((item) => ({
        ...item,
        isCollapsed: foldSnapshot?.collapsedKeys.has(item.key) ?? false,
        isFoldHidden: foldSnapshot?.hiddenKeys.has(item.key) ?? false
      })),
    [headings, foldSnapshot]
  )

  const foldControls = useMemo<TocFoldControls | undefined>(() => {
    if (!foldAdapter || !foldSnapshot || foldSnapshot.foldableCount <= 0) return undefined
    return {
      foldableCount: foldSnapshot.foldableCount,
      collapsedCount: foldSnapshot.collapsedCount,
      onFoldAll: () => foldAdapter.foldAll(),
      onUnfoldAll: () => foldAdapter.unfoldAll()
    }
  }, [foldAdapter, foldSnapshot])

  const resolveElement = useCallback(
    (key: string): HTMLElement | null => resolver.resolveElement(key),
    [resolver]
  )

  const handleBeforeReveal = useCallback(
    (key: string): void => {
      foldAdapter?.revealBlock(key)
    },
    [foldAdapter]
  )

  return (
    <WorkbenchTocRail
      items={tocItems}
      scrollContainerRef={scrollContainerRef}
      resolveElement={resolveElement}
      onBeforeReveal={foldAdapter ? handleBeforeReveal : undefined}
      foldControls={foldControls}
    />
  )
}
