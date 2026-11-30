// 自由工作台浏览器面板网页剪藏：地址栏右侧两个入口。
//
// - 发送到 AI/agent：抓取当前网页正文（主进程 webclip:capture，与 web_fetch 同一
//   清洗引擎），TXT 落盘 webfetch 结果文件夹后投递——ai 面板复用统一发送栏的
//   uploadFile 拖拽注入管线（文件在输入区待命，由用户按 Enter 发出），agent 面板
//   用 mentionFile 把 TXT 作为 @ 引用放进输入框。只有一个候选面板直接投递，
//   多个时弹出目标选择菜单。
// - 保存为笔记：工作区/子文件夹两级菜单，记住上次选择；目标工作区是否被打开
//   用「已打开/未打开」标签注明。笔记是普通 Markdown 文档（frontmatter 仅来源属性，
//   与整段回复摘录契约一致），正文 H1 为页面标题。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { useAppStore } from '../../../store/appStore'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { getAgentSessionStore } from '../../../store/agentSessionStore'
import { computeFreeDisplayLabels } from '../../../../../shared/utils/freeUnifiedHistory'
import type { FreeAiPaneState, FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import type { WebClipCaptureData, WebClipFolderEntry } from '../../../../../shared/types/webclip'
import WorkspaceDropdownMenu from '../../workbench/WorkspaceDropdownMenu'
import { AppIcon } from '../../icons/AppIcon'

const LAST_TARGET_KEY = 'freeWebClipLastNoteTarget'
const MENU_WIDTH = 288

interface LastNoteTarget {
  workspace: string
  folder: string
}

function readLastNoteTarget(): LastNoteTarget | null {
  try {
    const raw = window.localStorage.getItem(LAST_TARGET_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<LastNoteTarget>
    if (typeof parsed.workspace !== 'string' || !parsed.workspace) return null
    return { workspace: parsed.workspace, folder: typeof parsed.folder === 'string' ? parsed.folder : '' }
  } catch {
    return null
  }
}

function writeLastNoteTarget(target: LastNoteTarget): void {
  try {
    window.localStorage.setItem(LAST_TARGET_KEY, JSON.stringify(target))
  } catch {
    // 持久化失败不影响主流程
  }
}

function basenameOf(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path
}

function normalizeRoot(path: string | null | undefined): string {
  return (path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

interface ClipTarget {
  paneId: string
  kind: 'ai' | 'agent'
  /** 菜单主标签：ai 为模型名（重名带序号），agent 为「Agent」 */
  label: string
  /** agent 面板的 vault 名，菜单第二行补充说明 */
  detail?: string
}

interface WebClipActionsProps {
  activeTab: FreeWebTab | undefined
}

interface ToastState {
  type: 'success' | 'error' | 'info'
  message: string
}

export default function WebClipActions({ activeTab }: WebClipActionsProps): JSX.Element {
  const sendBtnRef = useRef<HTMLButtonElement | null>(null)
  const noteBtnRef = useRef<HTMLButtonElement | null>(null)

  const [capturing, setCapturing] = useState(false)
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const [menuTargets, setMenuTargets] = useState<ClipTarget[]>([])
  const [noteMenuOpen, setNoteMenuOpen] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  // 抓取结果在「菜单已打开但用户还没点选」期间暂存；重开流程会被新抓取覆盖
  const pendingClipRef = useRef<WebClipCaptureData | null>(null)
  const busyRef = useRef(false)

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  const showToast = useCallback((type: ToastState['type'], message: string): void => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    setToast({ type, message })
    toastTimerRef.current = window.setTimeout(() => setToast(null), type === 'error' ? 4200 : 2800)
  }, [])

  // ── 抓取：成功返回数据并暂存；失败弹 toast 返回 null。in-flight 期间屏蔽重复点击。 ──
  const captureCurrent = useCallback(async (): Promise<WebClipCaptureData | null> => {
    const url = activeTab?.url?.trim()
    if (!url || !/^https?:\/\//i.test(url)) {
      showToast('info', '当前没有可抓取的网页')
      return null
    }
    if (busyRef.current) return null
    busyRef.current = true
    setCapturing(true)
    try {
      const res = await window.api.webclip.capture(url)
      if (!res.success || !res.data) {
        showToast('error', res.error || '抓取网页失败')
        return null
      }
      if (!res.data.markdown.trim()) {
        showToast('error', '未提取到正文内容')
        return null
      }
      pendingClipRef.current = res.data
      return res.data
    } catch {
      showToast('error', '抓取网页失败')
      return null
    } finally {
      busyRef.current = false
      setCapturing(false)
    }
  }, [activeTab?.url, showToast])

  // ── 发送到 AI/agent：目标在点击时实时计算（面板集合随布局变化，不能静态快照） ──
  const computeTargets = useCallback((): ClipTarget[] => {
    const state = useFreeWorkbenchStore.getState()
    const models = useAppStore.getState().models
    const panes = Object.values(state.panes)
    const aiPanes = panes.filter((pane): pane is FreeAiPaneState => pane.type === 'ai')
    const labels = computeFreeDisplayLabels(
      aiPanes.map((pane) => ({
        paneId: pane.id,
        baseLabel: models.find((m) => m.id === pane.modelId)?.name || pane.modelId
      }))
    )
    const out: ClipTarget[] = []
    for (const pane of panes) {
      if (pane.type === 'ai') {
        out.push({ paneId: pane.id, kind: 'ai', label: labels.get(pane.id) || pane.modelId })
      }
      if (pane.type === 'agent') {
        const detail = pane.vaultPath ? basenameOf(pane.vaultPath) : undefined
        out.push({ paneId: pane.id, kind: 'agent', label: 'Agent', detail })
      }
    }
    return out
  }, [])

  const deliverToTarget = useCallback(
    async (clip: WebClipCaptureData, target: ClipTarget): Promise<void> => {
      if (target.kind === 'agent') {
        // agent 面板：TXT 已在 webfetch 结果文件夹，直接 @ 引用绝对路径进输入框。
        const store = getAgentSessionStore(target.paneId).getState()
        store.mentionFile(clip.txtPath)
        const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
        showToast('success', `已引用网页正文到 ${target.label}${warnSuffix}`)
        return
      }
      // ai 面板：复用统一发送栏同一套 uploadFile 管线（落点在平台输入区，用户自己发出）。
      const ref = useAppStore.getState().webviewRefs.get(target.paneId)
      if (!ref) {
        showToast('error', `${target.label} 面板未就绪`)
        return
      }
      const result = await ref.uploadFile({
        filePath: clip.txtPath,
        fileName: clip.fileName,
        mimeType: 'text/plain',
        size: clip.markdown.length
      })
      if (!result.success) {
        showToast('error', result.error || `上传到 ${target.label} 失败`)
        return
      }
      const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
      showToast('success', `已上传到 ${target.label} 输入区${warnSuffix}`)
    },
    [showToast]
  )

  const handleSendClick = useCallback(async (): Promise<void> => {
    const current = computeTargets()
    if (current.length === 0) {
      showToast('info', '布局中没有 AI/Agent 面板')
      return
    }
    const clip = await captureCurrent()
    if (!clip) return
    if (current.length === 1) {
      void deliverToTarget(clip, current[0])
      return
    }
    setMenuTargets(current)
    setSendMenuOpen(true)
  }, [computeTargets, captureCurrent, deliverToTarget, showToast])

  // ── 保存为笔记 ──
  interface RootsInfo {
    roots: string[]
    defaultRoot: string | null
    activeRoot: string | null
  }
  const [rootsInfo, setRootsInfo] = useState<RootsInfo | null>(null)
  const [openRoots, setOpenRoots] = useState<Set<string>>(new Set())
  const [noteWorkspace, setNoteWorkspace] = useState<string | null>(null)
  const [noteFolders, setNoteFolders] = useState<WebClipFolderEntry[] | null>(null)
  const [noteFoldersError, setNoteFoldersError] = useState<string | null>(null)
  const [noteSaving, setNoteSaving] = useState(false)

  // 打开笔记菜单：先抓取，同时并行拉取工作区列表与打开状态
  const handleNoteClick = useCallback(async (): Promise<void> => {
    const clipPromise = captureCurrent()
    void window.api.workbench.listWorkspaceRoots().then((res) => {
      if (res.success && res.data) setRootsInfo(res.data)
    }).catch(() => undefined)
    void window.api.workbench.listActiveWorkspaces().then((res) => {
      if (!res.success || !res.data) return
      setOpenRoots(new Set(res.data.map((entry) => normalizeRoot(entry.workspaceRoot))))
    }).catch(() => undefined)
    const clip = await clipPromise
    if (!clip) return
    setNoteMenuOpen(true)
  }, [captureCurrent])

  const orderedRoots = useMemo(() => {
    if (!rootsInfo) return []
    const last = readLastNoteTarget()
    const rest = rootsInfo.roots.filter((root) => root !== rootsInfo.defaultRoot)
    // 上次选择置顶，其次默认库（预设），其余按原序
    const ordered: string[] = []
    if (last && rest.some((root) => normalizeRoot(root) === normalizeRoot(last.workspace))) {
      ordered.push(rest.find((root) => normalizeRoot(root) === normalizeRoot(last.workspace))!)
    }
    if (rootsInfo.defaultRoot && !ordered.some((root) => root === rootsInfo.defaultRoot)) {
      ordered.push(rootsInfo.defaultRoot)
    }
    for (const root of rest) {
      if (!ordered.includes(root)) ordered.push(root)
    }
    return ordered
  }, [rootsInfo])

  // 进入某个工作区的文件夹级：拉文件夹清单（懒加载，切换工作区时重拉）
  const enterFolderLevel = useCallback((root: string): void => {
    setNoteWorkspace(root)
    setNoteFolders(null)
    setNoteFoldersError(null)
    void window.api.webclip.listFolders(root).then((res) => {
      if (!res.success || !res.data) {
        setNoteFoldersError(res.error || '读取文件夹失败')
        setNoteFolders([])
        return
      }
      setNoteFolders(res.data)
    }).catch(() => {
      setNoteFoldersError('读取文件夹失败')
      setNoteFolders([])
    })
  }, [])

  const handleSaveNote = useCallback(
    async (root: string, folder: string): Promise<void> => {
      const clip = pendingClipRef.current
      if (!clip || noteSaving) return
      setNoteSaving(true)
      try {
        const res = await window.api.webclip.saveNote({
          targetWorkspaceRoot: root,
          folder,
          title: clip.title,
          markdown: clip.markdown,
          sourceUrl: clip.finalUrl
        })
        if (!res.success || !res.data) {
          showToast('error', res.error || '保存笔记失败')
          return
        }
        writeLastNoteTarget({ workspace: root, folder })
        // 保存到当前打开的工作区：主动刷新文件树（watcher 自写抑制不会通知这次落盘），
        // 与 SaveReplyToWorkspaceMenu 同一处理
        const workbench = useWorkbenchStore.getState()
        if (normalizeRoot(workbench.workspacePath) === normalizeRoot(root)) {
          void workbench.loadFileTree().catch(() => undefined)
        }
        const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
        showToast('success', `已保存到 ${basenameOf(root)}${folder ? `/${basenameOf(folder)}` : ''}${warnSuffix}`)
        setNoteMenuOpen(false)
        setNoteWorkspace(null)
      } catch {
        showToast('error', '保存笔记失败')
      } finally {
        setNoteSaving(false)
      }
    },
    [noteSaving, showToast]
  )

  const closeNoteMenu = useCallback((): void => {
    setNoteMenuOpen(false)
    setNoteWorkspace(null)
    setNoteFolders(null)
    setNoteFoldersError(null)
  }, [])

  const canUse = Boolean(activeTab?.url) && !activeTab?.isHibernated
  const lastTarget = noteMenuOpen ? readLastNoteTarget() : null

  const rootIconButtonClass = (enabled: boolean): string =>
    `w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
      enabled ? 'text-gray-600 hover:bg-black/5' : 'text-gray-300 cursor-not-allowed'
    }`

  return (
    <>
      <button
        ref={sendBtnRef}
        type="button"
        onClick={() => void handleSendClick()}
        disabled={!canUse || capturing}
        title="发送网页到 AI/Agent"
        className={rootIconButtonClass(canUse && !capturing)}
      >
        {capturing ? (
          <AppIcon name="progress_activity" size={16} className="animate-spin" />
        ) : (
          <AppIcon name="send" size={16} />
        )}
      </button>
      <button
        ref={noteBtnRef}
        type="button"
        onClick={() => void handleNoteClick()}
        disabled={!canUse || capturing}
        title="保存网页为笔记"
        className={rootIconButtonClass(canUse && !capturing)}
      >
        <AppIcon name="note_add" size={16} />
      </button>

      {/* ── 发送到 AI/agent：多目标选择菜单 ── */}
      {sendMenuOpen && (
        <WorkspaceDropdownMenu
          anchorRef={sendBtnRef}
          onClose={() => setSendMenuOpen(false)}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择发送目标"
        >
          <div className="px-3 py-2 text-label font-medium text-text-secondary">发送到</div>
          <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
            {menuTargets.map((target) => (
              <button
                key={target.paneId}
                type="button"
                onClick={() => {
                  setSendMenuOpen(false)
                  const clip = pendingClipRef.current
                  if (clip) void deliverToTarget(clip, target)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${target.kind === 'agent' ? 'text-primary' : 'text-gray-500'}`}>
                  <AppIcon name={target.kind === 'agent' ? 'smart_toy' : 'send'} size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-text-primary">{target.label}</span>
                  {target.detail && (
                    <span className="block truncate text-caption text-text-secondary">{target.detail}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </WorkspaceDropdownMenu>
      )}

      {/* ── 保存为笔记：工作区 → 子文件夹两级菜单 ── */}
      {noteMenuOpen && (
        <WorkspaceDropdownMenu
          anchorRef={noteBtnRef}
          onClose={closeNoteMenu}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择笔记保存位置"
        >
          {noteWorkspace === null ? (
            <>
              <div className="px-3 py-2 text-label font-medium text-text-secondary">保存到工作区</div>
              <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
                {!rootsInfo && (
                  <div className="px-3 py-4 text-center text-caption text-text-secondary/70">读取中…</div>
                )}
                {orderedRoots.map((root) => {
                  const isDefault = rootsInfo?.defaultRoot === root
                  const isOpen = openRoots.has(normalizeRoot(root))
                  const isLast = Boolean(lastTarget && normalizeRoot(lastTarget.workspace) === normalizeRoot(root))
                  return (
                    <button
                      key={root}
                      type="button"
                      onClick={() => enterFolderLevel(root)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                      title={root}
                    >
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${isDefault ? 'text-primary' : 'text-amber-500'}`}>
                        <AppIcon name={isDefault ? 'home' : 'folder'} size={17} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-body font-medium text-text-primary">{basenameOf(root)}</span>
                          {isDefault && (
                            <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">预设</span>
                          )}
                          {isLast && (
                            <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
                          )}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className={`shrink-0 text-caption ${isOpen ? 'text-emerald-600' : 'text-text-secondary/60'}`}>
                            {isOpen ? '已打开' : '未打开'}
                          </span>
                          <span className="truncate font-mono text-caption text-text-secondary/70">{root}</span>
                        </span>
                      </span>
                      <AppIcon name="chevron_right" size={16} className="shrink-0 text-gray-300" />
                    </button>
                  )
                })}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1 px-1.5 py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setNoteWorkspace(null)
                    setNoteFolders(null)
                    setNoteFoldersError(null)
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-gray-500 hover:bg-black/5"
                  title="返回工作区列表"
                >
                  <AppIcon name="chevron_left" size={17} />
                </button>
                <div className="min-w-0 flex-1 truncate px-1 text-label font-medium text-text-secondary">
                  {basenameOf(noteWorkspace)}
                </div>
              </div>
              <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
                {noteFoldersError && (
                  <div className="px-3 py-2 text-caption text-rose-500">{noteFoldersError}</div>
                )}
                {noteFolders === null && !noteFoldersError && (
                  <div className="px-3 py-4 text-center text-caption text-text-secondary/70">读取中…</div>
                )}
                {noteFolders !== null && (
                  <>
                    {(() => {
                      const isLastRoot = Boolean(
                        lastTarget &&
                        normalizeRoot(lastTarget.workspace) === normalizeRoot(noteWorkspace) &&
                        lastTarget.folder === ''
                      )
                      return (
                        <button
                          type="button"
                          disabled={noteSaving}
                          onClick={() => void handleSaveNote(noteWorkspace, '')}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5"
                        >
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center text-primary">
                            <AppIcon name="home" size={16} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-body font-medium text-text-primary">根目录</span>
                              {isLastRoot && (
                                <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
                              )}
                            </span>
                          </span>
                        </button>
                      )
                    })()}
                    {noteFolders.map((folder) => {
                      const isLast = Boolean(
                        lastTarget &&
                        normalizeRoot(lastTarget.workspace) === normalizeRoot(noteWorkspace) &&
                        lastTarget.folder === folder.path
                      )
                      return (
                        <button
                          key={folder.path}
                          type="button"
                          disabled={noteSaving}
                          onClick={() => void handleSaveNote(noteWorkspace, folder.path)}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5"
                          title={folder.path}
                        >
                          <span style={{ width: folder.depth * 14 }} className="shrink-0" aria-hidden="true" />
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center text-amber-500">
                            <AppIcon name="folder" size={16} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-body font-medium text-text-primary">{folder.name}</span>
                              {isLast && (
                                <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
                              )}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </>
                )}
              </div>
            </>
          )}
        </WorkspaceDropdownMenu>
      )}

      {/* ── 轻量结果提示：面板底部悬浮 pill（与状态指示浮层同一模式） ── */}
      {toast && (
        <div
          className={`pointer-events-none absolute bottom-3 left-1/2 z-popover flex max-w-[85%] -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-200/80 bg-emerald-50/95 text-emerald-700'
              : toast.type === 'error'
                ? 'border-rose-200/80 bg-rose-50/95 text-rose-600'
                : 'border-gray-200/80 bg-white/95 text-gray-600'
          }`}
          role="status"
        >
          <AppIcon
            name={toast.type === 'success' ? 'check' : toast.type === 'error' ? 'error' : 'bolt'}
            size={13}
            className="shrink-0"
          />
          <span className="truncate text-caption">{toast.message}</span>
        </div>
      )}
    </>
  )
}
