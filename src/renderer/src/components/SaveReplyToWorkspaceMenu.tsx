import { useEffect, useMemo, useRef, useState } from 'react'
import { useSaveReplyStore } from '../store/saveReplyStore'
import { useAppStore } from '../store/appStore'
import { useWorkbenchStore } from '../store/workbenchStore'
import { AppIcon } from './icons/AppIcon'

/**
 * 多 AI/总结页「存为新文档」的工作区选择浮层。
 *
 * 交互闭环：webview 内注入的保存按钮 → console-message → saveReplyStore → 本组件。
 * 点击处就近弹出菜单，列出已知工作区（默认库置顶带「预设」标签），
 * 点选后由主进程落到该工作区根目录（重名自动加序号），结果以 toast 反馈；
 * 保存到当前激活工作区且工作台已初始化时补一次文件树刷新
 * （write-file 路径会抑制 watcher 自写通知，不刷新要拖到下次外部变更才出现）。
 */

interface WorkspaceRootsInfo {
  roots: string[]
  defaultRoot: string | null
  activeRoot: string | null
}

const MENU_WIDTH = 300
const MENU_MARGIN = 8
const VIEWPORT_PADDING = 8

function basenameOf(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path
}

function normalizePath(path: string | null | undefined): string {
  return (path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export default function SaveReplyToWorkspaceMenu(): JSX.Element | null {
  const request = useSaveReplyStore((s) => s.request)
  const closeSaveMenu = useSaveReplyStore((s) => s.closeSaveMenu)
  const models = useAppStore((s) => s.models)

  const [rootsInfo, setRootsInfo] = useState<WorkspaceRootsInfo | null>(null)
  const [rootsError, setRootsError] = useState<string | null>(null)
  const [savingRoot, setSavingRoot] = useState<string | null>(null)
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string; fileName?: string; root?: string } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const toastTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!request) return
    let alive = true
    setRootsInfo(null)
    setRootsError(null)
    setSavingRoot(null)
    void window.api.workbench.listWorkspaceRoots().then((res) => {
      if (!alive) return
      if (res.success && res.data) {
        setRootsInfo(res.data)
      } else {
        setRootsError(res.error || '读取工作区列表失败')
      }
    }).catch(() => {
      if (alive) setRootsError('读取工作区列表失败')
    })
    return () => { alive = false }
  }, [request])

  // Esc / 窗口失焦关闭；点击外部的关闭交给全屏透明遮罩（见下方渲染）。
  // 不能用 document mousedown 监听：webview 是独立 guest 区域，webview 内的点击
  // 不会冒泡到宿主 document，多 AI/总结页场景下点回 webview 必然漏判。
  useEffect(() => {
    if (!request) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeSaveMenu()
    }
    const onWindowBlur = (): void => closeSaveMenu()
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [request, closeSaveMenu])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  const position = useMemo(() => {
    if (!request) return null
    const vw = window.innerWidth
    const vh = window.innerHeight
    if (request.x === null || request.y === null) {
      return { left: (vw - MENU_WIDTH) / 2, top: vh / 3, centered: true }
    }
    // 锚点在按钮右侧偏下；贴边时向内收敛，纵向放不下就翻到上方
    const left = Math.min(Math.max(request.x + MENU_MARGIN, VIEWPORT_PADDING), vw - MENU_WIDTH - VIEWPORT_PADDING)
    const menuHeight = 320 // 估算上限，超出时菜单自身滚动
    let top = request.y + MENU_MARGIN
    if (top + menuHeight > vh - VIEWPORT_PADDING) {
      top = Math.max(request.y - menuHeight - MENU_MARGIN, VIEWPORT_PADDING)
    }
    return { left, top, centered: false }
  }, [request])

  const showToast = (type: 'success' | 'error', message: string, extra?: { fileName?: string; root?: string }): void => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    setToast({ type, message, ...extra })
    toastTimerRef.current = window.setTimeout(() => setToast(null), type === 'success' ? 5000 : 3200)
  }

  const handlePick = async (root: string): Promise<void> => {
    if (!request || savingRoot) return
    setSavingRoot(root)
    try {
      const platformName = models.find((m) => m.id === request.platformId)?.name ?? request.platformId
      const res = await window.api.workbench.saveReplyDocument({
        targetWorkspaceRoot: root,
        title: request.title,
        replyMd: request.replyMd,
        platform: platformName,
        conversationUrl: request.conversationUrl
      })
      if (!res.success || !res.data) {
        showToast('error', res.error || '保存失败')
        return
      }
      // 保存到当前激活工作区：主动刷新文件树（watcher 自写抑制不会通知这次落盘）
      const workbench = useWorkbenchStore.getState()
      if (normalizePath(workbench.workspacePath) === normalizePath(root)) {
        void workbench.loadFileTree().catch(() => undefined)
      }
      showToast('success', `已保存到 ${basenameOf(root)}`, { fileName: res.data.fileName, root })
      closeSaveMenu()
    } catch {
      showToast('error', '保存失败')
    } finally {
      setSavingRoot(null)
    }
  }

  const handleRevealInWorkbench = (): void => {
    if (!toast?.root || !toast.fileName) return
    const root = toast.root
    const fileName = toast.fileName
    useAppStore.getState().setCurrentPage('main')
    useAppStore.getState().setProductMode('workbench')
    const workbench = useWorkbenchStore.getState()
    const openFile = (): void => {
      void workbench.openFile(fileName).catch(() => undefined)
    }
    if (normalizePath(workbench.workspacePath) === normalizePath(root)) {
      openFile()
    } else {
      void workbench.setWorkspaceFolder(root).then((result) => {
        if (result === 'switched') openFile()
      })
    }
    setToast(null)
  }

  const orderedRoots = useMemo(() => {
    if (!rootsInfo) return []
    const rest = rootsInfo.roots.filter((root) => root !== rootsInfo.defaultRoot)
    return rootsInfo.defaultRoot ? [rootsInfo.defaultRoot, ...rest] : rest
  }, [rootsInfo])

  return (
    <>
      {request && position && (
        <>
          {/* 全屏透明遮罩：宿主 DOM 覆盖在 webview 合成层之上，点任意空白（含
              webview 区域）都先落在遮罩上，统一的点击外部关闭路径。
              用 mousedown 关闭与右键菜单惯例一致；遮罩挡住的一次点击不会落到下层。 */}
          <div
            className="fixed inset-0 z-modal cursor-default no-drag"
            aria-hidden="true"
            onMouseDown={() => closeSaveMenu()}
          />
          <div
            ref={menuRef}
            className="fixed z-modal w-[300px] max-w-[calc(100vw-16px)] rounded-xl border border-gray-200/80 bg-white/95 shadow-xl backdrop-blur-xl dark:border-white/10 dark:bg-[#202020]/95"
            style={{ left: position.left, top: position.top }}
            role="menu"
            aria-label="选择保存到的工作区"
          >
          <div className="px-3 py-2 text-label font-medium text-text-secondary">保存到工作区</div>
          <div className="max-h-[260px] overflow-y-auto px-1.5 pb-1.5">
            {!rootsInfo && !rootsError && (
              <div className="px-3 py-5 text-center text-caption text-text-secondary/70">读取中…</div>
            )}
            {rootsError && (
              <div className="px-3 py-5 text-center text-caption text-rose-500">{rootsError}</div>
            )}
            {rootsInfo && orderedRoots.length === 0 && (
              <div className="px-3 py-5 text-center text-caption text-text-secondary/70">暂无可用工作区</div>
            )}
            {orderedRoots.map((root) => {
              const isDefault = rootsInfo?.defaultRoot === root
              const isActive = normalizePath(rootsInfo?.activeRoot) === normalizePath(root)
              const isSaving = savingRoot === root
              return (
                <button
                  key={root}
                  type="button"
                  disabled={savingRoot !== null}
                  onClick={() => void handlePick(root)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5 ${
                    isActive ? 'bg-primary-fill/5' : ''
                  }`}
                  title={root}
                >
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${isDefault ? 'text-primary' : 'text-amber-500'}`}>
                    {isSaving
                      ? <AppIcon name="progress_activity" size={17} className="animate-spin" />
                      : <AppIcon name={isDefault ? 'home' : 'folder'} size={17} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-text-primary">{basenameOf(root)}</span>
                      {isDefault && (
                        <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">预设</span>
                      )}
                      {isActive && <AppIcon name="check" size={14} className="shrink-0 text-primary" />}
                    </span>
                    <span className="block truncate font-mono text-caption text-text-secondary">{root}</span>
                  </span>
                </button>
              )
            })}
          </div>
          </div>
        </>
      )}

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-modal flex max-w-[360px] items-center gap-2 rounded-xl border px-3 py-2.5 shadow-xl backdrop-blur-xl ${
            toast.type === 'success'
              ? 'border-emerald-200/80 bg-emerald-50/95 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-950/80 dark:text-emerald-300'
              : 'border-rose-200/80 bg-rose-50/95 text-rose-600 dark:border-rose-400/30 dark:bg-rose-950/80 dark:text-rose-300'
          }`}
          role="status"
        >
          <AppIcon name={toast.type === 'success' ? 'check' : 'error'} size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-label">
            {toast.message}{toast.fileName ? `/${toast.fileName}` : ''}
          </span>
          {toast.type === 'success' && (
            <button
              type="button"
              onClick={handleRevealInWorkbench}
              className="shrink-0 rounded-lg px-2 py-1 text-label font-medium text-primary transition-colors hover:bg-primary-fill/10"
            >
              打开
            </button>
          )}
        </div>
      )}
    </>
  )
}
