// 网页剪藏（webclip）共享控制器：抓取、发送目标分发与保存笔记的全套状态机。
//
// 三处入口共用（自由工作台浏览器面板、文档工作台浏览器表面、浏览器右键菜单）：
// - 抓取：webclip:capture（与 web_fetch 同一清洗引擎），TXT 落盘 webfetch 结果文件夹；
// - 发送到 AI/agent：宿主差异收敛为 WebClipAdapter（目标枚举与投递管线），
//   单目标直投、多目标弹选择菜单、零目标由适配器裁决（提示或自动路由）；
// - 保存为笔记：工作区/子文件夹两级菜单，记住上次选择；保存成功且目标是当前
//   打开的工作区时主动刷新文件树（watcher 自写抑制不通知这次落盘）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWorkbenchStore } from '../../store/workbenchStore'
import type { WebClipCaptureData, WebClipFolderEntry } from '../../../../shared/types/webclip'

const LAST_TARGET_KEY = 'freeWebClipLastNoteTarget'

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

export function basenameOf(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path
}

export function normalizeRoot(path: string | null | undefined): string {
  return (path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export interface WebClipTarget {
  /** 适配器内唯一键：free 为 paneId，workbench 为槽位 id */
  id: string
  kind: 'ai' | 'agent'
  label: string
  detail?: string
}

export interface WebClipToast {
  type: 'success' | 'error' | 'info'
  message: string
}

export type WebClipNotify = (type: WebClipToast['type'], message: string) => void

export interface WebClipAdapter {
  /** 目标在点击时实时计算（面板/槽位集合随布局变化，不能静态快照） */
  computeTargets: () => WebClipTarget[]
  /** 投递到指定目标；结果反馈由实现经 notify 上报 */
  deliver: (clip: WebClipCaptureData, target: WebClipTarget, notify: WebClipNotify) => void | Promise<void>
  /** 零目标时的提示文案；缺省走「打开/新建 AI 槽位投递」自动路由（deliverAuto 必须提供） */
  zeroTargetMessage?: string
  /** 零目标自动路由投递（工作台语义：自动入口经 focusSlotType 定位/创建槽位） */
  deliverAuto?: (clip: WebClipCaptureData, notify: WebClipNotify) => void | Promise<void>
}

export interface WebClipController {
  capturing: boolean
  toast: WebClipToast | null
  notify: WebClipNotify
  startSend: (url: string) => void
  startNote: (url: string) => void
  /** 是否有进行中的发送/笔记流程（供宿主禁用入口） */
  sendMenuOpen: boolean
  menuTargets: WebClipTarget[]
  pickTarget: (target: WebClipTarget) => void
  closeSendMenu: () => void
  noteMenuOpen: boolean
  closeNoteMenu: () => void
  orderedRoots: string[]
  defaultRoot: string | null
  openRoots: Set<string>
  lastTarget: LastNoteTarget | null
  noteWorkspace: string | null
  enterFolderLevel: (root: string) => void
  exitFolderLevel: () => void
  noteFolders: WebClipFolderEntry[] | null
  noteFoldersError: string | null
  noteSaving: boolean
  saveNote: (root: string, folder: string) => void
}

interface RootsInfo {
  roots: string[]
  defaultRoot: string | null
  activeRoot: string | null
}

export function useWebClipController(adapter: WebClipAdapter): WebClipController {
  const [capturing, setCapturing] = useState(false)
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const [menuTargets, setMenuTargets] = useState<WebClipTarget[]>([])
  const [noteMenuOpen, setNoteMenuOpen] = useState(false)
  const [toast, setToast] = useState<WebClipToast | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  // 抓取结果在「菜单已打开但用户还没点选」期间暂存；重开流程会被新抓取覆盖
  const pendingClipRef = useRef<WebClipCaptureData | null>(null)
  const busyRef = useRef(false)
  const adapterRef = useRef(adapter)
  useEffect(() => {
    adapterRef.current = adapter
  })

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  const notify = useCallback<WebClipNotify>((type, message) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    setToast({ type, message })
    toastTimerRef.current = window.setTimeout(() => setToast(null), type === 'error' ? 4200 : 2800)
  }, [])

  // ── 抓取：成功返回数据并暂存；失败弹 toast 返回 null。in-flight 期间屏蔽重复点击。 ──
  const captureUrl = useCallback(
    async (rawUrl: string): Promise<WebClipCaptureData | null> => {
      const url = rawUrl?.trim()
      if (!url || !/^https?:\/\//i.test(url)) {
        notify('info', '当前没有可抓取的网页')
        return null
      }
      if (busyRef.current) return null
      busyRef.current = true
      setCapturing(true)
      try {
        const res = await window.api.webclip.capture(url)
        if (!res.success || !res.data) {
          notify('error', res.error || '抓取网页失败')
          return null
        }
        if (!res.data.markdown.trim()) {
          notify('error', '未提取到正文内容')
          return null
        }
        pendingClipRef.current = res.data
        return res.data
      } catch {
        notify('error', '抓取网页失败')
        return null
      } finally {
        busyRef.current = false
        setCapturing(false)
      }
    },
    [notify]
  )

  const startSend = useCallback(
    (url: string): void => {
      void (async (): Promise<void> => {
        const currentAdapter = adapterRef.current
        const targets = currentAdapter.computeTargets()
        if (targets.length === 0 && !currentAdapter.deliverAuto) {
          notify('info', currentAdapter.zeroTargetMessage || '没有可发送的目标')
          return
        }
        const clip = await captureUrl(url)
        if (!clip) return
        if (targets.length === 0) {
          void currentAdapter.deliverAuto?.(clip, notify)
          return
        }
        if (targets.length === 1) {
          void currentAdapter.deliver(clip, targets[0], notify)
          return
        }
        setMenuTargets(targets)
        setSendMenuOpen(true)
      })()
    },
    [captureUrl, notify]
  )

  const pickTarget = useCallback(
    (target: WebClipTarget): void => {
      setSendMenuOpen(false)
      const clip = pendingClipRef.current
      if (clip) void adapterRef.current.deliver(clip, target, notify)
    },
    [notify]
  )

  const closeSendMenu = useCallback((): void => {
    setSendMenuOpen(false)
  }, [])

  // ── 保存为笔记 ──
  const [rootsInfo, setRootsInfo] = useState<RootsInfo | null>(null)
  const [openRoots, setOpenRoots] = useState<Set<string>>(new Set())
  const [noteWorkspace, setNoteWorkspace] = useState<string | null>(null)
  const [noteFolders, setNoteFolders] = useState<WebClipFolderEntry[] | null>(null)
  const [noteFoldersError, setNoteFoldersError] = useState<string | null>(null)
  const [noteSaving, setNoteSaving] = useState(false)

  // 打开笔记菜单：先抓取，同时并行拉取工作区列表与打开状态
  const startNote = useCallback(
    (url: string): void => {
      void (async (): Promise<void> => {
        const clipPromise = captureUrl(url)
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
      })()
    },
    [captureUrl]
  )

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

  const exitFolderLevel = useCallback((): void => {
    setNoteWorkspace(null)
    setNoteFolders(null)
    setNoteFoldersError(null)
  }, [])

  const saveNote = useCallback(
    (root: string, folder: string): void => {
      void (async (): Promise<void> => {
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
            notify('error', res.error || '保存笔记失败')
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
          notify('success', `已保存到 ${basenameOf(root)}${folder ? `/${basenameOf(folder)}` : ''}${warnSuffix}`)
          setNoteMenuOpen(false)
          setNoteWorkspace(null)
        } catch {
          notify('error', '保存笔记失败')
        } finally {
          setNoteSaving(false)
        }
      })()
    },
    [noteSaving, notify]
  )

  const closeNoteMenu = useCallback((): void => {
    setNoteMenuOpen(false)
    setNoteWorkspace(null)
    setNoteFolders(null)
    setNoteFoldersError(null)
  }, [])

  // 菜单打开当帧读取上次选择（标签展示用），与打开前的陈旧值无关
  const lastTarget = noteMenuOpen ? readLastNoteTarget() : null

  return {
    capturing,
    toast,
    notify,
    startSend,
    startNote,
    sendMenuOpen,
    menuTargets,
    pickTarget,
    closeSendMenu,
    noteMenuOpen,
    closeNoteMenu,
    orderedRoots,
    defaultRoot: rootsInfo?.defaultRoot ?? null,
    openRoots,
    lastTarget,
    noteWorkspace,
    enterFolderLevel,
    exitFolderLevel,
    noteFolders,
    noteFoldersError,
    noteSaving,
    saveNote
  }
}
