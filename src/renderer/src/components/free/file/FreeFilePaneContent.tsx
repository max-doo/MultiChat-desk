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

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  disposeFilePaneStore,
  getOrCreateFilePaneStore,
  isNewTabPath,
  useWorkbenchStore,
  type EditorMode,
  type WorkbenchTabItem
} from '../../../store/workbenchStore'
import { WorkbenchFilePaneProvider } from '../../../store/workbenchPaneContext'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import type {
  FreeFilePaneState,
  FreeFilePaneTab
} from '../../../../../shared/types/freeWorkbench'
import WorkbenchTabBar from '../../workbench/WorkbenchTabBar'
import WorkbenchFileTree, { FileTreeToolbar } from '../../workbench/WorkbenchFileTree'
import WorkbenchEditor from '../../workbench/WorkbenchEditor'
import WorkbenchQuickOpenModal from '../../workbench/WorkbenchQuickOpenModal'
import { StatusBanner } from '../../ui/FormControls'
import { AppIcon } from '../../icons/AppIcon'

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
    .filter((t) => !isNewTabPath(t.path))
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
    activeTabPath: activeTabPath && !isNewTabPath(activeTabPath) ? activeTabPath : null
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

/** 未绑定工作区时的欢迎态：选择 vault 入口与最近工作区直达 */
function FreeFilePaneEmptyVault({
  onPickFolder,
  onPickRecent,
  recentWorkspaces
}: {
  onPickFolder: () => void
  onPickRecent: (path: string) => void
  recentWorkspaces: string[]
}): JSX.Element {
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 p-6 bg-white dark:bg-gray-900 select-none">
      <span className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-500/10 text-amber-500 flex items-center justify-center shadow-xs">
        <AppIcon name="folder_open" size={20} />
      </span>
      <div className="flex flex-col items-center gap-2 w-[220px]">
        <button
          type="button"
          onClick={onPickFolder}
          className="w-full h-9 px-3.5 rounded-xl border border-gray-200/80 dark:border-white/10 bg-gray-50/60 dark:bg-gray-800/50 hover:bg-blue-50/50 dark:hover:bg-primary/10 hover:border-primary/35 text-body text-text-primary flex items-center gap-2.5 transition-all duration-150"
        >
          <AppIcon name="create_new_folder" size={16} className="text-text-secondary" />
          <span className="font-medium">选择工作区文件夹</span>
        </button>
        {recentWorkspaces.length > 0 && (
          <div className="w-full mt-1 flex flex-col gap-1">
            {recentWorkspaces.slice(0, 5).map((path) => (
              <button
                key={path}
                type="button"
                onClick={() => onPickRecent(path)}
                title={path}
                className="w-full h-8 px-3 rounded-lg text-left text-label text-text-secondary hover:text-primary hover:bg-blue-50/50 dark:hover:bg-primary/10 truncate transition-colors"
              >
                {path.split(/[/\\]/).filter(Boolean).pop() || path}
              </button>
            ))}
          </div>
        )}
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
  const toggleLeftCollapse = useWorkbenchStore((s) => s.toggleLeftCollapse)
  const selectWorkspaceFolder = useWorkbenchStore((s) => s.selectWorkspaceFolder)
  const setWorkspaceFolder = useWorkbenchStore((s) => s.setWorkspaceFolder)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const error = useWorkbenchStore((s) => s.error)
  const clearError = useWorkbenchStore((s) => s.clearError)
  const notice = useWorkbenchStore((s) => s.notice)
  const clearNotice = useWorkbenchStore((s) => s.clearNotice)
  const sidebarWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const setLeftPaneWidth = useWorkbenchStore((s) => s.setLeftPaneWidth)

  // 焦点驱动快捷键路由：freeWorkbenchStore 中本 pane 为焦点时快捷键生效；
  // 主控尚未接线 focus 概念时（panes 中查无此 pane）默认放行，保证即插即用可独立运行。
  const isFocused = useFreeWorkbenchStore((s) =>
    s.panes[paneId] ? s.activeFocusedPaneId === paneId : true
  )

  const [sidebarDragging, setSidebarDragging] = useState(false)

  // ---- 初始化与 preset 状态恢复（仅首次挂载一次） ----
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    void (async () => {
      const api = getOrCreateFilePaneStore(paneId)
      // 初始化必须经显式实例调用：选择器路由在挂载首帧存在 Context 提交时序竞态，
      // 偶发落到未初始化的 legacy 实例导致本 pane 初始化静默丢失。
      await api.getState().initPaneWorkbench({ workspacePath: pane.vaultPath })
      const state = api.getState()
      // preset 持久化的侧栏开合优先于全局偏好
      const shouldCollapse = !pane.sidebarOpen
      if (state.isLeftCollapsed !== shouldCollapse) {
        state.toggleLeftCollapse()
      }
      if (!state.workspacePath) return
      if (normalizeRootCompare(state.workspacePath) !== normalizeRootCompare(pane.vaultPath ?? null)) {
        return
      }

      // 恢复目录展开态：collapsedDirs[id] === false 表示用户显式展开
      const expandedIds = new Set<string>()
      for (const [id, value] of Object.entries(pane.collapsedDirs ?? {})) {
        if (value === false) expandedIds.add(id)
      }
      const fileTabs = (pane.tabs ?? []).filter((t) => t && t.path && !isNewTabPath(t.path))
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
  }, [initPaneWorkbench, pane, paneId])

  // ---- pane 状态回写适配：vault/侧栏/目录折叠/标签与激活页（虚拟新标签页不持久化） ----
  useEffect(() => {
    if (!onPaneStatePatch) return
    const api = getOrCreateFilePaneStore(paneId)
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
  }, [paneId, pane, onPaneStatePatch])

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

  const sidebarToggle = useMemo(
    () => (
      <button
        type="button"
        onClick={toggleLeftCollapse}
        className="no-drag w-7 h-7 shrink-0 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        title={isLeftCollapsed ? '展开文件树' : '收起文件树'}
        aria-label={isLeftCollapsed ? '展开文件树' : '收起文件树'}
      >
        <AppIcon name={isLeftCollapsed ? 'left_panel_open' : 'left_panel_close'} size={15} />
      </button>
    ),
    [isLeftCollapsed, toggleLeftCollapse]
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
  const beginCreateBridgeRef = useRef<((type: 'file' | 'folder') => void) | null>(null)

  if (!isInitialized) {
    return (
      <div className="flex items-center justify-center h-full bg-white dark:bg-gray-900">
        <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <div
      data-free-file-pane={paneId}
      className="flex flex-col h-full w-full overflow-hidden relative select-none bg-white dark:bg-gray-900"
    >
      {sidebarDragging && (
        <div className="fixed inset-0 z-popover cursor-col-resize select-none bg-transparent" />
      )}
      {error && <StatusBanner tone="error" message={error} onClose={clearError} />}
      {!error && notice && (
        <StatusBanner tone="success" message={notice.message} onClose={clearNotice} />
      )}

      {workspacePath ? (
        <>
          {/* 原型布局（renderFilePane）：顶行严格二分——
              左列 = 树工具栏 + 收起侧栏按钮（宽 = 侧栏宽），右列 = 标签页栏（宽 = 编辑器宽）；
              splitter 全程一以贯之，树区/编辑区在顶行之下对齐排布。 */}
          <div className="free-file-toprow h-10 shrink-0 flex items-stretch border-b border-black/5 dark:border-white/5">
            {!isLeftCollapsed && (
              <div
                className="shrink-0 h-full flex items-center overflow-hidden"
                style={{ width: `${sidebarWidth}px` }}
              >
                <FileTreeToolbar
                  bare
                  compact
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
                  onCreateFile={() => beginCreateBridgeRef.current?.('file')}
                  onCreateFolder={() => beginCreateBridgeRef.current?.('folder')}
                  isSortMenuOpen={treeSortMenuOpen}
                  setIsSortMenuOpen={setTreeSortMenuOpen}
                  isRefreshing={treeRefreshing}
                  setIsRefreshing={setTreeRefreshing}
                  trailing={sidebarToggle}
                />
              </div>
            )}
            {!isLeftCollapsed && (
              <div
                onPointerDown={handleSidebarSplitterDown}
                className={`free-file-sidebar-splitter group relative w-[9px] -ml-[4px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
                  sidebarDragging ? 'bg-primary/60' : 'bg-transparent'
                }`}
                title="拖拽调整侧栏宽度"
              >
                <div
                  className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                    sidebarDragging ? 'bg-primary/60' : ''
                  }`}
                />
              </div>
            )}
            <div className="flex-1 min-w-0 h-full flex items-center border-l border-black/5 dark:border-white/5">
              <WorkbenchTabBar
                isActive={isFocused}
                leadingAccessory={isLeftCollapsed ? sidebarToggle : undefined}
                orientation="column"
              />
            </div>
          </div>
          <div className="free-file-body relative flex flex-1 min-h-0">
            {!isLeftCollapsed && (
              <div
                className="free-file-sidebar-shell h-full shrink-0 overflow-hidden"
                style={{ width: `${sidebarWidth}px` }}
              >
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
            )}
            {!isLeftCollapsed && (
              <div
                onPointerDown={handleSidebarSplitterDown}
                className={`free-file-sidebar-splitter group relative w-[9px] -ml-[4px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
                  sidebarDragging ? 'bg-primary/60' : 'bg-transparent'
                }`}
                title="拖拽调整侧栏宽度"
              >
                <div
                  className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                    sidebarDragging ? 'bg-primary/60' : ''
                  }`}
                />
              </div>
            )}
            <div className="flex-1 min-w-0 h-full flex flex-col border-l border-black/5 dark:border-white/5">
              <LeaseReadOnlyBanner />
              <div
                className="flex-1 min-h-0 flex flex-col"
                style={
                  pane.zoom && pane.zoom !== 100
                    ? ({ zoom: pane.zoom / 100 } as CSSProperties)
                    : undefined
                }
              >
                <WorkbenchEditor isActive={isFocused} />
              </div>
            </div>
          </div>
          <WorkbenchQuickOpenModal />
        </>
      ) : (
        <div className="flex flex-1 min-h-0 flex-col">
          <div className="h-9 shrink-0 flex items-center px-1.5 border-b border-black/5 dark:border-white/5">
            {sidebarToggle}
            <span className="text-caption text-text-secondary/70 ml-1">未绑定工作区</span>
          </div>
          <FreeFilePaneEmptyVault
            onPickFolder={() => void selectWorkspaceFolder()}
            onPickRecent={(path) => void setWorkspaceFolder(path)}
            recentWorkspaces={recentWorkspaces}
          />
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
const pendingDisposeTimers = new Map<string, ReturnType<typeof setTimeout>>()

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
