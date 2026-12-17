// 自由工作台文件面板内容：按 paneId 实例化 workbench store，即插即用。
//
// 接线约定（主控统一接入 FreePaneHost 时使用）：
// - 本组件内部以 getOrCreateFilePaneStore(paneId) 建立独立 pane 实例，
//   经 WorkbenchFilePaneProvider 把组件族（TabBar/FileTree/Editor 等既有复用组件）
//   的 useWorkbenchStore 选择器自动路由到本 pane——legacy 三栏工作台无 Context，
//   依旧固定路由到 legacy 实例，零回归；
// - pane 状态（vaultPath/sidebarOpen/collapsedDirs/tabs/activeTabPath/zoom）经
//   onPaneStatePatch 回调同步回 freeWorkbenchStore（本组件只读消费 pane props，
//   持久化写回由主控接线）；
// - vault 激活/注销已按 ownerId 模型接 workspaceOwnerAdapter（preload 未就绪时
//   降级 no-op）；面板销毁（unmount）自动 disposeFilePaneStore 冲刷缓冲并释放引用计数。

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  disposeFilePaneStore,
  getOrCreateFilePaneStore,
  isVirtualTabPath,
  useWorkbenchStore,
  type EditorMode,
  type WorkbenchTabItem
} from '../../../store/workbenchStore'
import { WorkbenchFilePaneProvider, useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import type {
  FreeFilePaneState,
  FreeFilePaneTab
} from '../../../../../shared/types/freeWorkbench'
import type { WorkbenchCreateFileKind } from '../../../../../shared/types/workbench'
import WorkbenchTabBar from '../../workbench/WorkbenchTabBar'
import WorkbenchFileTree, { FileTreeToolbar } from '../../workbench/files/WorkbenchFileTree'
import WorkbenchEditor from '../../workbench/WorkbenchEditor'
import WorkbenchQuickOpenModal from '../../workbench/WorkbenchQuickOpenModal'
import { StatusBanner } from '../../ui/FormControls'
import { AppIcon } from '../../icons/AppIcon'
import { FREE_FILE_SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../freePaneConstants'

export interface FreeFilePanePatch {
  vaultPath?: string | null
  sidebarOpen?: boolean
  collapsedDirs?: Record<string, boolean>
  tabs?: FreeFilePaneTab[]
  activeTabPath?: string | null
  zoom?: number
}

export interface FreeFilePaneContentProps {
  pane: FreeFilePaneState
  /** 面板状态回写适配器（vault 切换/侧栏开合/标签与激活页持久化），由主控接到 freeWorkbenchStore */
  onPaneStatePatch?: (paneId: string, patch: FreeFilePanePatch) => void
}

/** 契约 tabs 形态裁剪：虚拟「新标签页」不持久化（与 legacy workspaceTabs 语义一致） */
function serializePaneTabs(
  tabs: WorkbenchTabItem[],
  activeTabPath: string | null
): { tabs: FreeFilePaneTab[]; activeTabPath: string | null } {
  const fileTabs: FreeFilePaneTab[] = tabs
    .filter((t) => !isVirtualTabPath(t.path))
    .map((t) => ({
      path: t.path,
      isPinned: t.isPinned,
      isPreview: t.isPreview,
      ...(t.editorMode === 'wysiwyg' || t.editorMode === 'source'
        ? { editorMode: t.editorMode as 'wysiwyg' | 'source' }
        : {})
    }))
  return {
    tabs: fileTabs,
    activeTabPath: activeTabPath && !isVirtualTabPath(activeTabPath) ? activeTabPath : null
  }
}

function serializeCollapsedDirs(expandedFolderIds: Set<string>): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const id of expandedFolderIds) out[id] = false
  return out
}

function sameCollapsedDirs(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => b[k] === a[k])
}

function normalizeRootCompare(value: string | null): string {
  return (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * 未绑定工作区时的欢迎态：按工作台「工作区管理」菜单（WorkbenchVaultPopover）的
 * 行卡片语言呈现——默认库（预设）+ 历史工作区逐项带图标，悬停露系统打开/复制路径/移除；
 * 底部主按钮打开本地文件夹。处于 pane 实例 Provider 内，直接读 pane 作用域 store。
 */
function FreeFilePaneEmptyVault(): JSX.Element {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const defaultWorkspacePath = useWorkbenchStore((s) => s.defaultWorkspacePath)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const setWorkspaceFolder = useWorkbenchStore((s) => s.setWorkspaceFolder)
  const removeRecentWorkspace = useWorkbenchStore((s) => s.removeRecentWorkspace)
  const selectWorkspaceFolder = useWorkbenchStore((s) => s.selectWorkspaceFolder)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const handleCopyPath = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    void window.api.writeClipboardText(path).then((result) => {
      if (!result?.success) return
      setCopiedPath(path)
      window.setTimeout(() => {
        setCopiedPath((current) => (current === path ? null : current))
      }, 1500)
    })
  }

  const renderWorkspaceCard = (path: string, isPreset: boolean): JSX.Element => {
    const name = path.split(/[/\\]/).filter(Boolean).pop() || path
    return (
      <div
        key={path}
        className="group flex items-center gap-2.5 rounded-xl border border-black/[0.06] dark:border-white/10 bg-white/85 dark:bg-white/[0.06] hover:bg-white dark:hover:bg-white/10 hover:border-primary/35 px-2.5 py-2 transition-all duration-150"
      >
        <div
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
            isPreset
              ? 'bg-primary-fill/10 text-primary'
              : 'bg-amber-50 text-amber-500 dark:bg-amber-500/10 dark:text-amber-400'
          }`}
        >
          <AppIcon name={isPreset ? 'home' : 'folder'} size={17} />
        </div>
        <button
          type="button"
          onClick={() => void setWorkspaceFolder(path, name)}
          className="min-w-0 flex-1 text-left"
          title={path}
        >
          <div className="flex items-center gap-1.5">
            <span className="truncate text-body font-medium text-text-primary">{name}</span>
            {isPreset && (
              <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">
                预设
              </span>
            )}
          </div>
          <div className="truncate font-mono text-caption text-text-secondary">{path}</div>
        </button>
        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              void window.api.workbench.openInSystem(path, '')
            }}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
            title="在系统文件管理器中打开"
          >
            <AppIcon name="open_in_new" size={15} />
          </button>
          <button
            type="button"
            onClick={(event) => handleCopyPath(event, path)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
            title={copiedPath === path ? '已复制路径' : '复制绝对路径'}
          >
            {copiedPath === path ? (
              <AppIcon name="check" size={15} className="text-emerald-500" />
            ) : (
              <AppIcon name="content_copy" size={15} />
            )}
          </button>
          {!isPreset && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                removeRecentWorkspace(path)
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-rose-500 dark:hover:bg-white/10"
              title="从列表移除"
            >
              <AppIcon name="delete" size={15} />
            </button>
          )}
        </div>
      </div>
    )
  }

  const customWorkspaces = recentWorkspaces.filter((p) => p !== defaultWorkspacePath)
  void workspacePath

  return (
    <div className="flex-1 min-h-0 flex flex-col p-5 bg-white dark:bg-gray-900 select-none overflow-y-auto">
      <div className="flex-1 min-h-0 flex flex-col justify-center">
        <div className="w-full max-w-[320px] mx-auto flex flex-col gap-2">
          {defaultWorkspacePath && renderWorkspaceCard(defaultWorkspacePath, true)}
          {customWorkspaces.map((path) => renderWorkspaceCard(path, false))}
          {customWorkspaces.length === 0 && !defaultWorkspacePath && (
            <div className="py-6 text-center text-label text-text-secondary/70">暂无历史工作区</div>
          )}
          <button
            type="button"
            onClick={() => void selectWorkspaceFolder()}
            className="mt-1.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-primary-fill px-3 text-body font-medium text-white shadow-sm transition-colors hover:bg-primary-fill/90"
          >
            <AppIcon name="folder_open" size={16} />
            <span>打开本地文件夹…</span>
          </button>
        </div>
      </div>
    </div>
  )
}

/** 同路径写租约只读投影条：点击接管编辑权（文档 6.1.3/2.2 file 行） */
function LeaseReadOnlyBanner(): JSX.Element | null {
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const takeoverActiveFileLease = useWorkbenchStore((s) => s.takeoverActiveFileLease)
  const [busy, setBusy] = useState(false)
  if (!activeFileReadOnly) return null
  return (
    <div className="shrink-0 h-8 px-3 flex items-center justify-between gap-2 bg-amber-50/95 dark:bg-amber-500/15 border-b border-amber-200/60 dark:border-amber-400/20">
      <span className="flex items-center gap-1.5 text-caption text-amber-700 dark:text-amber-300 min-w-0 truncate">
        <AppIcon name="lock_open" size={13} />
        只读：正在另一面板编辑
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void takeoverActiveFileLease().finally(() => setBusy(false))
        }}
        className="shrink-0 px-2 py-0.5 rounded-md text-caption font-medium text-amber-700 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-400/20 disabled:opacity-50 transition-colors"
      >
        接管编辑权
      </button>
    </div>
  )
}

/**
 * 面板主体（store Provider 内）：初始化/恢复、状态回写、三区布局组合。
 */
function FreeFilePaneBody({ pane, onPaneStatePatch }: FreeFilePaneContentProps): JSX.Element {
  const paneId = pane.id
  const isInitialized = useWorkbenchStore((s) => s.isInitialized)
  const initPaneWorkbench = useWorkbenchStore((s) => s.initPaneWorkbench)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const isLeftCollapsed = useWorkbenchStore((s) => s.isLeftCollapsed)
  const error = useWorkbenchStore((s) => s.error)
  const clearError = useWorkbenchStore((s) => s.clearError)
  const notice = useWorkbenchStore((s) => s.notice)
  const clearNotice = useWorkbenchStore((s) => s.clearNotice)
  const sidebarWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const setLeftPaneWidth = useWorkbenchStore((s) => s.setLeftPaneWidth)
  // 自动收起/恢复/回写链统一走 context 路由的活实例（本组件在 Provider 内），
  // 不依赖注册表再查找——注册表条目在 HMR/StrictMode 时序下可能被摘除，
  // 再创建出来的是永不初始化的僵尸实例，而 context 实例始终是组件真实驱动的那一份。
  const liveStoreApi = useWorkbenchPaneStoreApi()

  // 焦点驱动快捷键路由：freeWorkbenchStore 中本 pane 为焦点时快捷键生效；
  // 主控尚未接线 focus 概念时（panes 中查无此 pane）默认放行，保证即插即用可独立运行。
  const isFocused = useFreeWorkbenchStore((s) =>
    s.panes[paneId] ? s.activeFocusedPaneId === paneId : true
  )

  const [sidebarDragging, setSidebarDragging] = useState(false)
  // 标签栏上移到面板 header（用户裁决 2026-11-29）：header 中预留的插槽由
  // FreePaneHost 的 FilePaneChromeHeader 渲染，此处经 portal 注入 WorkbenchTabBar。
  // portal 只是 DOM 位置迁移，React 上下文不变——pane 作用域 Provider 依然生效。
  const [tabStripSlot, setTabStripSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const host = document.querySelector(`[data-free-pane="${paneId}"]`)
    setTabStripSlot(host?.querySelector<HTMLElement>('[data-file-tabstrip-slot]') ?? null)
  }, [paneId])

  // 「在文件树中显示」发起时若侧栏收起，由常驻面板宿主负责展开——
  // 文件树收起即卸载，自己看不到这个 pending 态（消费在树挂载后完成）。
  // 窄面板下该展开经意图识别链路登记为「窄态手动展开」，不会被自动收起立即收回。
  const pendingTreeReveal = useWorkbenchStore((s) => s.pendingTreeReveal)
  useEffect(() => {
    if (pendingTreeReveal && liveStoreApi.getState().isLeftCollapsed) {
      liveStoreApi.getState().toggleLeftCollapse()
    }
  }, [pendingTreeReveal, liveStoreApi])

  // ── 窄面板侧栏自动收起（用户需求 2026-11-29）──
  // 规则：
  // 1. 面板容器宽度低于 FREE_FILE_SIDEBAR_AUTO_COLLAPSE_WIDTH 时自动收起侧栏；
  // 2. 窄态下用户手动展开则尊重用户操作，窄态持续期间不再自动收起；
  // 3. 面板拉宽后重置手动意图；若侧栏是被宽度自动收起的（非用户手动关闭），
  //    拉宽时自动还原展开，保持宽度往返的视觉连续性；
  // 4. 用户手动关闭的侧栏永不自动展开——只还原自动行为造成的收起。
  const rootRef = useRef<HTMLDivElement | null>(null)
  const narrowBandRef = useRef<boolean | null>(null)
  const autoCollapsedRef = useRef(false)
  const manualOpenWhileNarrowRef = useRef(false)
  const programmaticToggleRef = useRef(false)

  const evaluateSidebarAutoCollapse = useCallback((): void => {
    const api = liveStoreApi
    const state = api.getState()
    if (!state.isInitialized) return
    // 宽度必须同步实测而非依赖 RO 投递：RO 首次回调宏任务异步，
    // 初始化/恢复链的求值若等投递会永久 miss（实测 pane 挂载窄态不收起的根因）。
    const el = rootRef.current
    if (!el) return
    const narrow = el.getBoundingClientRect().width < FREE_FILE_SIDEBAR_AUTO_COLLAPSE_WIDTH
    if (narrowBandRef.current !== narrow) {
      narrowBandRef.current = narrow
      // 拉宽即重置窄态手动意图：下一次变窄重新适用自动收起
      if (!narrow) manualOpenWhileNarrowRef.current = false
    }
    if (narrow) {
      if (!state.isLeftCollapsed && !manualOpenWhileNarrowRef.current) {
        programmaticToggleRef.current = true
        try {
          state.toggleLeftCollapse()
        } finally {
          programmaticToggleRef.current = false
        }
        autoCollapsedRef.current = true
      }
    } else if (state.isLeftCollapsed && autoCollapsedRef.current) {
      programmaticToggleRef.current = true
      try {
        state.toggleLeftCollapse()
      } finally {
        programmaticToggleRef.current = false
      }
      autoCollapsedRef.current = false
    }
  }, [liveStoreApi])

  // 面板宽度监听：resize 时重新求值（evaluate 内部跨界才变更意图/状态，档内重复求值幂等）。
  // 依赖 isInitialized：未初始化时根节点未渲染（加载态分支），effect 必须在初始化后重跑挂观察。
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      void entry
      evaluateSidebarAutoCollapse()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [isInitialized, evaluateSidebarAutoCollapse])

  // 初始化完成后补一次求值：面板以窄形态挂载时立即自动收起
  useEffect(() => {
    if (isInitialized) evaluateSidebarAutoCollapse()
  }, [isInitialized, evaluateSidebarAutoCollapse])

  // 手动开合意图识别：区分用户操作与程序化（自动/恢复）开合。
  // zustand set 同步派发订阅，programmaticToggleRef 的 try/finally 包裹时窗可靠。
  useEffect(() => {
    const api = liveStoreApi
    let prev = api.getState().isLeftCollapsed
    return api.subscribe((s) => {
      const now = s.isLeftCollapsed
      if (now === prev) return
      prev = now
      if (programmaticToggleRef.current) return
      if (!now) {
        // 手动展开：仅窄态下构成「尊重用户、暂停自动收起」的意图
        if (narrowBandRef.current === true) manualOpenWhileNarrowRef.current = true
      } else {
        // 手动收起：任何宽度下都清除自动收起记忆，防止拉宽后违背用户意愿自动还原
        manualOpenWhileNarrowRef.current = false
        autoCollapsedRef.current = false
      }
    })
  }, [liveStoreApi])

  // ---- 初始化与 preset 状态恢复（仅首次挂载一次） ----
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    void (async () => {
      const api = liveStoreApi
      // 初始化必须经显式实例调用：选择器路由在挂载首帧存在 Context 提交时序竞态，
      // 偶发落到未初始化的 legacy 实例导致本 pane 初始化静默丢失。
      await api.getState().initPaneWorkbench({ workspacePath: pane.vaultPath })
      const state = api.getState()
      // preset 持久化的侧栏开合优先于全局偏好；
      // 标记为程序化开合，避免被误记为窄态手动意图，恢复结束后统一重新求值。
      const shouldCollapse = !pane.sidebarOpen
      if (state.isLeftCollapsed !== shouldCollapse) {
        programmaticToggleRef.current = true
        try {
          state.toggleLeftCollapse()
        } finally {
          programmaticToggleRef.current = false
        }
      }
      // 恢复完成后统一重新求值：init 完成触发的求值可能先于 preset 恢复执行，
      // 此处保证最终态收敛（窄面板挂载时 preset 展开也会被自动收起覆盖）。
      evaluateSidebarAutoCollapse()
      if (!state.workspacePath) return
      if (normalizeRootCompare(state.workspacePath) !== normalizeRootCompare(pane.vaultPath ?? null)) {
        return
      }

      // 恢复目录展开态：collapsedDirs[id] === false 表示用户显式展开
      const expandedIds = new Set<string>()
      for (const [id, value] of Object.entries(pane.collapsedDirs ?? {})) {
        if (value === false) expandedIds.add(id)
      }
      const fileTabs = (pane.tabs ?? []).filter((t) => t && t.path && !isVirtualTabPath(t.path))
      if (fileTabs.length === 0) {
        // 新面板默认态：空白「新标签页」（新建笔记/打开文件入口由编辑器空态承接）
        if (state.openTabs.length === 0 && !state.activeTabPath) {
          void state.createNewTab()
        }
        if (expandedIds.size > 0) {
          api.setState({ expandedFolderIds: expandedIds })
        }
        return
      }

      // 恢复标签页集合（顺序/pin/preview/editorMode 保真），然后激活上次活动页
      api.setState({
        openTabs: fileTabs.map((t) => ({
          path: t.path,
          isPinned: Boolean(t.isPinned),
          isPreview: Boolean(t.isPreview) && !t.isPinned,
          ...(t.editorMode ? { editorMode: t.editorMode as EditorMode } : {})
        })),
        expandedFolderIds: expandedIds
      })
      const activeCandidate =
        pane.activeTabPath && fileTabs.some((t) => t.path === pane.activeTabPath)
          ? pane.activeTabPath
          : fileTabs[0]?.path
      if (activeCandidate) {
        void api.getState().openFile(activeCandidate)
      }
    })()
  }, [initPaneWorkbench, pane, paneId, liveStoreApi, evaluateSidebarAutoCollapse])

  // ---- pane 状态回写适配：vault/侧栏/目录折叠/标签与激活页（虚拟新标签页不持久化） ----
  useEffect(() => {
    if (!onPaneStatePatch) return
    const api = liveStoreApi
    const report = (): void => {
      const s = api.getState()
      if (!s.isInitialized) return
      const patch: FreeFilePanePatch = {}
      const serialized = serializePaneTabs(s.openTabs, s.activeTabPath)
      if (normalizeRootCompare(s.workspacePath) !== normalizeRootCompare(pane.vaultPath ?? null)) {
        patch.vaultPath = s.workspacePath
      }
      const sidebarOpenNow = !s.isLeftCollapsed
      if (sidebarOpenNow !== pane.sidebarOpen) {
        patch.sidebarOpen = sidebarOpenNow
      }
      const collapsedNow = serializeCollapsedDirs(s.expandedFolderIds)
      if (!sameCollapsedDirs(collapsedNow, pane.collapsedDirs ?? {})) {
        patch.collapsedDirs = collapsedNow
      }
      const tabKey = (t: FreeFilePaneTab): string =>
        `${t.path}|${t.isPinned ? 1 : 0}|${t.isPreview ? 1 : 0}|${t.editorMode ?? ''}`
      const prevKeys = (pane.tabs ?? []).map(tabKey).join('\n')
      const nextKeys = serialized.tabs.map(tabKey).join('\n')
      if (prevKeys !== nextKeys) {
        patch.tabs = serialized.tabs
      }
      if ((serialized.activeTabPath ?? null) !== (pane.activeTabPath ?? null)) {
        patch.activeTabPath = serialized.activeTabPath
      }
      if (Object.keys(patch).length > 0) {
        onPaneStatePatch(paneId, patch)
      }
    }
    const unsubscribe = api.subscribe(report)
    report()
    return unsubscribe
  }, [paneId, pane, onPaneStatePatch, liveStoreApi])

  // ---- 侧栏宽度拖拽（pane 内嵌套布局，复用 workbench 的宽度状态） ----
  const handleSidebarSplitterDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      e.preventDefault()
      const splitter = e.currentTarget
      const pointerId = e.pointerId
      splitter.setPointerCapture(pointerId)
      setSidebarDragging(true)
      const handlePointerMove = (moveEvent: PointerEvent): void => {
        const host = splitter.closest('[data-free-file-pane]') as HTMLElement | null
        const hostLeft = host ? host.getBoundingClientRect().left : 0
        setLeftPaneWidth(moveEvent.clientX - hostLeft, false)
      }
      const handlePointerUp = (): void => {
        setSidebarDragging(false)
        try {
          splitter.releasePointerCapture(pointerId)
        } catch {
          // ignore
        }
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
      }
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp)
    },
    [setLeftPaneWidth]
  )

  // ── 工具栏外置受控状态（原型布局：树工具栏与标签页栏同顶行对齐） ──
  // 这些状态由面板层持有并同时喂给外置 FileTreeToolbar 与受控 WorkbenchFileTree，
  // 保证排序菜单/搜索/标注面板的锚点 ref 与开合状态在跨 DOM 位置后仍严格同源。
  const [treeSidebarMode, setTreeSidebarMode] = useState<'tree' | 'search' | 'annotations'>('tree')
  const [treeSortMenuOpen, setTreeSortMenuOpen] = useState(false)
  const [treeRefreshing, setTreeRefreshing] = useState(false)
  const treeSearchBtnRef = useRef<HTMLButtonElement | null>(null)
  const treeAnnotationsBtnRef = useRef<HTMLButtonElement | null>(null)
  const treeSortMenuRef = useRef<HTMLDivElement | null>(null)
  // beginInlineCreate 是树内部函数：经桥接 ref 打通，FileTree 挂载后即注册
  const beginCreateBridgeRef = useRef<((type: 'file' | 'folder', fileKind?: WorkbenchCreateFileKind) => void) | null>(null)

  if (!isInitialized) {
    return (
      <div className="flex items-center justify-center h-full bg-white dark:bg-gray-900">
        <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      data-free-file-pane={paneId}
      className="flex flex-col h-full w-full overflow-hidden relative select-none bg-white dark:bg-gray-900"
    >
      {sidebarDragging && (
        <div className="fixed inset-0 z-popover cursor-col-resize select-none bg-transparent no-drag" />
      )}
      {error && <StatusBanner tone="error" message={error} onClose={clearError} />}
      {!error && notice && (
        <StatusBanner tone="success" message={notice.message} onClose={clearNotice} />
      )}

      {workspacePath ? (
        <>
          {/* 标签栏 portal 进面板 header 插槽（落在编辑预览容器正上方） */}
          {tabStripSlot &&
            createPortal(
              <WorkbenchTabBar isActive={isFocused} orientation="column" />,
              tabStripSlot
            )}
          {/* 两容器布局（用户裁决 2026-11-29）：左 = 侧栏列（树工具行 + 文件树），
              右 = 文件编辑预览列（直通 header，无独立标签行——标签栏已上移）；
              单根 splitter 贯穿全高，与 header 中的列边界对齐。 */}
          <div className="free-file-body relative flex flex-1 min-h-0">
            {!isLeftCollapsed && (
              <div
                className="free-file-sidebar-shell h-full shrink-0 flex flex-col overflow-hidden"
                style={{ width: `${sidebarWidth}px` }}
              >
                <div className="free-file-toolbar-row h-10 shrink-0 flex items-center border-b border-black/5 dark:border-white/5 overflow-hidden">
                  <FileTreeToolbar
                    bare
                    isSearchMode={treeSidebarMode === 'search'}
                    isAnnotationsMode={treeSidebarMode === 'annotations'}
                    searchButtonRef={treeSearchBtnRef}
                    annotationsButtonRef={treeAnnotationsBtnRef}
                    sortMenuRef={treeSortMenuRef}
                    onSearchToggle={() =>
                      setTreeSidebarMode((prev) => (prev === 'search' ? 'tree' : 'search'))
                    }
                    onAnnotationsToggle={() =>
                      setTreeSidebarMode((prev) => (prev === 'annotations' ? 'tree' : 'annotations'))
                    }
                    onCreateFile={(kind) => beginCreateBridgeRef.current?.('file', kind)}
                    onCreateFolder={() => beginCreateBridgeRef.current?.('folder')}
                    isSortMenuOpen={treeSortMenuOpen}
                    setIsSortMenuOpen={setTreeSortMenuOpen}
                    isRefreshing={treeRefreshing}
                    setIsRefreshing={setTreeRefreshing}
                  />
                </div>
                <div className="flex-1 min-h-0">
                  <WorkbenchFileTree
                    hideToolbar
                    sidebarMode={treeSidebarMode}
                    setSidebarMode={setTreeSidebarMode}
                    isSortMenuOpen={treeSortMenuOpen}
                    setIsSortMenuOpen={setTreeSortMenuOpen}
                    searchButtonRef={treeSearchBtnRef}
                    annotationsButtonRef={treeAnnotationsBtnRef}
                    sortMenuRef={treeSortMenuRef}
                    registerBeginCreate={(fn) => {
                      beginCreateBridgeRef.current = fn
                    }}
                  />
                </div>
              </div>
            )}
            {!isLeftCollapsed && (
              <div
                onPointerDown={handleSidebarSplitterDown}
                className={`free-file-sidebar-splitter group relative w-[9px] -ml-[4px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
                  sidebarDragging ? 'bg-primary-fill/60' : 'bg-transparent'
                }`}
                title="拖拽调整侧栏宽度"
              >
                <div
                  className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                    sidebarDragging ? 'bg-primary-fill/60' : ''
                  }`}
                />
              </div>
            )}
            <div className="flex-1 min-w-0 h-full flex flex-col border-l border-black/5 dark:border-white/5">
              <LeaseReadOnlyBanner />
              <div className="flex-1 min-h-0 flex flex-col">
                <WorkbenchEditor isActive={isFocused} />
              </div>
            </div>
          </div>
          <WorkbenchQuickOpenModal />
        </>
      ) : (
        <div className="flex flex-1 min-h-0 flex-col">
          <FreeFilePaneEmptyVault />
        </div>
      )}
    </div>
  )
}

/**
 * 自由工作台文件面板：即插即用组件。
 * 注意：pane 关闭流程（ConfirmModal 确认后）随 unmount 自动 disposeFilePaneStore，
 * 若主控需要在确认前预保存，可先调用同一函数幂等清理。
 */
// 延迟销毁令牌：React 18 StrictMode 开发态会做「setup → cleanup → setup」的模拟卸载重放，
// 若 cleanup 里同步 dispose，会把仍在使用的实例从注册表摘除——此后 report/init effect 重建时
// getOrCreate 返回的是新建的僵尸实例（永不初始化），组件闭包驱动的旧实例与注册表分裂，
// vault/侧栏/标签回写链全部失效（集成期实证根因）。改为宏任务延迟销毁 + 重挂载取消：
// StrictMode 重放时 setup 同步先于宏任务执行，取消后实例始终在册；
// 真实卸载无重 setup，计时器正常触发销毁。
// 令牌表必须挂 globalThis：vite HMR 使本模块跨代际重执行时，旧代际 cleanup 排入的定时器
// 存于旧 Map、新代际重挂载在新 Map 查不到而取消失败——注册表条目被摘除后组件仍闭包持有
// 已注销实例，后续 getOrCreate 返回新建僵尸实例（isInitialized 永假），
// 自动收起等依赖注册表实例的链路全部静默失效（2026-11-29 用户实证）。
const disposeTimersHost = globalThis as {
  __multichatFilePaneDisposeTimers?: Map<string, ReturnType<typeof setTimeout>>
}
if (!disposeTimersHost.__multichatFilePaneDisposeTimers) {
  disposeTimersHost.__multichatFilePaneDisposeTimers = new Map()
}
const pendingDisposeTimers = disposeTimersHost.__multichatFilePaneDisposeTimers

export function FreeFilePaneContent(props: FreeFilePaneContentProps): JSX.Element {
  const paneId = props.pane.id
  const storeApi = useMemo(() => getOrCreateFilePaneStore(paneId), [paneId])

  useEffect(() => {
    const pending = pendingDisposeTimers.get(paneId)
    if (pending) {
      clearTimeout(pending)
      pendingDisposeTimers.delete(paneId)
    }
    return () => {
      const timer = setTimeout(() => {
        pendingDisposeTimers.delete(paneId)
        disposeFilePaneStore(paneId)
      }, 0)
      pendingDisposeTimers.set(paneId, timer)
    }
  }, [paneId])

  return (
    <WorkbenchFilePaneProvider storeApi={storeApi} paneId={paneId}>
      <FreeFilePaneBody {...props} />
    </WorkbenchFilePaneProvider>
  )
}

export default memo(FreeFilePaneContent)
