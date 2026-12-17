/**
 * fileEmbed 自定义块（`![[path]]` / `![[path#L10-L45]]` / `![[path|display]]`）的生产渲染。
 *
 * 架构与性能不变量：
 * - 单向只读预览：嵌入块不就地编辑外部文件，点击标题/跳转按钮在工作台打开原文件编辑；
 * - 视口惰性加载：通过 htmlPreviewScheduler 的 registerLazyViewportSlot 共享单次 rAF 批次，
 *   块未滚动到视口附近时不发起 workbenchReadFile IPC；
 * - 精准局部刷新：仅当解析出的目标文件节点 path / mtime / size 变化时防抖 300ms 重读，不牵连其余块；
 * - 外部 HTML 走 workbench-file:// 隔离沙盒（无 allow-same-origin），原生加载同目录相对静态资源。
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from 'react'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import type { WorkbenchFileInfo } from '../../../../../../shared/types/workbench'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { useSurfaceActive, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { AppIcon } from '../../../icons/AppIcon'
import { WorkbenchDocumentIcon } from '../../FileTypeIcon'
import {
  computeHtmlPreviewStageHeight,
  HTML_EMBED_DEFAULT_HEIGHT,
  HtmlPreview,
  HtmlPreviewLightbox,
  registerLazyViewportSlot,
  requestHtmlPreviewSchedule,
  unregisterLazyViewportSlot
} from '../../htmlPreview'
import { MermaidLightbox, MermaidPreview } from '../../mermaid'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'
import {
  clearBlockSelection,
  deleteSelectedBlockById,
  isBlockSelectedInEditor,
  isKeyboardEventOwnedByEditor,
  readSingleSelectedBlockId,
  selectSingleBlockById
} from '../core/blockSelection'
import { codeTokenClass, tokenizeCode } from '../plugins/codeHighlight'
import {
  classifyEmbeddedFile,
  extensionToPrismLanguage,
  FILE_EMBED_CODE_MAX_BYTES,
  FILE_EMBED_CODE_MAX_LINES,
  parseEmbedLineRange,
  resolveFileEmbedTarget,
  sliceCodeByLineRange,
  splitTokensIntoLines
} from './fileEmbedUtils'

export const fileEmbedConfig = {
  type: 'fileEmbed' as const,
  propSchema: {
    target: { default: '' },
    display: { default: undefined, type: 'string' as const },
    anchor: { default: undefined, type: 'string' as const }
  },
  content: 'none' as const
}

const CODE_FOLD_THRESHOLD_LINES = 25
const WRAP_PREF_KEY = 'mc-md-codeblock-wrap'

function readWrapPreference(): boolean {
  try {
    return localStorage.getItem(WRAP_PREF_KEY) !== 'nowrap'
  } catch {
    return true
  }
}

export function FileEmbedRender(
  props: ReactCustomBlockRenderProps<typeof fileEmbedConfig>
): JSX.Element {
  const target = props.block.props.target ?? ''
  const display = props.block.props.display
  const anchor = props.block.props.anchor

  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const surfaceActive = useSurfaceActive()
  const isDarkCanvas = useIsMarkdownDarkCanvas()
  const editable = props.editor.isEditable

  const resolution = useMemo(
    () => resolveFileEmbedTarget(target, activeFilePath, fileTree),
    [target, activeFilePath, fileTree]
  )
  const resolvedPath = resolution.path
  const resolvedNode = resolution.node
  const nodeMtime = resolvedNode?.mtime
  const nodeSize = resolvedNode?.size

  const embedKind = useMemo(
    () => classifyEmbeddedFile(resolvedPath ?? target.split('#')[0]),
    [resolvedPath, target]
  )
  const lineRange = useMemo(() => parseEmbedLineRange(anchor), [anchor])
  const prismLang = useMemo(
    () => extensionToPrismLanguage(resolvedPath ?? target.split('#')[0]),
    [resolvedPath, target]
  )

  const lazyId = useId()
  const lazySlotId = useMemo(() => `mc-embed-${props.block.id}-${lazyId}`, [props.block.id, lazyId])
  const rootRef = useRef<HTMLDivElement | null>(null)
  const surfaceActiveRef = useRef(surfaceActive)
  surfaceActiveRef.current = surfaceActive

  const [viewportActivated, setViewportActivated] = useState(false)
  const [fileData, setFileData] = useState<WorkbenchFileInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [manualReloadNonce, setManualReloadNonce] = useState(0)

  const [previewView, setPreviewView] = useState<'preview' | 'code'>('preview')
  const [htmlNaturalHeight, setHtmlNaturalHeight] = useState<number | null>(null)
  const [htmlCollapsed, setHtmlCollapsed] = useState(true)
  const [htmlLightboxOpen, setHtmlLightboxOpen] = useState(false)

  const [mermaidSvg, setMermaidSvg] = useState<string | null>(null)
  const [mermaidLightboxSvg, setMermaidLightboxSvg] = useState<string | null>(null)

  const [codeCollapsed, setCodeCollapsed] = useState(true)
  const [wrap, setWrap] = useState(readWrapPreference)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null)
  const loadedOnceRef = useRef(false)
  const prevTargetPathRef = useRef<string | null>(resolvedPath)

  const [selectionState, setSelectionState] = useState<{ inSelection: boolean; isSingle: boolean }>(() => ({
    inSelection: isBlockSelectedInEditor(props.editor, props.block.id),
    isSingle: readSingleSelectedBlockId(props.editor) === props.block.id
  }))

  useEffect(() => {
    if (prevTargetPathRef.current !== resolvedPath) {
      prevTargetPathRef.current = resolvedPath
      loadedOnceRef.current = false
      setFileData(null)
      setReadError(null)
      setHtmlNaturalHeight(null)
      setMermaidSvg(null)
    }
  }, [resolvedPath])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  // 惰性视口激活：滚动进入视口 ±0.5 屏之前不发起 IPC 读盘
  useEffect(() => {
    if (!resolvedPath || viewportActivated) return
    registerLazyViewportSlot(lazySlotId, {
      getContainerEl: () => rootRef.current,
      isSurfaceActive: () => surfaceActiveRef.current,
      onVisible: () => setViewportActivated(true)
    })
    return () => {
      unregisterLazyViewportSlot(lazySlotId)
    }
  }, [lazySlotId, resolvedPath, viewportActivated])

  useEffect(() => {
    if (surfaceActive && resolvedPath && !viewportActivated) {
      requestHtmlPreviewSchedule()
    }
  }, [surfaceActive, resolvedPath, viewportActivated])

  // 按需读盘 + 仅针对目标文件 mtime/size 变更的 300ms 防抖刷新
  useEffect(() => {
    if (!viewportActivated || !workspacePath || !resolvedPath) return
    if (embedKind === 'other') return

    let cancelled = false
    const delay = loadedOnceRef.current ? 300 : 0
    if (!loadedOnceRef.current) {
      setLoading(true)
    }

    const timer = setTimeout(() => {
      void window.api.workbench
        .readFile(workspacePath, resolvedPath)
        .then((res) => {
          if (cancelled) return
          loadedOnceRef.current = true
          setLoading(false)
          if (res.success && res.data) {
            setFileData(res.data)
            setReadError(null)
          } else {
            setReadError(res.error || '读取文件失败')
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          loadedOnceRef.current = true
          setLoading(false)
          setReadError(err instanceof Error ? err.message : '读取文件失败')
        })
    }, delay)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [viewportActivated, workspacePath, resolvedPath, embedKind, nodeMtime, nodeSize, manualReloadNonce])

  // 块选中状态同步
  useEffect(() => {
    const syncSelection = (): void => {
      const inSelection = isBlockSelectedInEditor(props.editor, props.block.id)
      const isSingle = inSelection && readSingleSelectedBlockId(props.editor) === props.block.id
      setSelectionState((prev) =>
        prev.inSelection === inSelection && prev.isSingle === isSingle
          ? prev
          : { inSelection, isSingle }
      )
    }
    syncSelection()
    return props.editor.onSelectionChange(syncSelection)
  }, [props.editor, props.block.id])

  const openOriginalFile = useCallback(() => {
    if (!resolvedPath) return
    void wbStoreApi.getState().openFile(resolvedPath, { forcePermanent: true })
  }, [resolvedPath, wbStoreApi])

  const effectiveKind = useMemo(() => {
    if (fileData?.isBinary && embedKind !== 'image') {
      return 'other' as const
    }
    return embedKind
  }, [fileData?.isBinary, embedKind])

  const rawText = useMemo(() => {
    if (!fileData?.content) return ''
    if (fileData.content.length > FILE_EMBED_CODE_MAX_BYTES) {
      return fileData.content.slice(0, FILE_EMBED_CODE_MAX_BYTES)
    }
    return fileData.content
  }, [fileData?.content])

  const isSourceOversized = Boolean(
    fileData?.isOversized || (fileData?.content && fileData.content.length > FILE_EMBED_CODE_MAX_BYTES)
  )

  const slicedCode = useMemo(() => {
    if (!rawText) return null
    const range = effectiveKind === 'code' ? lineRange : null
    return sliceCodeByLineRange(rawText, range, FILE_EMBED_CODE_MAX_LINES)
  }, [rawText, effectiveKind, lineRange])

  const tokenLines = useMemo(() => {
    if (!slicedCode || !slicedCode.text || !prismLang) return null
    const tokens = tokenizeCode(slicedCode.text, prismLang)
    if (!tokens) return null
    return splitTokensIntoLines(tokens)
  }, [slicedCode, prismLang])

  const codeFoldable = (slicedCode?.lines.length ?? 0) > CODE_FOLD_THRESHOLD_LINES

  // 代码块内容长度变更时复位折叠态（仅在切片行数越过阈值且尚未手动展开时安全初始化）
  const initCodeFoldRef = useRef<string | null>(null)
  useEffect(() => {
    const sig = `${resolvedPath ?? ''}:${slicedCode?.lines.length ?? 0}`
    if (initCodeFoldRef.current !== sig && slicedCode) {
      initCodeFoldRef.current = sig
      setCodeCollapsed(slicedCode.lines.length > CODE_FOLD_THRESHOLD_LINES)
    }
  }, [resolvedPath, slicedCode])

  // 键盘快捷键（单选块时）
  useEffect(() => {
    if (!surfaceActive || !selectionState.isSingle || htmlLightboxOpen || mermaidLightboxSvg !== null) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.isComposing || event.key === 'Process') return
      if (!isKeyboardEventOwnedByEditor(props.editor, event, { excludeInteractiveChildren: true })) {
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (!editable) return
        event.preventDefault()
        event.stopImmediatePropagation()
        deleteSelectedBlockById(props.editor, props.block.id)
        return
      }
      if (event.code === 'Space') {
        if (effectiveKind === 'html' && previewView === 'preview' && fileData?.fileUrl) {
          event.preventDefault()
          event.stopImmediatePropagation()
          setHtmlLightboxOpen(true)
          return
        }
        if (effectiveKind === 'mermaid' && previewView === 'preview' && mermaidSvg) {
          event.preventDefault()
          event.stopImmediatePropagation()
          setMermaidLightboxSvg(mermaidSvg)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        clearBlockSelection(props.editor, props.block.id)
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [
    surfaceActive,
    selectionState.isSingle,
    htmlLightboxOpen,
    mermaidLightboxSvg,
    editable,
    effectiveKind,
    previewView,
    fileData?.fileUrl,
    mermaidSvg,
    props.editor,
    props.block.id
  ])

  const handleSelectMouseDown = (event: ReactMouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    const evtTarget = event.target instanceof Element ? event.target : null
    if (evtTarget?.closest('button, input, a')) return
    pointerDownPosRef.current = { x: event.clientX, y: event.clientY }
    if (!selectionState.inSelection) {
      event.preventDefault()
    }
  }

  const handleSelectBlock = (event: ReactMouseEvent<HTMLElement>): void => {
    const downPos = pointerDownPosRef.current
    pointerDownPosRef.current = null
    const evtTarget = event.target instanceof Element ? event.target : null
    if (evtTarget?.closest('button, input, a')) return
    if (downPos && Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y) > 6) {
      return
    }
    selectSingleBlockById(props.editor, props.block.id)
  }

  const handleCopy = useCallback(() => {
    const textToCopy = slicedCode?.text || rawText
    if (!textToCopy) return
    navigator.clipboard
      .writeText(textToCopy)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => undefined)
  }, [slicedCode?.text, rawText])

  const handleHtmlNaturalHeightChange = useCallback((height: number | null) => {
    setHtmlNaturalHeight(height)
  }, [])

  const handleShowCode = useCallback(() => {
    setPreviewView('code')
  }, [])

  const titleLabel =
    display?.trim() ||
    resolvedNode?.name ||
    target.split('#')[0].split('/').pop() ||
    target

  const selectedClass = selectionState.inSelection ? ' mc-codeblock-selected' : ''

  // 未找到目标文件：展示清晰缺失提示
  if (!resolvedPath || !resolvedNode) {
    return (
      <div
        ref={rootRef}
        className={`mc-fileembed mc-fileembed-missing${selectedClass}`}
        contentEditable={false}
        onMouseDown={handleSelectMouseDown}
        onClick={handleSelectBlock}
      >
        <div className="mc-fileembed-missing-body">
          <AppIcon name="warning" size={15} className="shrink-0 text-red-500 reader-dark:text-red-400" />
          <span className="truncate text-label">未找到引用文件：</span>
          <code className="font-mono text-caption truncate">{target}</code>
        </div>
      </div>
    )
  }

  // 非 HTML/代码/Mermaid/图片类文件（如 .md/.pdf/.zip/二进制）：展示紧凑文件跳转卡
  if (effectiveKind === 'other') {
    return (
      <div
        ref={rootRef}
        className={`mc-fileembed mc-fileembed-compact${selectedClass}`}
        contentEditable={false}
        onMouseDown={handleSelectMouseDown}
        onClick={handleSelectBlock}
      >
        <div className="mc-fileembed-compact-row">
          <WorkbenchDocumentIcon node={resolvedNode} size={16} className="w-4 h-4 shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-label font-medium text-text-primary truncate">{titleLabel}</div>
            <div className="text-caption text-text-secondary font-mono truncate">{resolvedPath}</div>
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={openOriginalFile}
            className="mc-fileembed-open-btn"
          >
            <span>打开文件</span>
            <AppIcon name="arrow_outward" size={14} />
          </button>
        </div>
      </div>
    )
  }

  const inHtmlPreview = effectiveKind === 'html' && previewView === 'preview'
  const inMermaidPreview = effectiveKind === 'mermaid' && previewView === 'preview'
  const inPreview = inHtmlPreview || inMermaidPreview
  const hasTabs = effectiveKind === 'html' || effectiveKind === 'mermaid'
  const htmlFoldable = computeHtmlPreviewStageHeight(
    htmlNaturalHeight,
    htmlCollapsed,
    HTML_EMBED_DEFAULT_HEIGHT
  ).foldable
  const activeFoldable =
    inHtmlPreview ? htmlFoldable : effectiveKind === 'code' || previewView === 'code' ? codeFoldable : false
  const activeCollapsed =
    inHtmlPreview
      ? htmlFoldable && htmlCollapsed
      : effectiveKind === 'code' || previewView === 'code'
        ? codeFoldable && codeCollapsed
        : false

  const lineBadgeText =
    effectiveKind === 'code' && lineRange
      ? lineRange.startLine === lineRange.endLine
        ? `L${lineRange.startLine}`
        : `L${lineRange.startLine}-${lineRange.endLine}`
      : null

  const embedVersion = `${nodeMtime ?? ''}-${nodeSize ?? ''}-${manualReloadNonce}`

  return (
    <div
      ref={rootRef}
      className={`mc-fileembed mc-codeblock${
        inHtmlPreview ? ' mc-codeblock-html-preview' : ''
      }${inMermaidPreview ? ' mc-codeblock-mermaid-preview' : ''}${selectedClass}`}
      contentEditable={false}
      data-block-selected={selectionState.inSelection ? 'true' : undefined}
    >
      <div
        className="mc-codeblock-header mc-fileembed-header"
        onMouseDown={handleSelectMouseDown}
        onClick={handleSelectBlock}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={openOriginalFile}
          title={`打开原文件：${resolvedPath}`}
          className="mc-fileembed-title-btn"
        >
          <WorkbenchDocumentIcon node={resolvedNode} size={14} className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate font-medium">{titleLabel}</span>
        </button>

        {lineBadgeText && <span className="mc-fileembed-badge">{lineBadgeText}</span>}

        <span className="mc-codeblock-header-spacer" />

        {hasTabs && (
          <div
            role="tablist"
            aria-label={effectiveKind === 'html' ? 'HTML 文件视图切换' : 'Mermaid 文件视图切换'}
            className="mc-codeblock-mermaid-tabs"
          >
            {(['preview', 'code'] as const).map((mode) => {
              const label = mode === 'preview' ? '预览' : '源码'
              const active = previewView === mode
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPreviewView(mode)}
                  className={`mc-codeblock-mermaid-tab${active ? ' mc-codeblock-mermaid-tab-active' : ''}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        )}

        {!inPreview && effectiveKind !== 'image' && slicedCode && (
          <button
            type="button"
            className={`mc-codeblock-wrap${wrap ? ' mc-codeblock-wrap-active' : ''}`}
            title={wrap ? '自动换行（点击切换为不换行）' : '不换行（点击切换为自动换行）'}
            aria-pressed={wrap}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setWrap((prev) => !prev)}
          >
            {wrap ? '自动换行' : '不换行'}
          </button>
        )}

        {activeFoldable && (
          <button
            type="button"
            className={`mc-codeblock-fold${activeCollapsed ? ' mc-codeblock-fold-collapsed' : ''}`}
            title={activeCollapsed ? '展开' : '折叠'}
            aria-label={activeCollapsed ? '展开内容' : '折叠内容'}
            aria-expanded={!activeCollapsed}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (inHtmlPreview) {
                setHtmlCollapsed((prev) => !prev)
              } else {
                setCodeCollapsed((prev) => !prev)
              }
            }}
          >
            <AppIcon name="arrow_drop_down" size={16} />
          </button>
        )}

        {inHtmlPreview && (
          <button
            type="button"
            className="mc-codeblock-refresh"
            title="重新加载预览"
            aria-label="重新加载 HTML 文件预览"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setManualReloadNonce((n) => n + 1)}
          >
            <AppIcon name="refresh" size={14} />
          </button>
        )}

        {((inHtmlPreview && fileData?.fileUrl) || (inMermaidPreview && mermaidSvg)) && (
          <button
            type="button"
            className="mc-codeblock-zoom"
            title="放大查看"
            aria-label="全屏查看"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (inHtmlPreview) {
                setHtmlLightboxOpen(true)
              } else if (inMermaidPreview && mermaidSvg) {
                setMermaidLightboxSvg(mermaidSvg)
              }
            }}
          >
            <AppIcon name="center_focus_strong" size={14} />
          </button>
        )}

        {(rawText || slicedCode?.text) && (
          <button
            type="button"
            className="mc-codeblock-copy"
            title="复制代码"
            aria-label="复制代码"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleCopy}
          >
            <AppIcon name={copied ? 'check' : 'content_copy'} size={14} />
          </button>
        )}

        <button
          type="button"
          className="mc-codeblock-copy"
          title="在工作台打开原文件"
          aria-label="在工作台打开原文件"
          onMouseDown={(e) => e.preventDefault()}
          onClick={openOriginalFile}
        >
          <AppIcon name="arrow_outward" size={14} />
        </button>
      </div>

      {/* 内容舞台 */}
      {!viewportActivated || (loading && !fileData) ? (
        <div className="mc-fileembed-loading">
          <AppIcon name="progress_activity" size={14} className="animate-spin shrink-0 opacity-70" />
          <span>{viewportActivated ? '正在加载文件预览...' : '进入视口后自动加载...'}</span>
        </div>
      ) : readError ? (
        <div className="p-3">
          <div className="rounded-lg border border-red-200/80 bg-red-50/70 px-3 py-2 text-caption text-red-700 reader-dark:border-red-500/25 reader-dark:bg-red-950/30 reader-dark:text-red-300 flex items-center justify-between gap-2">
            <span>无法读取文件：{readError}</span>
            <button
              type="button"
              onClick={() => setManualReloadNonce((n) => n + 1)}
              className="underline underline-offset-2 shrink-0"
            >
              重试
            </button>
          </div>
        </div>
      ) : effectiveKind === 'image' && fileData?.fileUrl ? (
        <div className="p-3 flex justify-center bg-transparent">
          <img
            src={fileData.fileUrl}
            alt={titleLabel}
            className="max-w-full max-h-[540px] rounded-md object-contain"
            draggable={false}
          />
        </div>
      ) : inHtmlPreview && fileData?.fileUrl ? (
        <div className="mc-html-stage">
          <HtmlPreview
            blockId={`embed-${props.block.id}`}
            fileUrl={fileData.fileUrl}
            fileSizeBytes={fileData.size}
            version={embedVersion}
            theme={isDarkCanvas ? 'dark' : 'light'}
            surfaceActive={surfaceActive}
            collapsed={htmlFoldable && htmlCollapsed}
            reloadNonce={manualReloadNonce}
            initialHeight={htmlNaturalHeight}
            onNaturalHeightChange={handleHtmlNaturalHeightChange}
            onShowCode={fileData.content ? handleShowCode : undefined}
            onOpenFile={openOriginalFile}
          />
        </div>
      ) : inMermaidPreview && rawText ? (
        <div className="mc-mermaid-stage">
          <MermaidPreview
            code={rawText}
            theme={isDarkCanvas ? 'dark' : 'light'}
            onSvgChange={setMermaidSvg}
            onOpenLightbox={setMermaidLightboxSvg}
            onShowCode={handleShowCode}
          />
        </div>
      ) : fileData?.isOversized && !rawText ? (
        <div className="p-3 flex items-center justify-between gap-2 text-caption text-text-secondary">
          <span>文件体积较大，已跳过源码内嵌预览</span>
          <button
            type="button"
            onClick={openOriginalFile}
            className="text-primary hover:underline underline-offset-2 shrink-0"
          >
            打开原文件
          </button>
        </div>
      ) : slicedCode ? (
        <>
          <div
            className={`mc-fileembed-code-scroll${activeCollapsed ? ' mc-fileembed-code-collapsed' : ''}${
              wrap ? '' : ' mc-fileembed-code-nowrap'
            }`}
          >
            <div className="mc-fileembed-code-grid" role="region" aria-label={`${titleLabel} 代码预览`}>
              {slicedCode.lines.map((lineText, idx) => {
                const lineTokens = tokenLines?.[idx]
                return (
                  <div key={idx} className="mc-fileembed-code-row">
                    <span className="mc-fileembed-code-ln" aria-hidden="true">
                      {slicedCode.startLineNumber + idx}
                    </span>
                    <span className="mc-fileembed-code-text">
                      {lineTokens && lineTokens.length > 0
                        ? lineTokens.map((tok, tokIdx) => {
                            const cls = codeTokenClass(tok.type)
                            return cls ? (
                              <span key={tokIdx} className={cls}>
                                {tok.text}
                              </span>
                            ) : (
                              tok.text
                            )
                          })
                        : lineText || '\u200b'}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
          {(slicedCode.truncated || isSourceOversized) && (
            <div className="mc-fileembed-truncated-bar">
              <span>
                已展示 {slicedCode.lines.length} 行（共 {slicedCode.totalLines} 行）
              </span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={openOriginalFile}
                className="text-primary hover:underline underline-offset-2"
              >
                打开原文件查看完整内容
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="mc-fileembed-loading">
          <span>文件内容为空</span>
        </div>
      )}

      {effectiveKind === 'html' && (
        <HtmlPreviewLightbox
          open={htmlLightboxOpen}
          source={fileData?.content ?? ''}
          fileUrl={fileData?.fileUrl}
          title={titleLabel}
          version={embedVersion}
          theme={isDarkCanvas ? 'dark' : 'light'}
          onClose={() => setHtmlLightboxOpen(false)}
          onOpenFile={openOriginalFile}
        />
      )}

      {effectiveKind === 'mermaid' && (
        <MermaidLightbox
          open={mermaidLightboxSvg !== null}
          svg={mermaidLightboxSvg}
          source={rawText}
          theme={isDarkCanvas ? 'dark' : 'light'}
          onClose={() => setMermaidLightboxSvg(null)}
        />
      )}
    </div>
  )
}

export const fileEmbedBlockSpec = createReactBlockSpec(fileEmbedConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {},
  render: FileEmbedRender
})
