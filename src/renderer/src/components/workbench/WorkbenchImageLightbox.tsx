import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import { copyImageElementToClipboard } from '../CustomContextMenu'
import { PreviewFallbackState } from './WorkbenchPreviewChrome'
import { requestSendImageToAi } from './workbenchAiEvents'
import {
  IMAGE_SCALE_MAX,
  IMAGE_SCALE_MIN,
  resolveWorkbenchImageSource,
  useImageViewport,
  type ImageSourceKind
} from './workbenchImageUtils'

export interface LightboxImageItem {
  nodeKey: string
  src: string
  altText: string
  title?: string
  /** 为 true 时顶部标题胶囊不展示文件名（仅保留像素尺寸），适用于 base64 图片。 */
  hideTitle?: boolean
}

interface WorkbenchImageLightboxProps {
  open: boolean
  items: LightboxImageItem[]
  activeIndex: number
  onSelectIndex: (index: number) => void
  onClose: () => void
  /** 隐藏「发送到 AI 侧边栏」（如已在侧边栏输入框里预览时避免重复投递）。 */
  hideSendToAi?: boolean
  /** 将当前查看的图片重新添加到 Agent 输入框（适用于对话历史中的图片）。 */
  onAttachToComposer?: (item: LightboxImageItem) => void
  /** 移除当前查看的图片（适用于输入框缩略图预览）。 */
  onRemoveAt?: (index: number, item: LightboxImageItem) => void
}

/**
 * Markdown 预览模式图片查看视窗（Lightbox）：
 * - 参照飞书文档风格：半透明暗色遮罩保留文档空间感 + 右上角关闭 + 底部居中悬浮胶囊工具栏
 * - 支持滚轮缩放、拖拽平移、双击切换 100%/200%、旋转、文档多图翻页与快捷键
 */
export default function WorkbenchImageLightbox({
  open,
  items,
  activeIndex,
  onSelectIndex,
  onClose,
  hideSendToAi = false,
  onAttachToComposer,
  onRemoveAt
}: WorkbenchImageLightboxProps): JSX.Element | null {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)

  const currentItem = items[activeIndex] ?? null

  const {
    scale,
    rotation,
    pan,
    isDragging,
    naturalDimensions,
    isLoaded,
    loadError,
    setLoadError,
    handleZoomIn,
    handleZoomOut,
    handleResetView,
    handleToggleZoom,
    handleRotate,
    resetAll,
    handleWheel,
    handlePointerDown,
    handlePointerMove,
    finishDrag,
    consumeSuppressedStageClick,
    handleImageLoad,
    handleImageError
  } = useImageViewport()

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null)
  const [sourceKind, setSourceKind] = useState<ImageSourceKind>('local')
  const [resolvedPath, setResolvedPath] = useState<string | null>(null)

  // 图片右键菜单：菜单尺寸由真实 DOM 测量后钳位进视口
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; flippedY?: boolean } | null>(null)
  const [copiedImage, setCopiedImage] = useState(false)
  const [attachedToComposer, setAttachedToComposer] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)

  const closeMenu = useCallback(() => {
    setMenu(null)
  }, [])

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    closeMenu()
    resetAll()
    setCopiedImage(false)
    setAttachedToComposer(false)
  }, [open, activeIndex, currentItem?.nodeKey, currentItem?.src, resetAll, closeMenu])

  useEffect(() => {
    if (!open || !currentItem) {
      setResolvedUrl(null)
      setLoadError(false)
      return
    }
    let cancelled = false
    setLoadError(false)
    setResolvedUrl(null)

    void resolveWorkbenchImageSource(workspacePath, activeFilePath, currentItem.src).then((res) => {
      if (cancelled) return
      setResolvedUrl(res.url)
      setSourceKind(res.kind)
      setResolvedPath(res.resolvedPath)
      setLoadError(res.error)
    })

    return () => {
      cancelled = true
    }
  }, [open, currentItem, workspacePath, activeFilePath, setLoadError])

  const hasMultiple = items.length > 1

  const handlePrev = useCallback(() => {
    if (items.length <= 1) return
    onSelectIndex((activeIndex - 1 + items.length) % items.length)
  }, [activeIndex, items.length, onSelectIndex])

  const handleNext = useCallback(() => {
    if (items.length <= 1) return
    onSelectIndex((activeIndex + 1) % items.length)
  }, [activeIndex, items.length, onSelectIndex])

  const handleOpenExternal = useCallback(() => {
    if (!currentItem) return
    if (sourceKind === 'remote') {
      try {
        const url = new URL(currentItem.src)
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          window.open(url.href, '_blank', 'noopener')
        }
      } catch {
        // ignore invalid url
      }
      return
    }
    if (sourceKind === 'local' && resolvedPath) {
      void openInSystem(resolvedPath)
    }
  }, [currentItem, openInSystem, resolvedPath, sourceKind])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        // 菜单打开时优先关闭菜单，不连带退出查看器
        if (menu) {
          closeMenu()
          return
        }
        onClose()
        return
      }
      if (event.key === 'ArrowLeft') {
        if (items.length > 1) {
          event.preventDefault()
          event.stopPropagation()
          handlePrev()
        }
        return
      }
      if (event.key === 'ArrowRight') {
        if (items.length > 1) {
          event.preventDefault()
          event.stopPropagation()
          handleNext()
        }
        return
      }
      if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target as HTMLElement | null
        if (!target || !target.closest('button, a, input, textarea, select')) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
        return
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        event.stopPropagation()
        handleZoomIn()
        return
      }
      if (event.key === '-') {
        event.preventDefault()
        event.stopPropagation()
        handleZoomOut()
        return
      }
      if (event.key === '0') {
        event.preventDefault()
        event.stopPropagation()
        handleResetView()
        return
      }
      if ((event.key === 'r' || event.key === 'R') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        handleRotate()
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    open,
    menu,
    closeMenu,
    items.length,
    onClose,
    handlePrev,
    handleNext,
    handleZoomIn,
    handleZoomOut,
    handleResetView,
    handleRotate
  ])

  const displayTitle = useMemo(() => {
    if (!currentItem || currentItem.hideTitle) return ''
    if (currentItem.altText.trim()) return currentItem.altText.trim()
    const raw = currentItem.src
    if (raw.startsWith('data:')) return '内嵌图片'
    const clean = raw.split(/[?#]/)[0]
    const name = clean.split('/').pop()
    return name || raw
  }, [currentItem])

  // 右键菜单：图片与暗色画布共用一份菜单，阻止冒泡以免叠加全局菜单
  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      if (!currentItem) return
      event.preventDefault()
      event.stopPropagation()
      setMenuPos(null)
      setMenu({ x: event.clientX, y: event.clientY })
    },
    [currentItem]
  )

  const handleCopySrc = useCallback(() => {
    closeMenu()
    if (currentItem) void navigator.clipboard.writeText(currentItem.src)
  }, [closeMenu, currentItem])

  const flashCopiedImage = useCallback(() => {
    setCopiedImage(true)
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = window.setTimeout(() => setCopiedImage(false), 1500)
  }, [])

  // 复制图片：优先主进程 copyImageAt 保留原图编码，失败退化渲染层转码
  const handleCopyImage = useCallback(() => {
    closeMenu()
    const img = imgRef.current
    if (!img) return
    void (async () => {
      try {
        if (img.src.startsWith('workbench-file://') && img.naturalWidth > 0) {
          const rect = img.getBoundingClientRect()
          const x = rect.left + rect.width / 2
          const y = rect.top + rect.height / 2
          const result = await window.api?.workbench?.copyHtmlImageAt?.(x, y)
          if (result?.success) {
            flashCopiedImage()
            return
          }
        }
        await copyImageElementToClipboard(img)
        flashCopiedImage()
      } catch (err) {
        console.error('[ImageLightbox] 复制图片失败:', err)
      }
    })()
  }, [closeMenu, flashCopiedImage])

  const handleSaveImage = useCallback(() => {
    const src = resolvedUrl
    closeMenu()
    if (src) void window.api?.saveImageFromURL?.(src, workspacePath || undefined)
  }, [closeMenu, resolvedUrl, workspacePath])

  const handleAttachToComposer = useCallback(() => {
    closeMenu()
    if (!onAttachToComposer || !currentItem) return
    onAttachToComposer(currentItem)
    setAttachedToComposer(true)
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = window.setTimeout(() => setAttachedToComposer(false), 1500)
  }, [closeMenu, currentItem, onAttachToComposer])

  const handleRemoveCurrent = useCallback(() => {
    closeMenu()
    if (!onRemoveAt || !currentItem) return
    onRemoveAt(activeIndex, currentItem)
  }, [activeIndex, closeMenu, currentItem, onRemoveAt])

  // 主菜单按真实尺寸贴合光标并钳位进视口，避免右下角溢出
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) {
      setMenuPos(null)
      return
    }
    const EDGE = 8
    const rect = menuRef.current.getBoundingClientRect()
    const left = Math.max(
      EDGE,
      Math.min(menu.x, Math.max(EDGE, window.innerWidth - rect.width - EDGE))
    )
    const top = Math.max(
      EDGE,
      Math.min(menu.y, Math.max(EDGE, window.innerHeight - rect.height - EDGE))
    )
    setMenuPos({ left, top, flippedY: top < menu.y - 8 })
  }, [menu])

  // 右键菜单：外部点击 / 失焦 / 缩放窗口关闭；Esc 由上方 capture 阶段快捷键统一处理
  useEffect(() => {
    if (!menu) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      closeMenu()
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('blur', closeMenu)
    window.addEventListener('resize', closeMenu)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('blur', closeMenu)
      window.removeEventListener('resize', closeMenu)
    }
  }, [menu, closeMenu])

  if (!open || !currentItem) return null

  const handleBackdropClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (consumeSuppressedStageClick()) return
    if (event.target === event.currentTarget) {
      onClose()
    }
  }

  const canOpenExternal = sourceKind === 'remote' || (sourceKind === 'local' && Boolean(resolvedPath))
  const canRevealLocal = sourceKind === 'local' && Boolean(resolvedPath)
  const isDefaultZoom = Math.abs(scale - 1) < 0.05
  const toolBtnClass =
    'flex h-7 w-7 items-center justify-center rounded-lg text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:opacity-35 disabled:hover:bg-transparent'

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle ? `图片查看器: ${displayTitle}` : '图片查看器'}
      data-reader-scope=""
      data-reader-theme="dark"
      data-reader-canvas="dark"
      onWheel={handleWheel}
      onClick={handleBackdropClick}
      onContextMenu={handleContextMenu}
    className="fixed inset-0 z-modal flex items-center justify-center bg-overlay-scrim px-16 pt-12 pb-24 select-none no-drag"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
        onContextMenu={(e) => e.stopPropagation()}
        className="absolute top-4 right-4 z-dropdown flex h-9 w-9 items-center justify-center rounded-full border border-overlay-border bg-overlay-control text-overlay-fg shadow-lg transition-colors hover:bg-overlay-control-hover hover:text-overlay-fg-strong"
        title="关闭 (Esc / 空格)"
        aria-label="关闭图片查看器"
      >
        <AppIcon name="close" size={19} />
      </button>

      {/* 中央图片主体：保留文档上下文，仅图片自身随缩放/旋转变换 */}
      {loadError ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="max-w-sm rounded-xl border border-border-subtle bg-surface-elevated p-6 shadow-2xl animate-[modal-zoom-in_0.18s_ease-out]"
        >
          <PreviewFallbackState
            icon={<AppIcon name="broken_image" size={24} className="mb-2 text-danger" />}
            title="无法加载该图片"
            description={currentItem.src}
            actionLabel={canOpenExternal ? '在外部程序中打开' : undefined}
            onAction={canOpenExternal ? handleOpenExternal : undefined}
          />
        </div>
      ) : resolvedUrl ? (
        <img
          ref={imgRef}
          src={resolvedUrl}
          alt={currentItem.altText}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation()
            handleToggleZoom()
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onLoad={handleImageLoad}
          onError={handleImageError}
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
            transition: isDragging ? 'none' : 'transform 0.14s ease-out'
          }}
          className={`max-h-full max-w-full rounded-sm object-contain shadow-2xl animate-[modal-zoom-in_0.18s_ease-out] ${
            isDragging ? 'cursor-grabbing' : scale > 1 ? 'cursor-grab' : 'cursor-default'
          } ${isLoaded ? 'opacity-100' : 'opacity-0'}`}
        />
      ) : (
        <div className="flex items-center gap-2 rounded-full bg-overlay-control px-4 py-2 text-body text-overlay-fg shadow-lg">
          <AppIcon name="progress_activity" size={16} className="animate-spin" />
          <span>正在加载图片…</span>
        </div>
      )}

      {hasMultiple && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              handlePrev()
            }}
            className="absolute left-5 top-1/2 z-dropdown flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-overlay-border bg-overlay-control text-overlay-fg shadow-lg transition-colors hover:bg-overlay-control-hover hover:text-overlay-fg-strong"
            title="上一张 (←)"
            aria-label="上一张图片"
          >
            <AppIcon name="chevron_left" size={20} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              handleNext()
            }}
            className="absolute right-5 top-1/2 z-dropdown flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-overlay-border bg-overlay-control text-overlay-fg shadow-lg transition-colors hover:bg-overlay-control-hover hover:text-overlay-fg-strong"
            title="下一张 (→)"
            aria-label="下一张图片"
          >
            <AppIcon name="chevron_right" size={20} />
          </button>
        </>
      )}

      <div className="pointer-events-none fixed bottom-4 left-1/2 z-dropdown flex max-w-[92vw] -translate-x-1/2 flex-col items-center gap-1.5">
        {!loadError && (displayTitle || naturalDimensions) && (
          <div className="flex max-w-md items-center gap-2 rounded-full bg-overlay-control px-3 py-0.5 text-caption text-overlay-fg">
            {displayTitle && (
              <span className="truncate" title={currentItem.src}>
                {displayTitle}
              </span>
            )}
            {naturalDimensions && (
              <span className="shrink-0 tabular-nums text-overlay-fg">
                {naturalDimensions.width} × {naturalDimensions.height}
              </span>
            )}
          </div>
        )}

        <div
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-overlay-border bg-overlay-control px-2 py-1.5 text-overlay-fg-strong shadow-2xl"
        >
          {hasMultiple && (
            <>
              <button
                type="button"
                onClick={handlePrev}
                className={toolBtnClass}
                title="上一张 (←)"
                aria-label="上一张"
              >
                <AppIcon name="chevron_left" size={16} />
              </button>
              <span className="px-1.5 text-label font-medium tabular-nums text-overlay-fg">
                {activeIndex + 1}/{items.length}
              </span>
              <button
                type="button"
                onClick={handleNext}
                className={toolBtnClass}
                title="下一张 (→)"
                aria-label="下一张"
              >
                <AppIcon name="chevron_right" size={16} />
              </button>
              <div className="mx-1 h-4 w-[1px] bg-surface-active" />
            </>
          )}

          <button
            type="button"
            onClick={handleZoomOut}
            disabled={scale <= IMAGE_SCALE_MIN}
            className={toolBtnClass}
            title="缩小 (-)"
            aria-label="缩小"
          >
            <AppIcon name="zoom_out" size={16} />
          </button>
          <button
            type="button"
            onClick={handleResetView}
            className="h-7 min-w-[46px] rounded-lg px-1.5 text-label font-medium tabular-nums text-overlay-fg transition-colors hover:bg-surface-hover hover:text-overlay-fg-strong"
            title="复位为适应视窗 (快捷键 0)"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={handleZoomIn}
            disabled={scale >= IMAGE_SCALE_MAX}
            className={toolBtnClass}
            title="放大 (+)"
            aria-label="放大"
          >
            <AppIcon name="zoom_in" size={16} />
          </button>
          <button
            type="button"
            onClick={handleToggleZoom}
            className={toolBtnClass}
            title={isDefaultZoom ? '放大至 200% (或双击图片)' : '适应视窗 (或双击图片)'}
            aria-label="切换缩放"
          >
            <AppIcon name={isDefaultZoom ? 'center_focus_strong' : 'compress'} size={16} />
          </button>

          <div className="mx-1 h-4 w-[1px] bg-surface-active" />

          <button
            type="button"
            onClick={handleRotate}
            className={toolBtnClass}
            title="顺时针旋转 90° (快捷键 R)"
            aria-label="顺时针旋转 90°"
          >
            <AppIcon name="rotate_right" size={16} />
          </button>

          {!loadError && Boolean(resolvedUrl) && (
            <>
              <div className="mx-1 h-4 w-[1px] bg-surface-active" />
              <button
                type="button"
                onClick={handleCopyImage}
                className={toolBtnClass}
                title={copiedImage ? '已复制图片' : '复制图片'}
                aria-label="复制图片"
              >
                <AppIcon
                  name={copiedImage ? 'check' : 'content_copy'}
                  size={16}
                  className={copiedImage ? 'text-success' : undefined}
                />
              </button>
              <button
                type="button"
                onClick={handleSaveImage}
                className={toolBtnClass}
                title="图片另存为..."
                aria-label="图片另存为"
              >
                <AppIcon name="download" size={16} />
              </button>
              {onAttachToComposer && (
                <button
                  type="button"
                  onClick={handleAttachToComposer}
                  className={toolBtnClass}
                  title={attachedToComposer ? '已添加到输入框' : '添加到当前输入框'}
                  aria-label="添加到当前输入框"
                >
                  <AppIcon
                    name={attachedToComposer ? 'check' : 'annotation'}
                    size={16}
                    className={attachedToComposer ? 'text-success' : undefined}
                  />
                </button>
              )}
              {onRemoveAt && (
                <button
                  type="button"
                  onClick={handleRemoveCurrent}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-fg-secondary transition-colors hover:bg-danger/20 hover:text-danger"
                  title="从输入框移除"
                  aria-label="从输入框移除"
                >
                  <AppIcon name="delete" size={16} />
                </button>
              )}
            </>
          )}

          {(canOpenExternal || canRevealLocal) && (
            <>
              <div className="mx-1 h-4 w-[1px] bg-surface-active" />
              {canOpenExternal && (
                <button
                  type="button"
                  onClick={handleOpenExternal}
                  className={toolBtnClass}
                  title={sourceKind === 'remote' ? '在浏览器中打开原图' : '在系统默认程序中打开'}
                  aria-label="在外部打开"
                >
                  <AppIcon name="open_in_new" size={16} />
                </button>
              )}
              {canRevealLocal && (
                <button
                  type="button"
                  onClick={() => {
                    if (resolvedPath) void revealFile(resolvedPath)
                  }}
                  className={toolBtnClass}
                  title="在系统资源管理器中定位"
                  aria-label="在资源管理器中定位"
                >
                  <AppIcon name="folder_open" size={16} />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* 图片右键菜单：按图片来源与上下文只展示实际可用的操作。
          按 DESIGN.md 特例，右键菜单需压在 z-modal(100) 的查看器之上，故用 z-[110] */}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            key={`${menu.x}-${menu.y}`}
            role="menu"
            data-reader-scope=""
            data-reader-theme="dark"
            data-reader-canvas="dark"
            className={`fixed z-[110] min-w-[176px] select-none liquid-glass-menu rounded-xl py-1.5 text-body ${
              menuPos
                ? menuPos.flippedY
                  ? 'context-menu-animate context-menu-animate-up'
                  : 'context-menu-animate'
                : ''
            }`}
            style={{
              left: menuPos?.left ?? menu.x,
              top: menuPos?.top ?? menu.y,
              visibility: menuPos ? 'visible' : 'hidden'
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {!loadError && Boolean(resolvedUrl) && (
              <>
                {onAttachToComposer ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleAttachToComposer}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
                  >
                    <AppIcon name="annotation" size={19} className="shrink-0 text-info" />
                    添加到当前输入框
                  </button>
                ) : !hideSendToAi ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const src = resolvedUrl
                      closeMenu()
                      if (src) requestSendImageToAi({ srcURL: src })
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
                  >
                    <AppIcon name="send" size={19} className="shrink-0 text-info" />
                    发送到 AI 侧边栏
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleCopyImage}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
                >
                  <AppIcon name="image" size={19} className="shrink-0 text-fg-muted" />
                  复制图片
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleSaveImage}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
                >
                  <AppIcon name="download" size={19} className="shrink-0 text-fg-muted" />
                  图片另存为...
                </button>
              </>
            )}
            {sourceKind !== 'data' && (
              <button
                type="button"
                role="menuitem"
                onClick={handleCopySrc}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
              >
                <AppIcon name="content_copy" size={19} className="shrink-0 text-fg-muted" />
                复制图片地址
              </button>
            )}
            {onRemoveAt && (
              <>
                <div className="my-1 border-t border-border-subtle" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleRemoveCurrent}
                  className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-danger transition-colors hover:bg-danger/10"
                >
                  <AppIcon name="delete" size={19} className="shrink-0" />
                  从输入框移除
                </button>
              </>
            )}
            {(canOpenExternal || canRevealLocal) && (
              <div className="my-1 border-t border-border-subtle" role="separator" />
            )}
            {canOpenExternal && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeMenu()
                  handleOpenExternal()
                }}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
              >
                <AppIcon name="open_in_new" size={19} className="shrink-0 text-fg-muted" />
                {sourceKind === 'remote' ? '在浏览器中打开' : '在系统程序中打开'}
              </button>
            )}
            {canRevealLocal && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const path = resolvedPath
                  closeMenu()
                  if (path) void revealFile(path)
                }}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-fg-primary transition-colors hover:bg-surface-hover"
              >
                <AppIcon name="folder_open" size={19} className="shrink-0 text-fg-muted" />
                在资源管理器中定位
              </button>
            )}
          </div>,
          document.body
        )}
    </div>,
    document.body
  )
}
