import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { AgentPopover } from './AgentPopover'
import type { AgentApprovalRequest, AgentSessionSummary } from '../../../types/agent'
import { baseName, formatHistoryTime, normalizePath } from './agentRenderUtils'

interface AgentHistoryTarget {
  id: string
  title: string
}

export interface AgentHistoryMenuHandle {
  close: () => void
}

interface AgentHistoryMenuProps {
  sessions: AgentSessionSummary[]
  currentSessionId: string | null
  workspacePath: string | null
  isViewingCurrentSession: boolean
  pendingApprovalsBySession: ReadonlyMap<string, AgentApprovalRequest[]>
  branchNumberById: ReadonlyMap<string, number>
  backgroundApprovalSessionCount: number
  backgroundRunningSessionCount: number
  hasUnreadSessions: boolean
  fetchSessions: () => Promise<void>
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<boolean>
  copyText: (text: string) => Promise<boolean>
  onNewSession: () => void
  onSelectSession: (sessionId: string) => void
  onJumpToApprovalSession: (sessionId: string) => void
  setRenameTarget: (target: AgentHistoryTarget) => void
  setDeleteTarget: (target: AgentHistoryTarget) => void
}

/** 历史会话入口、搜索列表、等待确认区与行内/更多操作。重命名和删除的实际确认弹层仍由入口编排。 */
export const AgentHistoryMenu = forwardRef<AgentHistoryMenuHandle, AgentHistoryMenuProps>(function AgentHistoryMenu({
  sessions,
  currentSessionId,
  workspacePath,
  isViewingCurrentSession,
  pendingApprovalsBySession,
  branchNumberById,
  backgroundApprovalSessionCount,
  backgroundRunningSessionCount,
  hasUnreadSessions,
  fetchSessions,
  setSessionPinned,
  copyText,
  onNewSession,
  onSelectSession,
  onJumpToApprovalSession,
  setRenameTarget,
  setDeleteTarget
}: AgentHistoryMenuProps, ref): JSX.Element {
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false)
  const [foreignHistoryOpen, setForeignHistoryOpen] = useState(false)
  const [historySearchQuery, setHistorySearchQuery] = useState('')
  /** 历史行操作菜单："更多"按钮锚定触发按钮坐标，右键（cursor 模式）锚定鼠标坐标。 */
  const [historyMoreMenu, setHistoryMoreMenu] = useState<{
    id: string
    x: number
    y: number
    yUp: number
    /** 右键触发：菜单定位到光标，并额外提供重命名 / 删除项 */
    cursor?: boolean
    name?: string
    title?: string
    pinned?: boolean
  } | null>(null)
  const [historyListToast, setHistoryListToast] = useState<string | null>(null)

  useImperativeHandle(ref, () => ({
    close: () => setHistoryMenuOpen(false)
  }), [])

  const historyToastTimerRef = useRef<number | null>(null)
  const showHistoryToast = useCallback((text: string): void => {
    setHistoryListToast(text)
    if (historyToastTimerRef.current) window.clearTimeout(historyToastTimerRef.current)
    historyToastTimerRef.current = window.setTimeout(() => setHistoryListToast(null), 2500)
  }, [])

  const handleToggleSessionPinned = useCallback(
    async (sessionId: string, pinned: boolean): Promise<void> => {
      setHistoryMoreMenu(null)
      const ok = await setSessionPinned(sessionId, pinned)
      if (!ok) showHistoryToast('置顶状态更新失败')
    },
    [setSessionPinned, showHistoryToast]
  )

  // 历史行"更多"菜单：点击外部 / Esc 关闭。
  useEffect(() => {
    if (!historyMoreMenu) return
    const onPointerDown = (e: MouseEvent): void => {
      // 菜单内部与"更多"触发按钮的按下不算"外部"：否则 capture 阶段先卸载菜单，
      // 菜单项的 click 将落在已脱离文档的节点上而无法触发。
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-history-more-menu], [data-history-more-trigger]')) return
      setHistoryMoreMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setHistoryMoreMenu(null)
      }
    }
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [historyMoreMenu])

  const handleCopySession = useCallback(
    async (sessionId: string, kind: 'transcript' | 'path'): Promise<void> => {
      setHistoryMoreMenu(null)
      try {
        const res = await window.api.agentGetSessionExport(sessionId)
        if (!res.success || !res.data) {
          showHistoryToast(res.error || '读取会话失败')
          return
        }
        if (kind === 'transcript') {
          if (!res.data.transcript.trim()) {
            showHistoryToast('该会话还没有对话内容')
            return
          }
          const ok = await copyText(res.data.transcript)
          showHistoryToast(ok ? '对话已复制' : '复制失败')
        } else {
          if (!res.data.filePath) {
            showHistoryToast('该会话还没有落盘文件')
            return
          }
          const ok = await copyText(res.data.filePath)
          showHistoryToast(ok ? '路径已复制' : '复制失败')
        }
      } catch (err) {
        console.warn('[AgentCard] copy session export failed:', err)
        showHistoryToast('复制失败')
      }
    },
    [copyText, showHistoryToast]
  )

  // 菜单内触发会话切换时保持原有时序：先关闭历史弹层，再交给入口执行恢复/新建编排。
  const handleNewSession = useCallback((): void => {
    setHistoryMenuOpen(false)
    onNewSession()
  }, [onNewSession])

  const handleSelectSession = useCallback(
    (sessionId: string): void => {
      setHistoryMenuOpen(false)
      onSelectSession(sessionId)
    },
    [onSelectSession]
  )

  const handleJumpToApprovalSession = useCallback(
    (sessionId: string): void => {
      setHistoryMenuOpen(false)
      onJumpToApprovalSession(sessionId)
    },
    [onJumpToApprovalSession]
  )

  const hasBackgroundRunning = backgroundRunningSessionCount > 0
  const historyStatusParts: string[] = []
  if (backgroundApprovalSessionCount > 0) {
    historyStatusParts.push(`${backgroundApprovalSessionCount} 个后台对话等待确认`)
  }
  if (hasBackgroundRunning) {
    historyStatusParts.push(`${backgroundRunningSessionCount} 个后台对话运行中`)
  }
  if (backgroundApprovalSessionCount === 0 && hasUnreadSessions) {
    historyStatusParts.push('有已完成未查看的后台对话')
  }
  const historyButtonTitle =
    historyStatusParts.length > 0 ? `对话历史（${historyStatusParts.join(' · ')}）` : '对话历史'

  return (
    <>
            <div className="relative flex items-center justify-center">
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !historyMenuOpen
                  setHistoryMenuOpen(nextOpen)
                  if (nextOpen) {
                    setForeignHistoryOpen(false)
                    setHistorySearchQuery('')
                    void fetchSessions()
                  }
                }}
                className={`relative w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${
                  historyMenuOpen
                    ? 'text-primary bg-blue-50 hover:bg-blue-100 dark:bg-primary-fill/20 dark:hover:bg-primary-fill/25'
                    : hasBackgroundRunning
                      ? 'text-primary hover:bg-black/5 dark:hover:bg-white/10'
                      : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
                }`}
                title={historyButtonTitle}
                aria-label="对话历史"
              >
                {hasBackgroundRunning && (
                  <svg
                    className="pointer-events-none absolute inset-0 w-full h-full agent-history-ring-spin"
                    viewBox="0 0 28 28"
                    aria-hidden="true"
                  >
                    <circle
                      cx="14"
                      cy="14"
                      r="12.5"
                      fill="none"
                      strokeWidth="2"
                      strokeLinecap="round"
                      className="stroke-primary agent-history-ring-arc"
                    />
                  </svg>
                )}
                <AppIcon name="history" size={20} />
                {backgroundApprovalSessionCount > 0 ? (
                  <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-amber-500 text-white text-tiny font-semibold flex items-center justify-center shadow-sm ring-1 ring-white dark:ring-gray-900">
                    {backgroundApprovalSessionCount > 9 ? '9+' : backgroundApprovalSessionCount}
                  </span>
                ) : hasUnreadSessions ? (
                  <span className="pointer-events-none absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-primary-fill ring-1 ring-white dark:ring-gray-900" />
                ) : null}
              </button>

              <AgentPopover
                open={historyMenuOpen}
                onClose={() => setHistoryMenuOpen(false)}
                align="right"
                placement="bottom"
                className="w-80 max-h-[80vh] flex flex-col text-text-primary"
              >
                    <div className="px-3.5 py-2.5 flex items-center justify-between border-b border-gray-100 dark:border-gray-700/60 shrink-0">
                      <span className="text-body font-semibold text-text-primary dark:text-gray-100 tracking-tight">
                        对话历史
                      </span>
                      <button
                        type="button"
                        onClick={handleNewSession}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-fill hover:bg-primary-fill/90 text-white text-label font-medium shadow-sm transition-all active:scale-95"
                      >
                        <AppIcon name="add" size={14} strokeWidth={2.5} />
                        <span>新对话</span>
                      </button>
                    </div>

                    <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700/60 bg-gray-50/50 dark:bg-slate-800/50 shrink-0">
                      <div className="flex items-center gap-2 px-2.5 py-1.5 bg-white dark:bg-slate-700/60 rounded-lg border border-gray-200/70 dark:border-gray-600/60 focus-within:border-primary/60 transition-colors">
                        <AppIcon name="search" size={14} className="text-text-secondary/60 shrink-0" />
                        <input
                          type="text"
                          value={historySearchQuery}
                          onChange={(e) => setHistorySearchQuery(e.target.value)}
                          placeholder="搜索历史对话..."
                          className="w-full bg-transparent text-label text-text-primary dark:text-gray-100 placeholder:text-text-secondary/50 focus:outline-none"
                        />
                        {historySearchQuery && (
                          <button
                            type="button"
                            onClick={() => setHistorySearchQuery('')}
                            className="text-text-secondary/60 hover:text-text-primary p-0.5 rounded"
                          >
                            <AppIcon name="close" size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {historyMenuOpen && (() => {
                      const query = historySearchQuery.trim().toLowerCase()
                      const matchesQuery = (item: (typeof sessions)[number]) => {
                        if (!query) return true
                        const title = (item.title || '').toLowerCase()
                        const name = (item.name || '').toLowerCase()
                        const branchPrompt = (item.firstBranchMessage || '').toLowerCase()
                        const parentTitle = (item.parentSessionTitle || '').toLowerCase()
                        const model = (item.model || '').toLowerCase()
                        const cwd = (item.cwd || '').toLowerCase()
                        return (
                          title.includes(query) ||
                          name.includes(query) ||
                          branchPrompt.includes(query) ||
                          parentTitle.includes(query) ||
                          model.includes(query) ||
                          cwd.includes(query)
                        )
                      }

                      const currentWorkspaceSessions = sessions
                        .filter(
                          (item) => !item.cwd || normalizePath(item.cwd) === normalizePath(workspacePath)
                        )
                        .filter(matchesQuery)
                      const foreignWorkspaceSessions = sessions
                        .filter(
                          (item) => item.cwd && normalizePath(item.cwd) !== normalizePath(workspacePath)
                        )
                        .filter(matchesQuery)

                      const isForeignSectionOpen = foreignHistoryOpen || Boolean(query)

                      interface HistoryTreeRow {
                        item: (typeof sessions)[number]
                        depth: number
                        isLastChild: boolean
                        hasChildren: boolean
                        ancestorLineContinuing: boolean
                      }

                      const compareHistoryItems = (
                        a: (typeof sessions)[number],
                        b: (typeof sessions)[number]
                      ): number =>
                        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
                        b.updatedAt - a.updatedAt

                      const buildTreeRows = (list: (typeof sessions)): HistoryTreeRow[] => {
                        if (query) {
                          return [...list].sort(compareHistoryItems).map((item) => ({
                            item,
                            depth: 0,
                            isLastChild: true,
                            hasChildren: false,
                            ancestorLineContinuing: false
                          }))
                        }
                        const presentIds = new Set(list.map((s) => s.id))
                        const childrenByParent = new Map<string, (typeof sessions)>()
                        const roots: (typeof sessions) = []
                        for (const s of list) {
                          if (s.parentSessionId && presentIds.has(s.parentSessionId)) {
                            const arr = childrenByParent.get(s.parentSessionId) ?? []
                            arr.push(s)
                            childrenByParent.set(s.parentSessionId, arr)
                          } else {
                            roots.push(s)
                          }
                        }
                        for (const children of childrenByParent.values()) {
                          children.sort(compareHistoryItems)
                        }
                        const hasPinnedMember = (
                          item: (typeof sessions)[number],
                          visiting: Set<string>
                        ): boolean => {
                          if (item.pinned) return true
                          if (visiting.has(item.id)) return false
                          visiting.add(item.id)
                          const pinned = (childrenByParent.get(item.id) ?? []).some((child) =>
                            hasPinnedMember(child, visiting)
                          )
                          visiting.delete(item.id)
                          return pinned
                        }
                        roots.sort(
                          (a, b) =>
                            Number(hasPinnedMember(b, new Set())) -
                              Number(hasPinnedMember(a, new Set())) ||
                            compareHistoryItems(a, b)
                        )
                        const rows: HistoryTreeRow[] = []
                        const visited = new Set<string>()
                        const walk = (
                          item: (typeof sessions)[number],
                          depth: number,
                          isLastChild: boolean,
                          ancestorLineContinuing: boolean
                        ) => {
                          if (visited.has(item.id)) return
                          visited.add(item.id)
                          const children = childrenByParent.get(item.id) ?? []
                          rows.push({
                            item,
                            depth,
                            isLastChild,
                            hasChildren: children.length > 0,
                            ancestorLineContinuing
                          })
                          children.forEach((child, idx) => {
                            walk(child, Math.min(depth + 1, 2), idx === children.length - 1, !isLastChild)
                          })
                        }
                        roots.forEach((root, idx) => walk(root, 0, idx === roots.length - 1, false))
                        return rows
                      }

                      const renderSessionRow = (row: HistoryTreeRow, isForeign: boolean) => {
                        const { item, depth, isLastChild } = row
                        const isCurrent = item.id === currentSessionId
                        const isItemRunning = item.isRunning ?? false
                        const rowPendingApprovals = pendingApprovalsBySession.get(item.id) ?? []
                        const rowPendingCount = Math.max(
                          item.pendingApprovalCount ?? 0,
                          rowPendingApprovals.length
                        )
                        const isWaitingApproval = rowPendingCount > 0
                        const isFork = Boolean(item.parentSessionId || item.parentSessionTitle)
                        const branchNo = branchNumberById.get(item.id)
                        const foreignWorkspace = isForeign && item.cwd ? baseName(item.cwd) : null
                        const dateStr = item.updatedAt
                          ? formatHistoryTime(item.updatedAt)
                          : ''
                        const isNested = depth > 0
                        const isPendingBranch = isFork && !item.name && !item.firstBranchMessage
                        const primaryLabel = isNested
                          ? (item.name || item.firstBranchMessage || '待继续提问…')
                          : isFork
                            ? (item.name || item.firstBranchMessage || item.title || '新对话')
                            : (item.title || '新对话')
                        const indentClass = depth === 0 ? 'px-3.5' : depth === 1 ? 'pl-8 pr-3.5' : 'pl-11 pr-3.5'

                        return (
                          <div
                            key={item.id}
                            onClick={() => handleSelectSession(item.id)}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              setHistoryMoreMenu({
                                id: item.id,
                                x: e.clientX,
                                y: e.clientY,
                                yUp: e.clientY,
                                cursor: true,
                                name: item.name,
                                title: item.title,
                                pinned: item.pinned
                              })
                            }}
                            className={`relative group ${indentClass} ${isNested ? 'py-2' : 'py-2.5'} cursor-pointer flex items-start gap-2.5 transition-colors ${
                              isCurrent
                                ? 'bg-primary-fill/10 hover:bg-primary-fill/15 dark:bg-primary-fill/15 dark:hover:bg-primary-fill/20'
                                : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            {/* 树形连接线：父行从自身图标底部向下引竖线，子行竖线与其对齐衔接，
                                横向短线延伸到子图标边缘。AppIcon 有 0.85 光学缩放，size=16 的
                                实际渲染盒为 13.6px，竖线包壳宽度与图标盒对齐保证中心重合。 */}
                            {!isNested && row.hasChildren && (
                              <span className="pointer-events-none absolute left-3.5 top-[25px] bottom-0 flex w-[13.6px] justify-center">
                                <span className="w-px h-full bg-gray-200 dark:bg-white/15" />
                              </span>
                            )}
                            {isNested && (
                              <>
                                <span
                                  className={`pointer-events-none absolute top-0 flex w-[13.6px] justify-center ${
                                    depth === 1 ? 'left-3.5' : 'left-8'
                                  } ${
                                    isLastChild ? 'h-[17px]' : 'bottom-0'
                                  }`}
                                >
                                  <span className="w-px h-full bg-gray-200 dark:bg-white/15" />
                                </span>
                                <span
                                  className={`pointer-events-none absolute top-4 h-px bg-gray-200 dark:bg-white/15 ${
                                    depth === 1 ? 'left-[21px] w-[11px]' : 'left-[39px] w-[5px]'
                                  }`}
                                />
                                {depth === 1 && row.hasChildren && (
                                  <span className="pointer-events-none absolute left-8 top-[23px] bottom-0 flex w-[13.6px] justify-center">
                                    <span className="w-px h-full bg-gray-200 dark:bg-white/15" />
                                  </span>
                                )}
                                {depth === 2 && row.ancestorLineContinuing && (
                                  <span className="pointer-events-none absolute left-3.5 top-0 bottom-0 flex w-[13.6px] justify-center">
                                    <span className="w-px h-full bg-gray-200 dark:bg-white/15" />
                                  </span>
                                )}
                              </>
                            )}
                            {item.unread &&
                            !isItemRunning &&
                            !isWaitingApproval &&
                            !(isViewingCurrentSession && isCurrent) ? (
                              // 未读时蓝点替换消息图标位：AppIcon size=16 经 0.85 光学缩放
                              // 实际渲染 13.6px，同尺寸容器居中放置保证与图标位像素级对齐。
                              <span
                                className="shrink-0 mt-0.5 w-[13.6px] h-[13.6px] flex items-center justify-center"
                                title="后台已完成，未查看"
                              >
                                <span className="w-2 h-2 rounded-full bg-primary-fill" />
                              </span>
                            ) : isWaitingApproval ? (
                              <AppIcon
                                name="shield_alert"
                                size={16}
                                className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
                              />
                            ) : (
                              <AppIcon
                                name={isFork ? 'git_branch' : 'chat'}
                                size={16}
                                className={`shrink-0 mt-0.5 ${
                                  isFork ? 'text-primary' : 'text-text-secondary dark:text-gray-400'
                                }`}
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isFork && (
                                  <span className="shrink-0 px-1.5 rounded-full bg-blue-50 dark:bg-primary-fill/20 text-primary dark:text-blue-300 text-tiny font-semibold">
                                    {branchNo ? `#${branchNo}` : '分支'}
                                  </span>
                                )}
                                <span
                                  className={`truncate leading-snug ${
                                    isNested ? 'text-label font-medium' : 'text-body font-medium'
                                  } ${
                                    isPendingBranch
                                      ? 'text-text-secondary dark:text-gray-400 italic font-normal'
                                      : 'text-text-primary dark:text-gray-100'
                                  }`}
                                  title={primaryLabel}
                                >
                                  {primaryLabel}
                                </span>
                                {item.pinned && (
                                  <span
                                    className="shrink-0 ml-auto text-primary dark:text-blue-300"
                                    title="已置顶"
                                  >
                                    <AppIcon name="push_pin" size={12} />
                                  </span>
                                )}
                              </div>
                              <div className="text-caption font-mono text-text-secondary dark:text-gray-400 mt-1 flex items-center gap-1.5">
                                <span>{[dateStr, item.model].filter(Boolean).join(' · ')}</span>
                                {foreignWorkspace && (
                                  <span
                                    className="inline-flex items-center gap-1 text-text-secondary/70 truncate max-w-[130px]"
                                    title={item.cwd}
                                  >
                                    <AppIcon name="folder" size={12} className="shrink-0" />
                                    <span className="truncate">{foreignWorkspace}</span>
                                  </span>
                                )}
                              </div>
                              {isFork && !isNested && item.parentSessionTitle && (
                                <div className="text-caption text-text-secondary/80 dark:text-gray-400 mt-0.5 truncate">
                                  分支自「{item.parentSessionTitle}」
                                </div>
                              )}
                            </div>
                            {isWaitingApproval ? (
                              <span className="shrink-0 mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 text-tiny font-semibold">
                                <AppIcon name="shield_alert" size={12} />
                                <span>{rowPendingCount > 1 ? `待确认·${rowPendingCount}` : '待确认'}</span>
                              </span>
                            ) : isItemRunning ? (
                              <AppIcon
                                name="progress_activity"
                                size={14}
                                className="shrink-0 mt-0.5 text-primary animate-spin"
                              />
                            ) : null}
                            {/* 行内操作浮层：不占布局宽度，仅 hover 该行时浮现，盖住右侧长文本。 */}
                            <div
                              className={`absolute right-2 top-1/2 -translate-y-1/2 z-10 flex items-center gap-0.5 rounded-lg bg-white dark:bg-slate-800 shadow-sm border border-gray-200/70 dark:border-white/10 px-1 py-0.5 transition-opacity duration-150 ${
                                historyMoreMenu?.id === item.id
                                  ? 'opacity-100'
                                  : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleToggleSessionPinned(item.id, !item.pinned)
                                }}
                                className={`p-1 rounded-md transition-colors ${
                                  item.pinned
                                    ? 'text-primary bg-blue-50 dark:bg-primary-fill/20'
                                    : 'text-gray-400 hover:text-primary hover:bg-blue-50 dark:hover:bg-primary-fill/20'
                                }`}
                                title={item.pinned ? '取消置顶' : '置顶'}
                              >
                                <AppIcon name="push_pin" size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setRenameTarget({ id: item.id, title: item.name || item.title || '' })
                                }}
                                className="p-1 rounded-md text-gray-400 hover:text-primary hover:bg-blue-50 dark:hover:bg-primary-fill/20 transition-colors"
                                title="重命名"
                              >
                                <AppIcon name="edit" size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setDeleteTarget({ id: item.id, title: item.title || '新对话' })
                                }}
                                className="p-1 rounded-md text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors"
                                title="删除会话"
                              >
                                <AppIcon name="delete" size={14} />
                              </button>
                              <button
                                type="button"
                                data-history-more-trigger
                                onClick={(e) => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setHistoryMoreMenu(
                                    historyMoreMenu?.id === item.id
                                      ? null
                                      : {
                                          id: item.id,
                                          x: rect.right,
                                          y: rect.bottom + 4,
                                          yUp: rect.top - 4,
                                          pinned: item.pinned
                                        }
                                  )
                                }}
                                className={`p-1 rounded-md transition-colors ${
                                  historyMoreMenu?.id === item.id
                                    ? 'text-primary bg-blue-50 dark:bg-primary-fill/20'
                                    : 'text-gray-400 hover:text-primary hover:bg-blue-50 dark:hover:bg-primary-fill/20'
                                }`}
                                title="更多"
                              >
                                <AppIcon name="more_horiz" size={14} />
                              </button>
                            </div>
                          </div>
                        )
                      }

                      const currentRows = buildTreeRows(currentWorkspaceSessions)
                      const foreignRows = buildTreeRows(foreignWorkspaceSessions)
                      const waitingSessions = !query
                        ? sessions.filter(
                            (item) =>
                              Math.max(
                                item.pendingApprovalCount ?? 0,
                                (pendingApprovalsBySession.get(item.id) ?? []).length
                              ) > 0
                          )
                        : []

                      return (
                        <>
                          <div className="max-h-[380px] overflow-y-auto py-1">
                            {waitingSessions.length > 0 && (
                              <div className="mb-1 border-b border-amber-200/70 dark:border-amber-500/20 bg-amber-50/60 dark:bg-amber-950/25">
                                <div className="px-3.5 py-1.5 flex items-center gap-1.5 text-caption font-semibold text-amber-800 dark:text-amber-300">
                                  <AppIcon name="shield_alert" size={12} className="shrink-0" />
                                  <span>等待你确认 ({waitingSessions.length})</span>
                                </div>
                                <div className="pb-1">
                                  {waitingSessions.map((item) => {
                                    const reqs = pendingApprovalsBySession.get(item.id) ?? []
                                    const count = Math.max(item.pendingApprovalCount ?? 0, reqs.length)
                                    const headline =
                                      reqs[0]?.narration?.headline || reqs[0]?.reason || '有操作等待你的确认'
                                    const title = item.name || item.firstBranchMessage || item.title || '新对话'
                                    const isForeignItem = Boolean(
                                      item.cwd &&
                                        workspacePath &&
                                        normalizePath(item.cwd) !== normalizePath(workspacePath)
                                    )
                                    const isCurrent = item.id === currentSessionId
                                    return (
                                      <button
                                        key={`waiting-${item.id}`}
                                        type="button"
                                        onClick={() => {
                                          if (isCurrent) {
                                            setHistoryMenuOpen(false)
                                          } else {
                                            handleJumpToApprovalSession(item.id)
                                          }
                                        }}
                                        className={`w-full px-3.5 py-2 text-left flex items-start gap-2 transition-colors ${
                                          isCurrent
                                            ? 'bg-amber-100/70 dark:bg-amber-500/20'
                                            : 'hover:bg-amber-100/50 dark:hover:bg-amber-500/10'
                                        }`}
                                      >
                                        <AppIcon
                                          name="shield_alert"
                                          size={14}
                                          className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
                                        />
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="text-label font-medium text-text-primary truncate">
                                              {title}
                                            </span>
                                            {isForeignItem && item.cwd && (
                                              <span className="shrink-0 inline-flex items-center gap-0.5 text-caption text-text-secondary">
                                                <AppIcon name="folder" size={12} />
                                                <span className="truncate max-w-[88px]">
                                                  {baseName(item.cwd)}
                                                </span>
                                              </span>
                                            )}
                                          </div>
                                          <div className="text-caption text-text-secondary truncate">
                                            {headline}
                                          </div>
                                        </div>
                                        <span className="shrink-0 mt-0.5 px-1.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 dark:bg-amber-500/25 dark:text-amber-200 text-tiny font-semibold">
                                          {count > 1 ? `待确认·${count}` : '待确认'}
                                        </span>
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                            {currentRows.length === 0 ? (
                              <div className="px-3 py-4 text-center text-text-secondary text-caption">
                                {query ? '无匹配对话' : '暂无历史对话'}
                              </div>
                            ) : (
                              currentRows.map((row) => renderSessionRow(row, false))
                            )}
                          </div>

                          {foreignRows.length > 0 && (
                            <div className="border-t border-gray-100 dark:border-gray-700/70 bg-gray-50/50 dark:bg-slate-800/80 shrink-0">
                              <button
                                type="button"
                                onClick={() => setForeignHistoryOpen(!foreignHistoryOpen)}
                                className="w-full px-3.5 py-2.5 flex items-center gap-2 text-text-secondary hover:text-text-primary hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer select-none transition-colors"
                              >
                                <AppIcon
                                  name={isForeignSectionOpen ? 'expand_more' : 'chevron_right'}
                                  size={15}
                                  className="text-text-secondary transition-transform"
                                />
                                <span className="text-label font-medium">其他工作区</span>
                              </button>
                              {isForeignSectionOpen && (
                                <div className="border-t border-gray-100 dark:border-gray-700/60 max-h-60 overflow-y-auto py-1 bg-white dark:bg-slate-800">
                                  {foreignRows.map((row) => renderSessionRow(row, true))}
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )
                    })()}

                    {/* 复制结果反馈：吸附在列表底部，不占布局。 */}
                    {historyListToast && (
                      <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded-full bg-gray-800/90 dark:bg-black/80 text-white text-caption whitespace-nowrap shadow-lg pointer-events-none">
                        {historyListToast}
                      </div>
                    )}
              </AgentPopover>
            </div>

            {/* 历史行"更多"菜单：fixed 定位避免被 popover 的 overflow 裁剪。 */}
            {historyMoreMenu && (
              <div
                key={historyMoreMenu.id}
                data-history-more-menu
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.preventDefault()}
                className={`fixed z-modal agent-solid-menu rounded-xl py-1 min-w-[148px] text-label text-text-primary shadow-float context-menu-animate ${
                  historyMoreMenu.y + (historyMoreMenu.cursor ? 180 : 110) < window.innerHeight
                    ? historyMoreMenu.cursor
                      ? ''
                      : 'context-menu-origin-top-right'
                    : `context-menu-animate-up${historyMoreMenu.cursor ? '' : ' context-menu-origin-bottom-right'}`
                }`}
                style={
                  historyMoreMenu.y + (historyMoreMenu.cursor ? 180 : 110) < window.innerHeight
                    ? {
                        top: historyMoreMenu.y,
                        ...(historyMoreMenu.cursor
                          ? { left: Math.max(8, Math.min(historyMoreMenu.x, window.innerWidth - 156)) }
                          : { right: Math.max(8, window.innerWidth - historyMoreMenu.x) })
                      }
                    : {
                        bottom: Math.max(8, window.innerHeight - historyMoreMenu.yUp),
                        ...(historyMoreMenu.cursor
                          ? { left: Math.max(8, Math.min(historyMoreMenu.x, window.innerWidth - 156)) }
                          : { right: Math.max(8, window.innerWidth - historyMoreMenu.x) })
                      }
                }
              >
                <button
                  type="button"
                  onClick={() => void handleToggleSessionPinned(historyMoreMenu.id, !historyMoreMenu.pinned)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                >
                  <AppIcon name="push_pin" size={14} className="text-text-secondary shrink-0" />
                  <span>{historyMoreMenu.pinned ? '取消置顶' : '置顶'}</span>
                </button>
                {historyMoreMenu.cursor && (
                  <button
                    type="button"
                    onClick={() => {
                      const menu = historyMoreMenu
                      setHistoryMoreMenu(null)
                      setRenameTarget({ id: menu.id, title: menu.name || menu.title || '' })
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                  >
                    <AppIcon name="edit" size={14} className="text-text-secondary shrink-0" />
                    <span>重命名</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopySession(historyMoreMenu.id, 'transcript')}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                >
                  <AppIcon name="content_copy" size={14} className="text-text-secondary shrink-0" />
                  <span>复制对话</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopySession(historyMoreMenu.id, 'path')}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                >
                  <AppIcon name="link" size={14} className="text-text-secondary shrink-0" />
                  <span>复制文件路径</span>
                </button>
                {historyMoreMenu.cursor && (
                  <>
                    <div className="my-1 border-t border-gray-100 dark:border-white/10" />
                    <button
                      type="button"
                      onClick={() => {
                        const menu = historyMoreMenu
                        setHistoryMoreMenu(null)
                        setDeleteTarget({ id: menu.id, title: menu.title || '新对话' })
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors"
                    >
                      <AppIcon name="delete" size={14} className="shrink-0" />
                      <span>删除会话</span>
                    </button>
                  </>
                )}
              </div>
            )}
    </>
  )
})
