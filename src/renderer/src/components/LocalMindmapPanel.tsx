import React, { createContext, useContext, useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react'
import { createPortal } from 'react-dom'
import { globalCSS } from 'markmap-view'
import CustomDropdown from './CustomDropdown'
import MindmapMarkdownEditor from './MindmapMarkdownEditor'
import { parseMarkdownToTree, treeToMarkdown, type MindNode } from '../utils/mindmapTree'
import { hasWholeNodeFormat } from '../utils/mindmapInlineFormat'
import { useMindmapCanvas } from '../hooks/useMindmapCanvas'
import { exportMindmapPng, exportMindmapSvg } from '../utils/mindmapExport'
import mindmapCSS from '../styles/localMindmap.css?inline'
import { redoShortcutLabel, undoShortcutLabel } from '../utils/shortcutLabels'
import { AppIcon } from './icons/AppIcon'
import type { ResolvedAppTheme } from '../../../shared/types/appAppearance'
import { useReaderCanvasScope, useReaderScopeAttributes } from './workbench/markdown/darkCanvasContext'

export const MindmapVisibilityContext = createContext<boolean>(true)

export interface LocalMindmapPanelRef {
  exportPng: () => void
  exportSvg: () => void
  getMarkdown: () => string
  commitMarkdown: (markdown: string, notify?: boolean) => void
  getTarget: () => { id: string; label: string }
  insertNode: (parentId: string, text: string) => boolean
}

const LocalMindmapPanel = forwardRef<LocalMindmapPanelRef, { theme: ResolvedAppTheme; initialMarkdown?: string; onChange?: (markdown: string) => void; onOpenMubu?: () => void; previewMarkdown?: string; changedLines?: number[]; onAskNode?: (path: string[]) => void; onViewSource?: (text: string) => void; isVisible?: boolean }>(function LocalMindmapPanel({ theme, initialMarkdown, onChange, onOpenMubu, previewMarkdown, changedLines, onAskNode, onViewSource, isVisible }, ref): JSX.Element {
  const contextVisible = useContext(MindmapVisibilityContext)
  const effectiveVisible = isVisible ?? contextVisible
  const readerScope = useReaderCanvasScope()
  const readerScopeAttributes = useReaderScopeAttributes()
  const [viewMode, setViewMode] = useState<'mindmap' | 'markdown'>('mindmap')

  // Markdown 与树
  const [markdown, setMarkdown] = useState<string>(() => initialMarkdown ?? '# 思维导图\n')

  const [tree, setTree] = useState<MindNode>(() => parseMarkdownToTree(markdown))
  const markdownRef = useRef(markdown)
  markdownRef.current = markdown
  const readOnly = previewMarkdown !== undefined
  const previewTree = useMemo(() => previewMarkdown !== undefined ? parseMarkdownToTree(previewMarkdown) : null, [previewMarkdown])
  const [nodeMenu, setNodeMenu] = useState<{ id: string; path: string[]; x: number; y: number } | null>(null)
  const openNodeMenu = useCallback((id: string, path: string[], x: number, y: number) => setNodeMenu({ id, path, x, y }), [])
  useEffect(() => {
    if (!nodeMenu) return
    const close = (): void => setNodeMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', close)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', close) }
  }, [nodeMenu])
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const persistMarkdown = useCallback((content: string) => {
    markdownRef.current = content
    if (onChangeRef.current) onChangeRef.current(content)

  }, [])
  // 画布编辑状态在撤销/重做时同步清除。
  const editingNodeIdRef = useRef<string | null>(null)

  // 历史栈 (Undo / Redo)
  const historyRef = useRef<string[]>([markdown])
  const historyIndexRef = useRef<number>(0)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  const updateHistoryState = useCallback(() => {
    setCanUndo(historyIndexRef.current > 0)
    setCanRedo(historyIndexRef.current < historyRef.current.length - 1)
  }, [])

  const prevInitialMarkdownRef = useRef(initialMarkdown)

  useEffect(() => {
    if (initialMarkdown !== undefined && initialMarkdown !== prevInitialMarkdownRef.current) {
      prevInitialMarkdownRef.current = initialMarkdown
      setMarkdown(initialMarkdown)
      const parsed = parseMarkdownToTree(initialMarkdown)
      setTree(parsed)
      historyRef.current = [initialMarkdown]
      historyIndexRef.current = 0
      updateHistoryState()
    }
  }, [initialMarkdown, updateHistoryState])

  // 提交树变动并保存
  const commitTreeChange = useCallback(
    (newTree: MindNode) => {
      const newMd = treeToMarkdown(newTree)
      prevInitialMarkdownRef.current = newMd
      setTree(newTree)
      setMarkdown(newMd)

      historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1)
      historyRef.current.push(newMd)
      historyIndexRef.current = historyRef.current.length - 1
      updateHistoryState()

      try {
        persistMarkdown(newMd)
      } catch (err) {
        console.warn('[LocalMindmap] 持久化失败:', err)
      }
    },
    [updateHistoryState, persistMarkdown]
  )

  // 撤回 / 重做
  const handleUndo = useCallback(() => {
    if (readOnly) return
    if (historyIndexRef.current <= 0) return
    historyIndexRef.current -= 1
    const prevMd = historyRef.current[historyIndexRef.current]
    const parsed = parseMarkdownToTree(prevMd)
    prevInitialMarkdownRef.current = prevMd
    setTree(parsed)
    setMarkdown(prevMd)
    editingNodeIdRef.current = null
    updateHistoryState()
    try {
      persistMarkdown(prevMd)
    } catch {
      // ignore
    }
  }, [updateHistoryState, persistMarkdown, readOnly])

  const handleRedo = useCallback(() => {
    if (readOnly) return
    if (historyIndexRef.current >= historyRef.current.length - 1) return
    historyIndexRef.current += 1
    const nextMd = historyRef.current[historyIndexRef.current]
    const parsed = parseMarkdownToTree(nextMd)
    prevInitialMarkdownRef.current = nextMd
    setTree(parsed)
    setMarkdown(nextMd)
    editingNodeIdRef.current = null
    updateHistoryState()
    try {
      persistMarkdown(nextMd)
    } catch {
      // ignore
    }
  }, [updateHistoryState, persistMarkdown, readOnly])

  // Toast 提示
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const toastTimerRef = useRef<NodeJS.Timeout | null>(null)
  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToastMessage(msg)
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null)
    }, 1800)
  }, [])

  const canvas = useMindmapCanvas({
    tree: previewTree || tree,
    active: viewMode === 'mindmap' && effectiveVisible,
    theme,
    editingNodeIdRef,
    onTreeChange: commitTreeChange,
    handleUndo,
    handleRedo,
    showToast,
    readOnly,
    changedLines,
    onNodeContextMenu: openNodeMenu,
    onNodeSelect: onViewSource
  })
  const { containerRef, svgRef, handleZoom, handleFit, handleExpandAll, handleFoldAll } = canvas
  const selectedContents = canvas.selectedNodeContents
  const boldCount = selectedContents.filter(content => hasWholeNodeFormat(content, 'bold')).length
  const highlightCount = selectedContents.filter(content => hasWholeNodeFormat(content, 'highlight')).length
  const allBold = selectedContents.length > 0 && boldCount === selectedContents.length
  const allHighlighted = selectedContents.length > 0 && highlightCount === selectedContents.length

  // Markdown 大纲编辑，同时同步导图与持久化。
  const handleMarkdownChange = useCallback(
    (newVal: string) => {
      if (readOnly) return
      setMarkdown(newVal)
      prevInitialMarkdownRef.current = newVal
      try {
        persistMarkdown(newVal)
      } catch {
        // ignore
      }
      const parsed = parseMarkdownToTree(newVal)
      setTree(parsed)
      historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1)
      historyRef.current.push(newVal)
      historyIndexRef.current = historyRef.current.length - 1
      updateHistoryState()
    },
    [updateHistoryState, persistMarkdown, readOnly]
  )

  const handleExportSvg = useCallback(() => {
    showToast(exportMindmapSvg(svgRef.current, tree.content))
  }, [svgRef, tree.content, showToast])

  const handleExportPng = useCallback(() => {
    void exportMindmapPng(svgRef.current, tree.content).then(showToast)
  }, [svgRef, tree.content, showToast])

  useImperativeHandle(ref, () => ({
    exportPng: handleExportPng,
    exportSvg: handleExportSvg,
    getMarkdown: () => { canvas.commitCurrentEditing(); return markdownRef.current },
    getTarget: canvas.getTarget,
    insertNode: canvas.insertNode,
    commitMarkdown: (value, notify = true) => {
      prevInitialMarkdownRef.current = value
      markdownRef.current = value
      setMarkdown(value); setTree(parseMarkdownToTree(value))
      historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1)
      historyRef.current.push(value); historyIndexRef.current++
      updateHistoryState()
      if (notify) persistMarkdown(value)
    }
  }), [handleExportPng, handleExportSvg, canvas, updateHistoryState, persistMarkdown])

  const viewSwitcher = (
    <div className={`flex shrink-0 items-center bg-sidebar/95 backdrop-blur border border-black/10 dark:border-white/10 reader-dark:border-white/10 p-0.5 rounded-lg shadow-sm ${viewMode === 'mindmap' ? 'absolute right-3 top-3 z-30' : ''}`}>
      <button
        type="button"
        onClick={() => setViewMode('mindmap')}
        className={`px-2.5 py-1 rounded-md text-sm font-medium flex items-center gap-1 transition-all ${
          viewMode === 'mindmap'
            ? 'bg-black/[0.06] dark:bg-white/[0.1] reader-dark:bg-white/[0.1] text-text-primary font-semibold shadow-2xs'
            : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        <AppIcon name="diagram_flow_horizontal" size={14} />
        <span>导图</span>
      </button>
      <button
        type="button"
        onClick={() => setViewMode('markdown')}
        className={`px-2.5 py-1 rounded-md text-sm font-medium flex items-center gap-1 transition-all ${
          viewMode === 'markdown'
            ? 'bg-black/[0.06] dark:bg-white/[0.1] reader-dark:bg-white/[0.1] text-text-primary font-semibold shadow-2xs'
            : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        <AppIcon name="article" size={14} />
        <span>大纲</span>
      </button>
    </div>
  )

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-mindmap-theme={theme}
      className={`h-full w-full flex flex-col relative overflow-hidden select-text outline-none ${readerScope ? 'reader-canvas-surface' : 'bg-white dark:bg-neutral-900'}`}
      onScroll={(e) => {
        e.currentTarget.scrollTop = 0
        e.currentTarget.scrollLeft = 0
      }}
    >
      {/* Markmap 基础样式与幕布风格黑白灰折线高质感样式 */}
      <style>{globalCSS}</style>
      <style>{mindmapCSS}</style>
      {nodeMenu && createPortal(<div key={`${nodeMenu.x}-${nodeMenu.y}`} {...readerScopeAttributes} role="menu" className={`fixed z-[110] min-w-48 p-1 liquid-glass-menu rounded-xl text-sm text-text-primary context-menu-animate ${window.innerHeight - 185 < nodeMenu.y - 8 ? 'context-menu-animate-up' : ''}`} style={{ left: Math.max(8, Math.min(nodeMenu.x, window.innerWidth - 240)), top: Math.max(8, Math.min(nodeMenu.y, window.innerHeight - 185)) }} onPointerDown={event => event.stopPropagation()}>
        <button role="menuitem" className="w-full px-3 py-2 text-left rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] disabled:opacity-40" disabled={!onAskNode} title={!onAskNode ? '请先打开来源主会话' : undefined} onClick={() => { onAskNode?.(nodeMenu.path); setNodeMenu(null) }}>在主会话中追问</button>
        <div className="border-t border-black/5 dark:border-white/10 reader-dark:border-white/10 my-1" />
        <button role="menuitem" disabled={readOnly} className="w-full px-3 py-2 text-left rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] disabled:opacity-40" onClick={() => { canvas.addChild(nodeMenu.id); setNodeMenu(null) }}>添加子节点</button>
        <button role="menuitem" disabled={readOnly} className="w-full px-3 py-2 text-left rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] disabled:opacity-40" onClick={() => { canvas.editNode(nodeMenu.id); setNodeMenu(null) }}>编辑节点</button>
        <button role="menuitem" disabled={readOnly || nodeMenu.id === (previewTree || tree).id} className="w-full px-3 py-2 text-left rounded-lg text-red-500 hover:bg-red-500/10 disabled:opacity-40" onClick={() => { canvas.deleteSelection(); setNodeMenu(null) }}>删除节点</button>
      </div>, document.body)}

      {/* 浮动 Toast 提示 */}
      {toastMessage && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-lg bg-gray-900/85 text-white text-xs shadow-lg backdrop-blur-sm pointer-events-none transition-all">
          {toastMessage}
        </div>
      )}

      {viewMode === 'mindmap' && viewSwitcher}

      {/* ── 视图 A：思维导图交互画布 ── */}
      <div
        className="flex-1 w-full h-full relative overflow-hidden"
        style={{ display: viewMode === 'mindmap' ? 'block' : 'none' }}
        onScroll={(e) => {
          e.currentTarget.scrollTop = 0
          e.currentTarget.scrollLeft = 0
        }}
      >
        <svg
          ref={svgRef}
          data-mindmap-theme={theme}
          className="markmap block w-full h-full"
        />

        {!readOnly && selectedContents.length > 0 && (
          <div role="toolbar" aria-label="节点文字格式" className="absolute bottom-3 left-1/2 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1 rounded-xl border border-black/10 bg-sidebar p-1 shadow-xl select-none dark:border-white/10 dark:bg-neutral-900 reader-dark:border-white/10 reader-dark:bg-neutral-900">
            {selectedContents.length > 1 && <span className="px-2 text-xs text-text-secondary whitespace-nowrap">已选 {selectedContents.length} 个</span>}
            <button
              type="button"
              aria-label={allBold ? '取消所选节点加粗' : '加粗所选节点'}
              aria-pressed={boldCount > 0 && !allBold ? 'mixed' : allBold}
              title={allBold ? '取消所选节点加粗' : '加粗所选节点（**文字**）'}
              onClick={() => canvas.toggleNodeFormat('bold')}
              className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45 ${allBold ? 'bg-black/[0.08] text-text-primary dark:bg-white dark:text-neutral-950 reader-dark:bg-white reader-dark:text-neutral-950' : boldCount > 0 ? 'bg-black/[0.06] text-text-primary ring-1 ring-inset ring-black/10 dark:bg-white/15 dark:text-white dark:ring-white/20 reader-dark:bg-white/15 reader-dark:text-white reader-dark:ring-white/20' : 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:text-neutral-300 dark:hover:bg-white/10 dark:hover:text-white reader-dark:text-neutral-300 reader-dark:hover:bg-white/10 reader-dark:hover:text-white'}`}
            >
              <AppIcon name="format_bold" size={18} className="leading-none" aria-hidden="true" />
              加粗
            </button>
            <button
              type="button"
              aria-label={allHighlighted ? '取消所选节点高亮' : '高亮所选节点'}
              aria-pressed={highlightCount > 0 && !allHighlighted ? 'mixed' : allHighlighted}
              title={allHighlighted ? '取消所选节点高亮' : '高亮所选节点（==文字==）'}
              onClick={() => canvas.toggleNodeFormat('highlight')}
              className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45 ${allHighlighted ? 'bg-amber-300 text-amber-950' : highlightCount > 0 ? 'bg-black/[0.06] text-amber-700 ring-1 ring-inset ring-amber-500/30 dark:bg-white/15 dark:text-amber-200 dark:ring-amber-300/40 reader-dark:bg-white/15 reader-dark:text-amber-200 reader-dark:ring-amber-300/40' : 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:text-neutral-300 dark:hover:bg-white/10 dark:hover:text-white reader-dark:text-neutral-300 reader-dark:hover:bg-white/10 reader-dark:hover:text-white'}`}
            >
              <AppIcon name="ink_highlighter" size={18} className="leading-none" aria-hidden="true" />
              高亮
            </button>
          </div>
        )}

        {/* 左上角工具栏：撤回、重做、放大、缩小、适应、展开、收起、导出 */}
        <div className="absolute left-3 top-3 z-20 flex items-center gap-1 p-1 bg-sidebar/90 backdrop-blur border border-black/10 dark:border-white/10 reader-dark:border-white/10 rounded-lg shadow-sm">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo || readOnly}
            className={`w-7 h-7 flex items-center justify-center rounded transition-colors ${
              canUndo ? 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08]' : 'text-text-secondary/35 cursor-not-allowed'
            }`}
            title={`撤回 (${undoShortcutLabel()})`}
            aria-label="撤回"
          >
            <AppIcon name="undo" size={16} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo || readOnly}
            className={`w-7 h-7 flex items-center justify-center rounded transition-colors ${
              canRedo ? 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08]' : 'text-text-secondary/35 cursor-not-allowed'
            }`}
            title={`重做 (${redoShortcutLabel()})`}
            aria-label="重做"
          >
            <AppIcon name="redo" size={16} />
          </button>

          <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 reader-dark:bg-white/10 mx-0.5" />

          <button
            type="button"
            onClick={() => {
              handleZoom(1.25)
            }}
            className="w-7 h-7 flex items-center justify-center rounded text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors"
            title="放大"
            aria-label="放大"
          >
            <AppIcon name="zoom_in" size={16} />
          </button>
          <button
            type="button"
            onClick={() => {
              handleZoom(0.8)
            }}
            className="w-7 h-7 flex items-center justify-center rounded text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors"
            title="缩小"
            aria-label="缩小"
          >
            <AppIcon name="zoom_out" size={16} />
          </button>
          <button
            type="button"
            onClick={() => {
              handleFit()
            }}
            className="w-7 h-7 flex items-center justify-center rounded text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors"
            title="适应视口居中"
            aria-label="适应视口居中"
          >
            <AppIcon name="center_focus_strong" size={16} />
          </button>

          <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 reader-dark:bg-white/10 mx-0.5" />

          <CustomDropdown value={null} onChange={() => {}} displayText="更多" direction="down" dropdownWidth="w-56 left-0 !z-50 !max-h-[70vh]" buttonClassName="h-7 px-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] flex items-center gap-1 text-xs transition-colors" renderContent={close => <div className="p-1 space-y-0.5">
            {onOpenMubu && (
              <button
                type="button"
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] transition-colors text-left group select-none"
                onClick={() => { close(); onOpenMubu() }}
              >
                <AppIcon name="open_in_new" size={17} className="text-text-secondary group-hover:text-text-primary shrink-0 transition-colors" />
                <span className="truncate flex-1">打开幕布</span>
              </button>
            )}
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] transition-colors text-left group select-none"
              onClick={() => { close(); handleExpandAll() }}
            >
              <AppIcon name="unfold_more" size={17} className="text-text-secondary group-hover:text-text-primary shrink-0 transition-colors" />
              <span className="truncate flex-1">展开全部</span>
            </button>
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] transition-colors text-left group select-none"
              onClick={() => { close(); handleFoldAll() }}
            >
              <AppIcon name="unfold_less" size={17} className="text-text-secondary group-hover:text-text-primary shrink-0 transition-colors" />
              <span className="truncate flex-1">收起子节点</span>
            </button>
            <div className="my-1 border-t border-black/5 dark:border-white/10 reader-dark:border-white/10" />
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] transition-colors text-left group select-none"
              onClick={() => { close(); handleExportPng() }}
            >
              <AppIcon name="image" size={17} className="text-text-secondary group-hover:text-text-primary shrink-0 transition-colors" />
              <span className="truncate flex-1">导出图片（PNG）</span>
            </button>
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] transition-colors text-left group select-none"
              onClick={() => { close(); handleExportSvg() }}
            >
              <AppIcon name="draw" size={17} className="text-text-secondary group-hover:text-text-primary shrink-0 transition-colors" />
              <span className="truncate flex-1">导出图片（SVG）</span>
            </button>
            <div className="my-1 border-t border-black/5 dark:border-white/10 reader-dark:border-white/10" />
            <div className="px-2.5 py-1.5 text-text-secondary/80 text-caption space-y-0.5 select-none bg-black/[0.03] dark:bg-white/[0.04] reader-dark:bg-white/[0.04] rounded-lg">
              <div className="font-medium text-text-secondary pb-0.5">快捷键指南</div>
              <p>左键空白处拖动框选</p>
              <p>Ctrl / Shift 点击多选</p>
              <p>右键拖动平移 · 滚轮缩放</p>
              <p>拖到节点中间成为子节点</p>
              <p>拖到节点上下沿调整顺序</p>
              <p>双击节点编辑 · Tab 添加子节点</p>
              <p>Delete 删除选中分支及子节点</p>
              <p>Esc 取消拖动或清空选择</p>
              <p>{`${undoShortcutLabel()} 撤销 · ${redoShortcutLabel()} 重做`}</p>
            </div>
          </div>} />
        </div>

      </div>

      {/* ── 视图 B：Markdown 大纲编辑 ── */}
      <div
        className="flex-1 w-full h-full flex flex-col overflow-hidden"
        style={{ display: viewMode === 'markdown' ? 'flex' : 'none' }}
      >
        <div className="flex-1 min-h-0 flex flex-col">
          <MindmapMarkdownEditor
            value={previewMarkdown ?? markdown}
            theme={theme}
            readOnly={readOnly}
            onChange={handleMarkdownChange}
            active={viewMode === 'markdown' && effectiveVisible}
            viewSwitcher={viewSwitcher}
            actions={<>
              {onOpenMubu && <CustomDropdown value={null} onChange={() => {}} displayText="更多" dropdownWidth="w-40 !left-auto right-0 !z-50" buttonClassName="h-7 px-2 rounded text-text-secondary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] flex items-center gap-1 text-sm" renderContent={close => <div className="p-1 text-sm">
                <button type="button" className="w-full text-left px-3 py-2 rounded hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08]" onClick={() => { close(); onOpenMubu() }}>打开幕布</button>
              </div>} />}
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(markdown)
                  showToast('已复制大纲')
                }}
                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] text-text-secondary hover:text-text-primary transition-colors"
                title="复制大纲"
                aria-label="复制大纲"
              >
                <AppIcon name="content_copy" size={16} />
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => {
                  if (window.confirm('确定清空内容吗？')) {
                    handleMarkdownChange('# 思维导图\n\n- ')
                    showToast('已清空')
                  }
                }}
                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] text-text-secondary hover:text-red-500 transition-colors"
                title="清空"
              >
                <AppIcon name="delete_sweep" size={16} />
              </button>
            </>}
          />
        </div>
      </div>
    </div>
  )
})

export default LocalMindmapPanel
