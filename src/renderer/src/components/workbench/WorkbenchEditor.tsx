import { memo, useMemo, useCallback, useState, useRef, useEffect, useSyncExternalStore } from 'react'

import { isNewTabPath, isWebTabPath, useWorkbenchStore } from '../../store/workbenchStore'
import { useAnnotationStore } from '../../store/annotationStore'
import { parseMarkdownWithFrontmatter } from './markdown/core/envelope'
import MarkdownEditor from './markdown/MarkdownEditor'
import WorkbenchSourceToolbar from './WorkbenchSourceToolbar'
import { AppIcon } from '../icons/AppIcon'
import FrontmatterPanel from './FrontmatterPanel'
import WorkbenchLinkRelationsPanel from './WorkbenchLinkRelationsPanel'
import WorkbenchTitleBar from './WorkbenchTitleBar'
import WorkbenchSourceEditor from './WorkbenchSourceEditor'
import type { WorkbenchSourceEditorHandle } from './WorkbenchSourceEditor'
import WorkbenchCodePreview from './WorkbenchCodePreview'
import WorkbenchImagePreview from './WorkbenchImagePreview'
import WorkbenchPdfPreview from './WorkbenchPdfPreview'
import WorkbenchDocxDocument from './docx-edit/WorkbenchDocxDocument'
import WorkbenchXlsxDocument from './WorkbenchXlsxDocument'
import WorkbenchPptxPreview from './WorkbenchPptxPreview'
import WorkbenchMindmapFileEditor from './WorkbenchMindmapFileEditor'
import WorkbenchDocxCard from './WorkbenchDocxCard'
import WorkbenchStatusPill from './WorkbenchStatusPill'
import WorkbenchFindReplaceBar from './WorkbenchFindReplaceBar'
import {
  createHeadingFoldAdapter,
  revealRangeInMarkdownEditor,
  type HeadingFoldAdapterInternal
} from './markdown/plugins'
import {
  getActiveMarkdownKernelSnapshot,
  subscribeActiveMarkdownKernel
} from './markdown/MarkdownEditor'
import { WorkbenchToolbar } from './markdown/toolbar'
import { GitGutter, MarginNotes, MinimalToc, SelectionMenuBridge } from './markdown/consumers'
import DiffProjectionPlugin from './markdown/diff/DiffProjectionPlugin'
import { normalizeDiffReviewAbsolutePath } from './markdown/diff/DiffProjectionPlugin'
import DiffReviewSourcePill from './markdown/diff/DiffReviewSourcePill'
import { useDiffReviewComputation } from './markdown/diff/useDiffReviewComputation'
import { useDiffReviewStore } from '../../store/diffReviewStore'
import { splitSectionsLf } from '../../utils/diffSurgery'
import { MarkdownDarkCanvasProvider } from './markdown/darkCanvasContext'
import { useWorkbenchSnapshotUndo } from '../../hooks/useWorkbenchSnapshotUndo'
import {
  readEditorScroll,
  rememberEditorScroll
} from './workbenchEditorScroll'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'

/**
 * 外壳说明：本文件只保留外壳逻辑——文件分类路由 / wysiwyg-source 模式切换 / 查找替换 /
 * 滚动恢复 / 主题与宽度 / frontmatter 桥接。
 * markdown 富文本内核为 markdown/MarkdownEditor（BlockNote/TipTap 内核）。
 */

const selectFrontmatterSlice = (state: { activeFileContent: string }): string | null =>
  parseMarkdownWithFrontmatter(state.activeFileContent).frontmatter

/**
 * 独立订阅 frontmatter 切片：正文编辑不改变 frontmatter 字符串引用，
 * 避免每 250ms 写回触发 WorkbenchEditor 全量重渲染。
 */
const WorkbenchFrontmatterSection = memo(function WorkbenchFrontmatterSection({
  activeFilePath
}: {
  activeFilePath: string
}): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const parsedFrontmatter = useWorkbenchStore(selectFrontmatterSlice)
  const updateActiveContent = useWorkbenchStore((s) => s.updateActiveContent)
  const gitBaselineContent = useWorkbenchStore((s) => s.gitBaselineContent)
  const gitBaselineStatus = useWorkbenchStore((s) => s.gitBaselineStatus)
  const gitBaselinePath = useWorkbenchStore((s) => s.gitBaselinePath)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)

  // Agent diff 审阅的 fm hunk 存在时面板强制展开（设计 5.7）：
  // 与投影层同口径的纯文本比对（LF 归一化两侧 frontmatter 块），
  // 比消费 fm hunk 更准——截断（unknown）场景下直比结果依然正确
  const diffReviewAbsoluteKey = useMemo(
    () => (workspacePath && activeFilePath ? normalizeDiffReviewAbsolutePath(workspacePath, activeFilePath) : null),
    [workspacePath, activeFilePath]
  )
  const diffReviewBaseline = useDiffReviewStore((s) =>
    diffReviewAbsoluteKey ? (s.records[diffReviewAbsoluteKey]?.baselineText ?? null) : null
  )
  const diffReviewRecordPresent = useDiffReviewStore((s) =>
    diffReviewAbsoluteKey ? s.records[diffReviewAbsoluteKey] != null : false
  )
  const fmHasReviewDiff = useMemo(() => {
    if (!diffReviewRecordPresent) return false
    // 与投影层同口径：splitSectionsLf（w3 手术 staleness 校验同源）——
    // 定界行之间的纯内容、LF 归一、恒单尾换行规范化。
    // parsedFrontmatter 本身就是以 --- 起始的 fm 整块，单独喂给 splitSectionsLf
    // 的 fm 提取结果与整文件输入一致（body 不参与 fm 提取）——无需订阅全文。
    return splitSectionsLf(diffReviewBaseline ?? '').fm !== splitSectionsLf(parsedFrontmatter ?? '').fm
  }, [diffReviewRecordPresent, diffReviewBaseline, parsedFrontmatter])

  const frontmatterGitModified = useMemo(() => {
    if (
      gitBaselineStatus !== 'ok' ||
      gitBaselineContent === null ||
      gitBaselinePath !== activeFilePath
    ) {
      return false
    }
    const baselineFm = parseMarkdownWithFrontmatter(gitBaselineContent).frontmatter
    // baseline 已 LF 归一化，activeFileContent 保留磁盘原始换行：两侧统一再比
    const normalize = (value: string | null): string | null =>
      value === null ? null : value.replace(/\r\n?/g, '\n')
    return normalize(baselineFm) !== normalize(parsedFrontmatter)
  }, [gitBaselineStatus, gitBaselineContent, gitBaselinePath, activeFilePath, parsedFrontmatter])

  // 面板编辑 frontmatter 后：拼回正文（保留前导 BOM）；新内核经信封比对走
  // 「仅 frontmatter 变化」快进路径（不重载整篇、保护选区）
  const handleFrontmatterChange = useCallback(
    (nextFrontmatter: string | null) => {
      const currentContent = wbStoreApi.getState().activeFileContent
      const { bom, markdownBody } = parseMarkdownWithFrontmatter(currentContent)
      const next = bom + (nextFrontmatter || '') + markdownBody
      if (next === currentContent) return
      window.dispatchEvent(
        new CustomEvent('workbench:frontmatter-changed', {
          detail: { frontmatter: nextFrontmatter, paneId: wbStoreApi.getState().paneId }
        })
      )
      updateActiveContent(next)
    },
    [updateActiveContent]
  )

  return (
    <FrontmatterPanel
      frontmatter={parsedFrontmatter}
      filePath={activeFilePath}
      onChange={handleFrontmatterChange}
      gitModified={frontmatterGitModified}
      forceExpanded={fmHasReviewDiff}
    />
  )
})

/**
 * 大文档（>2MB 固定源码模式）审阅降级通道的 pill 宿主（统一实施文档 5.2）：
 * 大文档无预览编辑器实例即无逐 hunk 投影与操作，审阅 pill 挂载到源码编辑器分支，
 * 提供文件级批量操作（全部接受/全部拒绝/撤回）消灭 badge 死端。
 * hunk 计数尽力而为——diff 熔断（1MiB 上限，大文档几乎必然命中）时计数不可得，
 * 但批量手术是文本行区间操作、不依赖编辑器投影，pill 照常提供操作入口。
 * 本宿主是唯一允许触碰 diffReviewStore 的源码分支装配点。
 */
const DiffReviewSourcePillHost = memo(function DiffReviewSourcePillHost({
  activeFilePath
}: {
  activeFilePath: string
}): JSX.Element | null {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const saveStatus = useWorkbenchStore((s) => s.saveStatus)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)

  const absoluteKey = useMemo(
    () => (workspacePath ? normalizeDiffReviewAbsolutePath(workspacePath, activeFilePath) : null),
    [workspacePath, activeFilePath]
  )

  const ensureRecord = useDiffReviewStore((s) => s.ensureRecord)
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

  useEffect(() => {
    if (!absoluteKey || !workspacePath) return
    ensureRecord(absoluteKey, workspacePath)
  }, [absoluteKey, workspacePath, ensureRecord])

  useEffect(() => {
    return () => {
      if (!absoluteKey) return
      useDiffReviewStore.getState().releaseFile(absoluteKey)
    }
  }, [absoluteKey])

  // 大文档降级通道不做消亡信号回写（5.2：truncated 产物严禁驱动消亡判定，
  // 大文档几乎必然熔断；消亡清理由主进程惰性检测承担）
  const sections = useDiffReviewComputation({
    activeFileContent,
    baselineText: record ? record.baselineText : undefined,
    paused: saveStatus === 'conflict'
  })

  if (!absoluteKey || !record) return null

  const totalHunks =
    sections && !sections.truncated
      ? sections.bodyHunks.length + (sections.frontmatterHunk ? 1 : 0)
      : null

  return (
    <DiffReviewSourcePill
      filePath={absoluteKey}
      totalHunks={totalHunks}
      isNewFile={record.isNewFile}
      undoDepth={undoDepth}
      conflicted={saveStatus === 'conflict'}
      readOnly={activeFileReadOnly}
      actions={actions}
    />
  )
})

interface WorkbenchEditorProps {
  isActive?: boolean
}

function WorkbenchEditor({ isActive = true }: WorkbenchEditorProps): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeTabPath = useWorkbenchStore((s) => s.activeTabPath)
  const activeFileCategory = useWorkbenchStore((s) => s.activeFileCategory)
  const activeFileDataUrl = useWorkbenchStore((s) => s.activeFileDataUrl)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const hasOtherTextContent = useWorkbenchStore((s) =>
    s.activeFileCategory === 'other' ? s.activeFileContent.length > 0 : false
  )
  const editorMode = useWorkbenchStore((s) => s.editorMode)
  const contentWidth = useWorkbenchStore((s) => s.contentWidth)
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const isMarkdownDark = markdownBackgroundTheme === 'dark'
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const createUntitledNote = useWorkbenchStore((s) => s.createUntitledNote)
  const setQuickOpenOpen = useWorkbenchStore((s) => s.setQuickOpenOpen)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const saveActiveFile = useWorkbenchStore((s) => s.saveActiveFile)
  const lightPreviewSurface = useWorkbenchStore((s) => s.lightPreviewSurface)

  const wysiwygScrollRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const restoringWysiwygScrollRef = useRef(false)
  const sourceEditorRef = useRef<WorkbenchSourceEditorHandle>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findReplaceFocus, setFindReplaceFocus] = useState(false)
  // 浮动锚元素（article 容器）——floatingAnchorElem 契约：
  // 浮动工具栏/表格菜单/标题折叠按钮的定位参照与 portal 锚，回调 ref state 化捕获
  const [floatingAnchorElem, setFloatingAnchorElem] = useState<HTMLDivElement | null>(null)
  // 审阅 pill 的宿主（编辑器根容器：不随正文滚动）
  const [editorRootElem, setEditorRootElem] = useState<HTMLDivElement | null>(null)
  // 源码模式根容器：仅用于判断 Ctrl+Z 焦点归属（不承担审阅 pill 锚点）
  const [sourceRootElem, setSourceRootElem] = useState<HTMLDivElement | null>(null)
  // 标题折叠适配器 per-pane 实例：MarkdownHeadingFoldInteractions 挂载后接管，
  // MinimalToc 经同一实例联动（模块单例会在多 pane 并存时跨 pane 串绑）
  const headingFoldAdapter = useMemo(
    () => createHeadingFoldAdapter() as HeadingFoldAdapterInternal,
    []
  )

  // 活动 markdown 内核（editor+facade 成对换绑）：文件切换重建编辑器时 state 化跟随。
  // 未挂载（首帧/源码模式/非 markdown 文件）为 null——消费方整组不渲染。
  const markdownKernel = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeActiveMarkdownKernel(wbStoreApi, listener), [wbStoreApi]),
    useCallback(() => getActiveMarkdownKernelSnapshot(wbStoreApi), [wbStoreApi])
  )

  // Ctrl+F / Ctrl+H / Ctrl+S：编辑器内查找、查找替换、保存（隐藏工作台时不响应）
  useEffect(() => {
    if (!isActive) return
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod || !activeFilePath) return
      const k = e.key.toLowerCase()
      if (k === 'f' || k === 'h') {
        if (activeFileCategory === 'code' || activeFileCategory === 'text') return
        e.preventDefault()
        wbStoreApi.getState().flushActiveEditorSync()
        setFindReplaceFocus(k === 'h')
        setFindOpen(true)
      } else if (k === 's') {
        e.preventDefault()
        wbStoreApi.getState().flushActiveEditorSync()
        void saveActiveFile()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isActive, activeFilePath, activeFileCategory, saveActiveFile])

  useEffect(() => {
    setFindOpen(false)
  }, [activeFilePath, activeFileCategory])

  // Ctrl+Z 兜底：md 编辑器切换文件后原生撤销栈清空，此时回退到标签页级快照。
  // 原生栈可用时不介入（逐操作撤销优先）；源码模式交给 CodeMirror 自己的 history。
  const markdownOwnsTarget = useCallback(
    (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false
      return !!editorRootElem?.contains(target) || !!sourceRootElem?.contains(target)
    },
    [editorRootElem, sourceRootElem]
  )
  const markdownNativeUndo = useCallback((): boolean => {
    if (editorMode === 'source') return sourceEditorRef.current?.canUndo() ?? false
    return markdownKernel?.facade.canUndo() ?? false
  }, [editorMode, markdownKernel])
  const markdownNativeRedo = useCallback((): boolean => {
    if (editorMode === 'source') return sourceEditorRef.current?.canRedo() ?? false
    return markdownKernel?.facade.canRedo() ?? false
  }, [editorMode, markdownKernel])
  useWorkbenchSnapshotUndo({
    isActive,
    hasNativeUndo: markdownNativeUndo,
    hasNativeRedo: markdownNativeRedo,
    isOwnTarget: markdownOwnsTarget
  })

  // 标注面板在源码模式点击卡片：按文本区间定位到源码编辑器选区并滚动。
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<{ start: number; end: number }>).detail
      if (!detail || editorMode !== 'source') return
      sourceEditorRef.current?.setSelection(detail.start, detail.end)
    }
    window.addEventListener('workbench:source-reveal', handler)
    return () => window.removeEventListener('workbench:source-reveal', handler)
  }, [editorMode])

  // 预览与源码切换会卸载当前编辑器；重新进入预览后，等 Markdown 解析完成再恢复滚动位置
  useEffect(() => {
    if (editorMode !== 'wysiwyg' || !activeFilePath) return
    const pending = useAnnotationStore.getState().pendingReveal
    if (pending && pending.workspaceRoot === workspacePath && pending.relativePath === activeFilePath) {
      return
    }
    const container = wysiwygScrollRef.current
    if (!container) return
    const target = readEditorScroll(workspacePath, activeFilePath, 'wysiwyg')
    if (target <= 0) {
      container.scrollTop = 0
      return
    }

    // 恢复期间忽略 scroll 事件，避免内容尚未撑开时把被夹紧的值写回记忆
    restoringWysiwygScrollRef.current = true
    let frameId = 0
    let frames = 0
    let stopped = false
    let resizeObserver: ResizeObserver | null = null
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const stop = (): void => {
      if (stopped) return
      stopped = true
      restoringWysiwygScrollRef.current = false
      cancelAnimationFrame(frameId)
      resizeObserver?.disconnect()
      resizeObserver = null
      if (timeoutId) clearTimeout(timeoutId)
      timeoutId = null
    }
    const restore = (): void => {
      if (stopped) return
      container.scrollTop = target
      frames += 1
      if (container.scrollTop >= target || frames >= 60) stop()
    }

    // 图片缩略图与字体在挂载后继续撑高内容，尺寸变化时再尝试一次
    const content = container.firstElementChild
    if (content && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (stopped) return
        container.scrollTop = target
        if (container.scrollTop >= target) stop()
      })
      resizeObserver.observe(content)
    }
    timeoutId = setTimeout(stop, 2000)
    frameId = requestAnimationFrame(restore)

    // 用户主动滚动或输入时立即让出控制权
    const onUserIntent = (): void => stop()
    container.addEventListener('wheel', onUserIntent, { passive: true })
    container.addEventListener('touchstart', onUserIntent, { passive: true })
    container.addEventListener('pointerdown', onUserIntent)
    container.addEventListener('keydown', onUserIntent)
    return () => {
      stop()
      container.removeEventListener('wheel', onUserIntent)
      container.removeEventListener('touchstart', onUserIntent)
      container.removeEventListener('pointerdown', onUserIntent)
      container.removeEventListener('keydown', onUserIntent)
    }
  }, [activeFilePath, editorMode, workspacePath])

  const handleWysiwygScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (!activeFilePath || restoringWysiwygScrollRef.current) return
      rememberEditorScroll(workspacePath, activeFilePath, 'wysiwyg', e.currentTarget.scrollTop)
    },
    [activeFilePath, workspacePath]
  )

  if (!activeFilePath) {
    // 活动标签是网页标签：编辑区由 WorkbenchWebTabsHost 接管显示，
    // 编辑器整体退场（避免空态“未打开任何文档”闪现在网页覆层下方）
    if (isWebTabPath(activeTabPath)) return <></>

    const isVirtualNewTab = isNewTabPath(activeTabPath)
    const supportsWebTabs = wbStoreApi.getState().supportsWebTabs
    const actions = [
      {
        key: 'new',
        icon: 'note_add',
        label: '新建笔记',
        shortcut: 'Ctrl+N',
        onClick: () => void createUntitledNote()
      },
      {
        key: 'open',
        icon: 'search',
        label: '打开文件',
        shortcut: 'Ctrl+O',
        onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setQuickOpenOpen(true, {
            left: rect.left,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width
          })
        }
      },
      // 编辑区网页标签入口：当前新标签页原位变成网页标签并显示起始页。
      // 仅 legacy 文档工作台开放；自由组合文件面板（supportsWebTabs=false）不出现。
      ...(supportsWebTabs && isVirtualNewTab
        ? [
            {
              key: 'web',
              icon: 'public',
              label: '打开网页',
              shortcut: '',
              onClick: () => {
                wbStoreApi.getState().openWebTab('', { replacePath: activeTabPath })
              }
            }
          ]
        : [])
    ]
    return (
      <div className="relative flex-1 h-full flex flex-col items-center justify-center p-8 bg-white dark:bg-gray-900 select-none">
        <div className="flex flex-col items-center w-[224px] gap-2">
          <p className="text-body font-medium text-text-secondary/80 mb-2">
            {isVirtualNewTab ? '新标签页' : '未打开任何文档'}
          </p>
          {actions.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              className="group w-full h-10 px-3.5 rounded-xl border border-gray-200/80 dark:border-white/10 bg-gray-50/60 dark:bg-gray-800/50 hover:bg-blue-50/50 dark:hover:bg-primary/10 hover:border-primary/35 text-body text-text-primary flex items-center justify-between transition-all duration-150"
            >
              <span className="flex items-center gap-2.5">
                <AppIcon
                  name={item.icon}
                  size={16}
                  className="text-text-secondary group-hover:text-primary transition-colors"
                />
                <span className="font-medium group-hover:text-primary transition-colors">
                  {item.label}
                </span>
              </span>
              <span className="text-caption text-text-secondary/50 group-hover:text-primary/70 transition-colors">
                {item.shortcut}
              </span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  if (activeFileCategory === 'mindmap') {
    // 导图类别：整条 Markdown 专属管线（富文本/frontmatter/链接/标注/wiki-link/TOC/git gutter/字数）不激活，
    // 画布渲染 + 导图管线保存由 WorkbenchMindmapFileEditor 自持。
    return <WorkbenchMindmapFileEditor key={activeFilePath} isActive={isActive} />
  }

  if (activeFileCategory === 'code') {
    return (
      <div
        className={`relative flex-1 h-full flex flex-col overflow-hidden ${lightPreviewSurface ? '' : 'dark'}`}
        data-reader-theme={lightPreviewSurface ? undefined : 'dark'}
      >
        <WorkbenchCodePreview key={activeFilePath} isActive={isActive} />
        <WorkbenchStatusPill />
      </div>
    )
  }

  if (activeFileCategory === 'image') {
    return <WorkbenchImagePreview key={activeFilePath} />
  }

  if (activeFileCategory === 'pdf') {
    return <WorkbenchPdfPreview key={activeFilePath} />
  }

  if (activeFileCategory === 'document') {
    const officeExt = activeFilePath.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? ''
    if (officeExt === '.docx') {
      return (
        <div
          className={`relative flex-1 h-full flex flex-col overflow-hidden ${lightPreviewSurface ? '' : 'dark'}`}
          data-reader-theme={lightPreviewSurface ? undefined : 'dark'}
        >
          <WorkbenchDocxDocument key={activeFilePath} isActive={isActive} />
        </div>
      )
    }
    // xlsx 家族（xlsm/xltx 同为 zip 容器）走表格预览；pptx 家族走内容预览。
    // 老 OLE 格式（.doc/.xls/.ppt/.xlsb 等）不是 zip，jszip/xlsx 解析链不开放，落卡片。
    if (officeExt === '.xlsx' || officeExt === '.xlsm' || officeExt === '.xltx') {
      return (
        <div
          className={`relative flex-1 h-full flex flex-col overflow-hidden ${lightPreviewSurface ? '' : 'dark'}`}
          data-reader-theme={lightPreviewSurface ? undefined : 'dark'}
        >
          <WorkbenchXlsxDocument key={activeFilePath} isActive={isActive} />
        </div>
      )
    }
    if (officeExt === '.pptx' || officeExt === '.pptm' || officeExt === '.ppsx') {
      return <WorkbenchPptxPreview key={activeFilePath} />
    }
    return <WorkbenchDocxCard key={activeFilePath} />
  }

  if (activeFileCategory === 'text') {
    return (
      <div
        className={`relative flex-1 h-full flex flex-col overflow-hidden ${lightPreviewSurface ? '' : 'dark'}`}
        data-reader-theme={lightPreviewSurface ? undefined : 'dark'}
      >
        <WorkbenchCodePreview key={activeFilePath} isActive={isActive} />
        <WorkbenchStatusPill />
      </div>
    )
  }

  if (
    activeFileCategory === 'other' &&
    !hasOtherTextContent &&
    !activeFileDataUrl &&
    (activeFileSize ?? 0) >= 0
  ) {
    return (
      <div className="flex-1 h-full flex flex-col items-center justify-center p-8 text-center bg-white dark:bg-gray-900 select-none">
        <div className="w-16 h-16 rounded-2xl bg-slate-500/10 flex items-center justify-center text-slate-500 mb-4">
          <AppIcon name="draft" size={24} />
        </div>
        <h3 className="text-body-lg font-semibold text-text-primary mb-1">未识别格式的二进制文件</h3>
        <p className="text-body text-text-secondary max-w-sm mb-6 leading-relaxed">
          该文件属于二进制或暂不支持直接预览的格式。您可以在系统默认关联应用中打开它。
        </p>
        <button
          type="button"
          onClick={() => {
            if (activeFilePath) void openInSystem(activeFilePath)
          }}
          className="h-9 px-4 rounded-lg bg-primary text-white hover:opacity-90 text-body font-medium flex items-center gap-2 shadow-sm transition-all"
        >
          <AppIcon name="open_in_new" size={16} />
          <span>在系统默认程序中打开</span>
        </button>
      </div>
    )
  }

  if (editorMode === 'source') {
    return (
      <div
        ref={setSourceRootElem}
        className={`relative flex-1 h-full flex flex-col overflow-hidden bg-white ${isMarkdownDark ? 'dark' : ''}`}
        data-workbench-editor="true"
        data-reader-theme={isMarkdownDark ? 'dark' : undefined}
      >
        <MarkdownDarkCanvasProvider dark={isMarkdownDark}>
          <WorkbenchSourceToolbar editorRef={sourceEditorRef} />
          <WorkbenchSourceEditor ref={sourceEditorRef} />
          {/* 大文档审阅降级通道（5.2）：>2MB 固定源码模式无预览投影，
              审阅 pill 提供文件级批量操作消灭 badge 死端；常规文件不挂载 */}
          {(activeFileSize ?? 0) > 2 * 1024 * 1024 && activeFilePath && (
            <DiffReviewSourcePillHost activeFilePath={activeFilePath} />
          )}
          <WorkbenchFindReplaceBar
            open={findOpen}
            replaceFocus={findReplaceFocus}
            onClose={() => setFindOpen(false)}
            canReplace={true}
            onRevealMatch={(start, end) => {
              sourceEditorRef.current?.setSelection(start, end)
              return true
            }}
          />
          <WorkbenchStatusPill />
        </MarkdownDarkCanvasProvider>
      </div>
    )
  }

  return (
    <div
      ref={setEditorRootElem}
      className={`relative flex-1 h-full flex flex-col overflow-hidden bg-white ${isMarkdownDark ? 'dark' : ''}`}
      data-workbench-editor="true"
      data-reader-theme={isMarkdownDark ? 'dark' : undefined}
    >
      {/* 完整工具栏（w8 第三阶段重写件）：预览/源码切换含在其右侧——原占位已并入。
          内核未挂载的首帧不渲染，编辑器创建后自动出现（订阅换绑）。 */}
      <MarkdownDarkCanvasProvider dark={isMarkdownDark}>
        {markdownKernel && <WorkbenchToolbar editor={markdownKernel.editor} facade={markdownKernel.facade} />}

        <div
          ref={wysiwygScrollRef}
          className="flex-1 overflow-y-auto relative wb-reader-canvas transition-colors duration-150"
          data-reader-canvas={markdownBackgroundTheme}
          onScroll={handleWysiwygScroll}
        >
          <div
            ref={stageRef}
            data-workbench-stage="true"
            className="relative w-full min-h-full px-6 pt-6 pb-20"
          >
            {/* stageRef：GitGutter 定位锚在用；MarginNotes 迁移波次沿用 */}
            <div
              ref={setFloatingAnchorElem}
              data-workbench-article="true"
              className={`relative mx-auto w-full min-w-0 px-[84px] ${
                contentWidth === 'narrow'
                  ? 'max-w-[808px]'
                  : contentWidth === 'wide'
                    ? 'max-w-[1048px]'
                    : 'max-w-[888px]'
              }`}
            >
              <WorkbenchTitleBar />

              {/* Agent Diff Review 投影编排宿主：fm hunk 操作条内联于 frontmatter 面板之前；
                  hover 按钮与顶部 pill 经 portal 挂载（stage/编辑器根） */}
              {markdownKernel && activeFilePath && (
                <DiffProjectionPlugin
                  filePath={activeFilePath}
                  editor={markdownKernel.editor}
                  facade={markdownKernel.facade}
                  pillHost={editorRootElem}
                  stageRef={stageRef}
                />
              )}

              {/* Obsidian 式笔记属性面板：frontmatter 与正文分离，不进入编辑内核 */}
              <WorkbenchFrontmatterSection activeFilePath={activeFilePath} />

              {/* 链接关系（出链/反链）：纯计算元数据，不可编辑，不属于 frontmatter */}
              <WorkbenchLinkRelationsPanel />

              {/* markdown 富文本内核（BlockNote/TipTap）：载入/同步/保真链全在内部，
                  占位提示由内核块级 placeholder 承载 */}
              <MarkdownEditor anchorElem={floatingAnchorElem} foldAdapter={headingFoldAdapter} />
            </div>

            {/* MarginNotes 旁注栏（TipTap 迁移版）：stageRef 传参模式照 GitGutter；
                bridge 经 kernel 快照透传（w8 装配链），折叠联动共享 per-pane foldAdapter */}
            {markdownKernel && (
              <MarginNotes
                stageRef={stageRef}
                editor={markdownKernel.editor}
                bridge={markdownKernel.bridge ?? null}
                foldAdapter={headingFoldAdapter}
              />
            )}
            {markdownKernel && (
              <GitGutter stageRef={stageRef} editor={markdownKernel.editor} facade={markdownKernel.facade} />
            )}
            {markdownKernel && (
              <SelectionMenuBridge editor={markdownKernel.editor} facade={markdownKernel.facade} />
            )}
          </div>
        </div>

        {markdownKernel && (
          <MinimalToc
            scrollContainerRef={wysiwygScrollRef}
            editor={markdownKernel.editor}
            facade={markdownKernel.facade}
            foldAdapter={headingFoldAdapter}
          />
        )}
      </MarkdownDarkCanvasProvider>

      <WorkbenchFindReplaceBar
        open={findOpen}
        replaceFocus={findReplaceFocus}
        onClose={() => setFindOpen(false)}
        canReplace={true}
        onRevealMatch={(start, end) => revealRangeInMarkdownEditor(start, end)}
      />
      <WorkbenchStatusPill />
    </div>
  )
}

export default memo(WorkbenchEditor)
