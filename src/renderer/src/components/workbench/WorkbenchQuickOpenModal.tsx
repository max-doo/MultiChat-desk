import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { flattenSortedFiles, useWorkbenchStore } from '../../store/workbenchStore'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import { AppIcon } from '../icons/AppIcon'
import { WorkbenchDocumentIcon } from './FileTypeIcon'
import { filterWorkspaceFiles } from './workbenchWikiLinks'
import { useFilePaneId } from '../../store/workbenchPaneContext'

/** 弹层固定宽度（px）：与触发按钮宽度无关，宽列表便于扫读路径 */
const QUICK_OPEN_WIDTH = 380

function getParentRelativeDir(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/')
  return idx === -1 ? '根目录' : relativePath.slice(0, idx)
}

export default function WorkbenchQuickOpenModal(): JSX.Element | null {
  const isQuickOpenOpen = useWorkbenchStore((s) => s.isQuickOpenOpen)
  const setQuickOpenOpen = useWorkbenchStore((s) => s.setQuickOpenOpen)
  const anchorRect = useWorkbenchStore((s) => s.quickOpenAnchorRect)
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const fileSort = useWorkbenchStore((s) => s.fileSort)
  const openTabs = useWorkbenchStore((s) => s.openTabs)
  const openFile = useWorkbenchStore((s) => s.openFile)
  const createUntitledNote = useWorkbenchStore((s) => s.createUntitledNote)
  const filePaneId = useFilePaneId()

  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)

  const allFiles = useMemo<WorkbenchFileNode[]>(
    () => flattenSortedFiles(fileTree, fileSort),
    [fileTree, fileSort]
  )

  const openPathSet = useMemo(() => new Set(openTabs.map((t) => t.path)), [openTabs])

  const filteredFiles = useMemo(() => {
    return filterWorkspaceFiles(allFiles, query)
  }, [allFiles, query])

  useEffect(() => {
    if (!isQuickOpenOpen) return
    setQuery('')
    setSelectedIndex(0)
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [isQuickOpenOpen])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  useEffect(() => {
    if (!isQuickOpenOpen) return
    const item = listRef.current?.querySelector<HTMLElement>(`[data-quick-open-idx="${selectedIndex}"]`)
    item?.scrollIntoView({ block: 'nearest' })
  }, [isQuickOpenOpen, selectedIndex])

  // 弹层式关闭行为：Esc 与外部点击（原 Modal 居中弹窗同款语义）
  useEffect(() => {
    if (!isQuickOpenOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setQuickOpenOpen(false)
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target)) return
      setQuickOpenOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [isQuickOpenOpen, setQuickOpenOpen])

  const handleOpenSelected = (file: WorkbenchFileNode | undefined) => {
    if (!file) return
    setQuickOpenOpen(false)
    void openFile(file.path, { forcePermanent: true })
  }

  if (!isQuickOpenOpen) return null

  // 定位（用户需求 2026-11-29）：弹层靠近触发来源而不是窗口居中——
  // 鼠标点击触发：水平居中于触发按钮、贴按钮下缘；
  // 键盘触发（无锚点）：面板内容区顶部居中（legacy 工作台退化为视口顶部居中）。
  let posLeft: number
  let posTop: number
  if (anchorRect) {
    posLeft = anchorRect.left + anchorRect.width / 2 - QUICK_OPEN_WIDTH / 2
    posTop = anchorRect.bottom + 6
  } else {
    const host = filePaneId
      ? document.querySelector(`[data-free-pane="${filePaneId}"]`)
      : null
    const hostRect = host?.getBoundingClientRect()
    const centerX = hostRect ? hostRect.left + hostRect.width / 2 : window.innerWidth / 2
    posLeft = centerX - QUICK_OPEN_WIDTH / 2
    posTop = (hostRect ? hostRect.top : 0) + 46
  }
  posLeft = Math.max(8, Math.min(posLeft, window.innerWidth - QUICK_OPEN_WIDTH - 8))

  return (
    createPortal(
      <div
        ref={panelRef}
        role="dialog"
        aria-label="快速打开文件"
        style={{ left: posLeft, top: posTop, width: QUICK_OPEN_WIDTH }}
        className="fixed z-modal flex flex-col overflow-hidden liquid-glass-modal rounded-2xl context-menu-animate"
      >
      <div className="p-2.5 border-b border-black/5 dark:border-white/10">
        <div className="h-9 px-3 rounded-lg border border-black/10 dark:border-white/10 bg-white/75 dark:bg-gray-900/70 flex items-center gap-2 focus-within:border-primary/50">
          <AppIcon name="search" size={16} className="text-text-secondary shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelectedIndex((i) => (filteredFiles.length ? (i + 1) % filteredFiles.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelectedIndex((i) =>
                  filteredFiles.length ? (i - 1 + filteredFiles.length) % filteredFiles.length : 0
                )
              } else if (e.key === 'Enter') {
                e.preventDefault()
                handleOpenSelected(filteredFiles[selectedIndex])
              }
            }}
            placeholder="输入文件名或路径以打开..."
            className="w-full bg-transparent text-body text-text-primary placeholder:text-text-secondary/60 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="w-5 h-5 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="清空搜索"
            >
              <AppIcon name="close" size={12} />
            </button>
          )}
        </div>
      </div>

      <div ref={listRef} className="max-h-[340px] overflow-y-auto p-1.5 space-y-0.5 select-none">
        {allFiles.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center text-center gap-3">
            <span className="text-label text-text-secondary">当前工作区暂无文档</span>
            <button
              type="button"
              onClick={() => {
                setQuickOpenOpen(false)
                void createUntitledNote()
              }}
              className="h-8 px-3 rounded-lg border border-black/10 dark:border-white/10 text-label text-text-primary hover:bg-black/5 dark:hover:bg-white/10 flex items-center gap-1.5 transition-colors"
            >
              <AppIcon name="note_add" size={14} />
              <span>新建笔记</span>
            </button>
          </div>
        ) : filteredFiles.length === 0 ? (
          <div className="py-8 text-center text-label text-text-secondary">未找到匹配文件</div>
        ) : (
          filteredFiles.map((file, idx) => {
            const active = idx === selectedIndex
            const isAlreadyOpen = openPathSet.has(file.path)
            return (
              <button
                key={file.path}
                type="button"
                data-quick-open-idx={idx}
                title={file.gitIgnored ? '已从 Git 忽略，不参与版本同步' : undefined}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => handleOpenSelected(file)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                  active
                    ? 'bg-primary-fill/10 text-primary'
                    : file.gitIgnored
                    ? 'text-text-secondary/80 hover:bg-black/5 dark:hover:bg-white/10'
                    : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
                }`}
              >
                <WorkbenchDocumentIcon
                  node={file}
                  size={15}
                  className={`w-[15px] h-[15px] ${!active && file.gitIgnored ? 'opacity-65' : ''}`}
                />
                <div className="flex-1 min-w-0">
                  <div className={`text-label truncate ${active ? 'font-medium' : ''}`}>{file.name}</div>
                  <div className="text-caption text-text-secondary truncate font-mono">
                    {getParentRelativeDir(file.path)}
                  </div>
                </div>
                {isAlreadyOpen && (
                  <span className="text-tiny px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-text-secondary shrink-0">
                    已打开
                  </span>
                )}
              </button>
            )
          })
        )}
      </div>

      <div className="px-3 py-1.5 border-t border-black/5 dark:border-white/10 flex items-center justify-between text-caption text-text-secondary select-none">
        <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
        <span>共 {allFiles.length} 项</span>
      </div>
      </div>,
      document.body
    )
  )
}
