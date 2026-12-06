/**
 * DiffProjectionPlugin —— 纯展示投影编排宿主（统一实施文档 3.8/2.3）。
 *
 * 装配层职责（store 依赖只允许出现在这里，markdown/diff 其余文件保持 store-free）：
 * - 读取 diffReviewStore 的记录缓存（baseline 数据源）与撤销深度；
 * - 调 useDiffProjection 驱动 diff 计算与 PM decoration 重建；
 * - 挂载 DiffReviewLayer（hover 逐 hunk 按钮 + 顶部 pill + frontmatter hunk 操作条）。
 *
 * 挂载点：WorkbenchEditor 的 markdown 分支（preview 模式）。projection 数据流：
 * store 记录（baseline）+ activeFileContent → 700ms debounce diff → 块归属/词级映射
 * → meta-only 事务驱动 DecorationSet 重建；交互层消费同一数据。
 */

import { useEffect, useMemo } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import { useSurfaceActive, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { useDiffReviewStore } from '../../../../store/diffReviewStore'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import DiffReviewLayer from './DiffReviewLayer'
import { useDiffProjection } from './useDiffProjection'

/** 工作区根 + 相对路径 → 规范化绝对键（posix 风格分隔符，与 diffReviewStore 键空间对齐） */
export function normalizeDiffReviewAbsolutePath(workspaceRoot: string, relativePath: string): string {
  const root = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const rel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return `${root}/${rel}`
}

export interface DiffProjectionPluginProps {
  /** 工作区相对路径（posix 或原始分隔符均可，内部归一） */
  filePath: string
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  pillHost: HTMLElement | null
  stageRef: React.RefObject<HTMLDivElement | null>
}

export default function DiffProjectionPlugin(props: DiffProjectionPluginProps): React.JSX.Element | null {
  const { filePath, editor, facade, pillHost, stageRef } = props
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const saveStatus = useWorkbenchStore((s) => s.saveStatus)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)

  const absoluteKey = useMemo(
    () => (workspacePath ? normalizeDiffReviewAbsolutePath(workspacePath, filePath) : null),
    [workspacePath, filePath]
  )

  const ensureRecord = useDiffReviewStore((s) => s.ensureRecord)
  const publishDiffSignal = useDiffReviewStore((s) => s.publishDiffSignal)
  const record = useDiffReviewStore((s) => (absoluteKey ? (s.records[absoluteKey] ?? undefined) : undefined))
  const undoDepth = useDiffReviewStore((s) => (absoluteKey ? (s.undoDepths[absoluteKey] ?? 0) : 0))
  const acceptHunk = useDiffReviewStore((s) => s.acceptHunk)
  const rejectHunk = useDiffReviewStore((s) => s.rejectHunk)
  const acceptAll = useDiffReviewStore((s) => s.acceptAll)
  const rejectAll = useDiffReviewStore((s) => s.rejectAll)
  const undoLastOperation = useDiffReviewStore((s) => s.undoLastOperation)

  const actions = useMemo(
    () => ({ acceptHunk, rejectHunk, acceptAll, rejectAll, undoLastOperation }),
    [acceptHunk, rejectHunk, acceptAll, rejectAll, undoLastOperation]
  )

  // 记录加载（幂等）：workspace 上下文确定后即拉取
  useEffect(() => {
    if (!absoluteKey || !workspacePath) return
    ensureRecord(absoluteKey, workspacePath)
  }, [absoluteKey, workspacePath, ensureRecord])

  // 卸载/换文件时释放派生缓存
  useEffect(() => {
    return () => {
      if (!absoluteKey) return
      useDiffReviewStore.getState().releaseFile(absoluteKey)
    }
  }, [absoluteKey])

  const conflicted = saveStatus === 'conflict'
  // 保活隐藏视图暂停 diff 链（统一实施文档外补充——保活 2.5「隐藏即惰性」）：
  // 冻结态的 activeFileContent 恒不变，隐藏期唯一变化源是 record（基线）——
  // 而基线变化几乎必然伴随磁盘重载，隐藏期按旧内容重算恒为浪费性投影；
  // 重新激活时 paused 回落触发一次重算，与 DiffReviewSourcePillHost 同一语义。
  const surfaceActive = useSurfaceActive()

  const data = useDiffProjection({
    activeFileContent,
    // 无记录（null）语义：装配层不挂载计算链——传 undefined 让 hook 走清空路径
    baselineText: record ? record.baselineText : undefined,
    editor,
    facade,
    conflicted,
    paused: !surfaceActive,
    publishDiffSignal: (signal) => {
      if (!absoluteKey) return
      publishDiffSignal(absoluteKey, signal)
    }
  })

  if (!absoluteKey || !record) return null

  return (
    <DiffReviewLayer
      filePath={absoluteKey}
      data={data}
      editor={editor}
      facade={facade}
      actions={actions}
      undoDepth={undoDepth}
      record={record}
      conflicted={conflicted}
      readOnly={activeFileReadOnly}
      pillHost={pillHost}
      stageRef={stageRef}
      getActiveFileContent={() => wbStoreApi.getState().activeFileContent}
      getBaselineText={() => record.baselineText}
    />
  )
}
