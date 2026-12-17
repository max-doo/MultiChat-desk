/**
 * 图片交互族 —— 灯箱 / 右键菜单 / 悬浮工具条。
 *
 * 实现要点：图片是 customImage 原子块（无块选中态）：
 * - 双击 / 悬停工具条按钮 / 右键菜单「查看大图」开灯箱（复用共享器件
 *   WorkbenchImageLightbox）；
 * - 空格键拦截：光标行首紧贴 customImage 块之后时按空格开灯箱并拦截——
 *   「选中按空格且防误删」语义在无块选中模型下落到光标邻接这一等价触发位；
 * - 右键菜单六项（查看大图/外部打开/在文件树中显示/资源管理器定位/复制地址/删除）；
 * - 悬停工具条第三枚按钮即「在文件树中显示」（仅本地图片可见）：经
 *   store.revealInFileTree 由本 pane 文件树消费（展开祖先、滚动并闪烁目标行），
 *   不再跳系统资源管理器。
 *
 * 落盘粘贴/拖拽接线在 pasteWiring.ts；本文件只做交互层。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import { AppIcon } from '../../../icons/AppIcon'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../../WorkbenchImageLightbox'
import { useReaderScopeAttributes } from '../darkCanvasContext'
import { classifyImageSource, resolveDocRelativePath, resolveWorkbenchImageSource } from '../../workbenchImageUtils'

interface ImageTarget {
  blockId: string
  src: string
  alt: string
  title?: string
}

interface ImageMenuState {
  x: number
  y: number
  target: ImageTarget
}

/** 向上找 customImage 块根：渲染根元素带 data-mc-image-src */
function closestImageRoot(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const el = target.closest('[data-mc-image-src]')
  if (!(el instanceof HTMLElement) || !root.contains(el)) return null
  return el
}

function blockIdOfImageElement(el: HTMLElement): string | null {
  const blockEl = el.closest('[data-id]')
  return blockEl?.getAttribute('data-id') ?? null
}

function readImageTarget(el: HTMLElement): ImageTarget | null {
  const src = el.getAttribute('data-mc-image-src')
  if (src === null) return null
  return {
    blockId: blockIdOfImageElement(el) ?? '',
    src,
    alt: el.getAttribute('data-mc-image-alt') ?? '',
    title: el.getAttribute('data-mc-image-title') ?? undefined
  }
}

export function MarkdownImageInteractions(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const surfaceActive = useSurfaceActive()
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const revealInFileTree = useWorkbenchStore((s) => s.revealInFileTree)
  const [items, setItems] = useState<LightboxImageItem[]>([])
  const [activeIndex, setActiveIndex] = useState(-1)
  const [menu, setMenu] = useState<ImageMenuState | null>(null)
  const [hover, setHover] = useState<{ target: ImageTarget; rect: DOMRect; canOpenExternal: boolean; canRevealInTree: boolean } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const hoverPillRef = useRef<HTMLDivElement | null>(null)
  const hoverRafRef = useRef(0)
  const open = activeIndex >= 0 && activeIndex < items.length
  const readerAttributes = useReaderScopeAttributes()

  const collectImages = useCallback((): LightboxImageItem[] => {
    const result: LightboxImageItem[] = []
    const walk = (blocks: readonly unknown[]): void => {
      for (const raw of blocks) {
        const block = raw as {
          id: string
          type: string
          props?: Record<string, unknown>
          children?: unknown[]
        }
        if (block.type === 'customImage') {
          result.push({
            nodeKey: block.id,
            src: String(block.props?.src ?? ''),
            altText: String(block.props?.alt ?? ''),
            title: typeof block.props?.title === 'string' ? block.props.title : undefined
          })
        }
        if (Array.isArray(block.children)) walk(block.children)
      }
    }
    walk(editor.document as unknown as readonly unknown[])
    return result
  }, [editor])

  const openLightbox = useCallback(
    (target: ImageTarget) => {
      const collected = collectImages()
      const payload: LightboxImageItem = {
        nodeKey: target.blockId || target.src,
        src: target.src,
        altText: target.alt,
        title: target.title
      }
      const nextItems = collected.length ? collected : [payload]
      let idx = nextItems.findIndex((item) => item.nodeKey === payload.nodeKey)
      if (idx < 0) {
        // 空格邻接触发拿不到 blockId 时按 src 匹配（同图重复时取第一张，可接受偏差）
        idx = nextItems.findIndex((item) => item.src === payload.src)
      }
      setItems(nextItems)
      setActiveIndex(idx >= 0 ? idx : 0)
    },
    [collectImages]
  )

  const closeLightbox = useCallback(() => {
    setActiveIndex(-1)
    setItems([])
  }, [])

  useEffect(() => {
    closeLightbox()
    setMenu(null)
    setHover(null)
  }, [activeFilePath, closeLightbox])

  // 保活视图失活后组件仍存活，portal 不受内容区隐藏影响；
  // 必须主动清空，否则旧文档的悬浮工具条会留在新文档上。
  useEffect(() => {
    if (surfaceActive) return
    if (hoverRafRef.current) {
      cancelAnimationFrame(hoverRafRef.current)
      hoverRafRef.current = 0
    }
    closeLightbox()
    setMenu(null)
    setHover(null)
  }, [surfaceActive, closeLightbox])

  const findImageBlock = useCallback(
    (blockId: string): unknown | null => {
      const findById = (blocks: readonly unknown[]): unknown | null => {
        for (const raw of blocks) {
          const block = raw as { id: string; children?: unknown[] }
          if (block.id === blockId) return block
          if (Array.isArray(block.children)) {
            const hit = findById(block.children)
            if (hit) return hit
          }
        }
        return null
      }
      return findById(editor.document as unknown as readonly unknown[])
    },
    [editor]
  )

  const removeImageBlock = useCallback(
    (target: ImageTarget) => {
      if (!target.blockId) return
      const block = findImageBlock(target.blockId)
      if (block) {
        editor.removeBlocks([block as never])
      }
    },
    [editor, findImageBlock]
  )

  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [saveErrorKey, setSaveErrorKey] = useState<string | null>(null)
  const saveErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const markSaveError = useCallback((key: string) => {
    if (saveErrorTimerRef.current) clearTimeout(saveErrorTimerRef.current)
    setSaveErrorKey(key)
    saveErrorTimerRef.current = setTimeout(() => {
      setSaveErrorKey(null)
      saveErrorTimerRef.current = null
    }, 2400)
  }, [])

  useEffect(() => {
    return () => {
      if (saveErrorTimerRef.current) clearTimeout(saveErrorTimerRef.current)
    }
  }, [])

  // 远程图片一键落盘：主进程拉取写入 文档同级/assets/<文档名>/，
  // 成功后把块引用改写为相对路径，文档随即可离线、随工作区迁移。
  const saveRemoteToAssets = useCallback(
    async (target: ImageTarget) => {
      const key = target.blockId || target.src
      if (!workspacePath || !activeFilePath) return
      if (classifyImageSource(target.src) !== 'remote') return
      setSavingKey(key)
      try {
        const res = await window.api.workbench.saveImage(workspacePath, activeFilePath, {
          sourceUrl: target.src,
          fileName: target.alt || undefined
        })
        if (!res.success || !res.data) {
          console.warn('[Image] 远程图片保存失败:', res.error)
          markSaveError(key)
          return
        }
        const block = target.blockId ? findImageBlock(target.blockId) : null
        if (block) {
          editor.updateBlock(block as never, { props: { src: res.data.relativePath } } as never)
        }
        void useWorkbenchStore.getState().loadFileTree()
      } catch (error) {
        console.warn('[Image] 远程图片保存失败:', error)
        markSaveError(key)
      } finally {
        setSavingKey((current) => (current === key ? null : current))
      }
    },
    [workspacePath, activeFilePath, editor, findImageBlock, markSaveError]
  )

  const openExternal = useCallback(
    (target: ImageTarget) => {
      if (classifyImageSource(target.src) === 'remote') {
        try {
          const url = new URL(target.src)
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            void window.api.openExternal(url.href).catch(() => {
              window.open(url.href, '_blank', 'noopener')
            })
          }
        } catch {
          // 无效地址不打开
        }
        return
      }
      const resolved = resolveDocRelativePath(activeFilePath, target.src)
      if (resolved) void openInSystem(resolved)
    },
    [activeFilePath, openInSystem]
  )

  // 空格键拦截：selection 塌陷且光标位于行首、紧邻的上一个节点是 customImage 块时，
  // 按空格开灯箱（「选中图片节点按空格预览 + 拦截防误删」的邻接等价物）。
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const cursorAdjacentImage = (): ImageTarget | null => {
      try {
        const tt = editor._tiptapEditor as unknown as {
          state: {
            selection: { empty: boolean; $from: { pos: number } }
            doc: {
              resolve: (pos: number) => {
                depth: number
                parentOffset: number
                index: (depth: number) => number
                node: (depth: number) => {
                  type: { name: string }
                  child: (index: number) => {
                    type: { name: string }
                    firstChild: { type: { name: string }; attrs: Record<string, unknown> } | null
                  } | null
                } | null
              }
            }
          }
        }
        const state = tt.state
        if (!state.selection.empty) return null
        const $pos = state.doc.resolve(state.selection.$from.pos)
        // 光标必须位于所在行内内容的最起点
        if ($pos.parentOffset !== 0) return null
        // customImage 是无内容原子块——光标永远落在其后继文本块的行首，
        // 沿深度向上找「首个存在前序兄弟」的层级：该兄弟若为 customImage 的
        // blockContainer 即紧邻（中间隔了任何块都不算紧邻）。
        let hit: { attrs: Record<string, unknown> } | null = null
        for (let depth = $pos.depth; depth >= 1; depth--) {
          const parent = $pos.node(depth)
          if (!parent) break
          const index = $pos.index(depth)
          if (index <= 0) continue
          const sibling = parent.child(index - 1)
          if (sibling?.type.name === 'blockContainer' && sibling.firstChild?.type.name === 'customImage') {
            hit = { attrs: sibling.firstChild.attrs }
          }
          break
        }
        if (!hit) return null
        return {
          blockId: '',
          src: String(hit.attrs.src ?? ''),
          alt: String(hit.attrs.alt ?? ''),
          title: typeof hit.attrs.title === 'string' ? hit.attrs.title : undefined
        }
      } catch {
        return null
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (open) return
      if (
        event.code !== 'Space' ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return
      }
      const target = cursorAdjacentImage()
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      openLightbox(target)
    }
    root.addEventListener('keydown', handleKeyDown, true)
    return () => root.removeEventListener('keydown', handleKeyDown, true)
  }, [editor, editorDom, open, openLightbox])

  // 双击 / 右键 / 悬停工具条的 DOM 委托
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const handleDoubleClick = (event: MouseEvent): void => {
      const el = closestImageRoot(event.target, root)
      if (!el) return
      const target = readImageTarget(el)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      openLightbox(target)
    }

    const handleContextMenu = (event: MouseEvent): void => {
      const el = closestImageRoot(event.target, root)
      if (!el) return
      const target = readImageTarget(el)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      const menuWidth = 192
      const menuHeight = 252
      setMenu({
        x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
        y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
        target
      })
    }

    const recomputeHover = (): void => {
      hoverRafRef.current = 0
      // 指针落在悬停工具条自身（portal）上时保持现状，避免来回闪烁
      if (hoverPillRef.current?.matches(':hover')) return
      const hovered = root.querySelector('[data-mc-image-src]:hover')
      if (hovered instanceof HTMLElement) {
        const target = readImageTarget(hovered)
        const img = hovered.querySelector('img')
        if (target && img) {
          const kind = classifyImageSource(target.src)
          const external = kind === 'remote' || (kind === 'local' && Boolean(resolveDocRelativePath(activeFilePath, target.src)))
          const revealInTree = kind === 'local' && Boolean(resolveDocRelativePath(activeFilePath, target.src))
          setHover({ target, rect: hovered.getBoundingClientRect(), canOpenExternal: external, canRevealInTree: revealInTree })
          return
        }
      }
      setHover(null)
    }

    const scheduleHover = (): void => {
      if (hoverRafRef.current) return
      hoverRafRef.current = requestAnimationFrame(recomputeHover)
    }

    const handlePointerMove = (): void => {
      scheduleHover()
    }

    root.addEventListener('dblclick', handleDoubleClick)
    root.addEventListener('contextmenu', handleContextMenu)
    root.addEventListener('pointermove', handlePointerMove)
    return () => {
      root.removeEventListener('dblclick', handleDoubleClick)
      root.removeEventListener('contextmenu', handleContextMenu)
      root.removeEventListener('pointermove', handlePointerMove)
      if (hoverRafRef.current) {
        cancelAnimationFrame(hoverRafRef.current)
        hoverRafRef.current = 0
      }
    }
  }, [editor, editorDom, openLightbox, activeFilePath])

  // 右键菜单关闭语义（点击外部 / Esc / blur / resize）
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      close()
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const menuTarget = menu?.target ?? null
  const menuSourceKind = menuTarget ? classifyImageSource(menuTarget.src) : 'local'
  const menuResolvedLocal =
    menuTarget && menuSourceKind === 'local' ? resolveDocRelativePath(activeFilePath, menuTarget.src) : null
  const canOpenExternal =
    Boolean(menuTarget) && (menuSourceKind === 'remote' || (menuSourceKind === 'local' && Boolean(menuResolvedLocal)))
  const [menuThumbState, setMenuThumbState] = useState<{ src: string; ok: boolean }>({ src: '', ok: false })
  useEffect(() => {
    let cancelled = false
    if (!menuTarget) return
    void resolveWorkbenchImageSource(workspacePath, activeFilePath, menuTarget.src).then((res) => {
      if (!cancelled) setMenuThumbState({ src: menuTarget.src, ok: !res.error && Boolean(res.url) })
    })
    return () => {
      cancelled = true
    }
  }, [menuTarget, workspacePath, activeFilePath])
  const canPreviewLightbox = Boolean(menuTarget) && menuThumbState.src === menuTarget?.src && menuThumbState.ok

  const hoverLabel = hover
    ? classifyImageSource(hover.target.src) === 'data'
      ? '内嵌图片'
      : hover.target.src
    : ''

  return (
    <>
      <WorkbenchImageLightbox
        open={surfaceActive && open}
        items={items}
        activeIndex={activeIndex}
        onSelectIndex={setActiveIndex}
        onClose={closeLightbox}
      />
      {surfaceActive && hover &&
        createPortal(
          // 悬停工具条（查看大图/外部打开/路径）：渲染层静态路径标签由 uxStyles 隐藏，
          // 避免同一位置两块胶囊重叠
          <div
            ref={hoverPillRef}
            {...readerAttributes}
            className="mc-image-hover-pill fixed z-popover flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-1 text-caption text-white backdrop-blur-sm reader-dark:bg-gray-900/80"
            style={{ left: hover.rect.right - 8, top: hover.rect.top + 8, transform: 'translateX(-100%)' }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                openLightbox(hover.target)
                setHover(null)
              }}
              className="w-6 h-6 flex items-center justify-center rounded hover:bg-white/20 transition-colors"
              title="查看大图 (双击或选中按空格)"
              aria-label="查看大图"
            >
              <AppIcon name="zoom_in" size={14} />
            </button>
            {hover.canOpenExternal && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  openExternal(hover.target)
                }}
                className="w-6 h-6 flex items-center justify-center rounded hover:bg-white/20 transition-colors"
                title={
                  classifyImageSource(hover.target.src) === 'remote' ? '在浏览器中打开原图' : '在系统默认程序中打开'
                }
                aria-label="在外部打开"
              >
                <AppIcon name="open_in_new" size={14} />
              </button>
            )}
            {classifyImageSource(hover.target.src) === 'remote' &&
              (() => {
                const key = hover.target.blockId || hover.target.src
                const saving = savingKey === key
                const errored = saveErrorKey === key
                return (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={(event) => {
                      event.stopPropagation()
                      void saveRemoteToAssets(hover.target)
                    }}
                    className={`w-6 h-6 flex items-center justify-center rounded transition-colors ${
                      errored ? 'text-red-300' : 'hover:bg-white/20'
                    } ${saving ? 'opacity-70 cursor-wait' : ''}`}
                    title={errored ? '保存失败，请稍后重试' : '保存到本地资产'}
                    aria-label="保存到本地资产"
                  >
                    <AppIcon name={saving ? 'progress_activity' : errored ? 'error' : 'download'} size={14} className={saving ? 'animate-spin' : ''} />
                  </button>
                )
              })()}
            {hover.canRevealInTree && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  const resolved = resolveDocRelativePath(activeFilePath, hover.target.src)
                  if (resolved) revealInFileTree(resolved)
                  setHover(null)
                }}
                className="w-6 h-6 flex items-center justify-center rounded hover:bg-white/20 transition-colors"
                title="在文件树中显示"
                aria-label="在文件树中显示"
              >
                <AppIcon name="account_tree" size={14} />
              </button>
            )}
            <span className="px-1 font-mono text-caption max-w-[200px] truncate" title={hover.target.src}>
              {hoverLabel}
            </span>
          </div>,
          document.body
        )}
      {surfaceActive && menu && menuTarget &&
        createPortal(
          <div
            ref={menuRef}
            key={`${menu.x}-${menu.y}`}
            role="menu"
            {...readerAttributes}
            className="md-solid-menu fixed z-popover min-w-[192px] select-none rounded-xl py-1.5 text-body context-menu-animate"
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(event) => event.preventDefault()}
          >
            {canPreviewLightbox && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                onClick={() => {
                  setMenu(null)
                  openLightbox(menuTarget)
                }}
              >
                <AppIcon name="zoom_in" size={16} className="shrink-0 text-primary" />
                查看大图
              </button>
            )}
            {canOpenExternal && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                onClick={() => {
                  const target = menuTarget
                  setMenu(null)
                  openExternal(target)
                }}
              >
                <AppIcon name="open_in_new" size={16} className="shrink-0 text-text-secondary" />
                {menuSourceKind === 'remote' ? '在浏览器中打开' : '在系统程序中打开'}
              </button>
            )}
            {menuSourceKind === 'remote' && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                onClick={() => {
                  const target = menuTarget
                  setMenu(null)
                  void saveRemoteToAssets(target)
                }}
              >
                <AppIcon name="download" size={16} className="shrink-0 text-text-secondary" />
                保存到本地资产
              </button>
            )}
            {menuSourceKind === 'local' && menuResolvedLocal && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                onClick={() => {
                  const resolved = menuResolvedLocal
                  setMenu(null)
                  if (resolved) revealInFileTree(resolved)
                }}
              >
                <AppIcon name="account_tree" size={16} className="shrink-0 text-text-secondary" />
                在文件树中显示
              </button>
            )}
            {menuSourceKind === 'local' && menuResolvedLocal && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
                onClick={() => {
                  const resolved = menuResolvedLocal
                  setMenu(null)
                  if (resolved) void revealFile(resolved)
                }}
              >
                <AppIcon name="folder_open" size={16} className="shrink-0 text-text-secondary" />
                在资源管理器中定位
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-text-primary transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5"
              onClick={() => {
                const src = menuTarget.src
                setMenu(null)
                void navigator.clipboard.writeText(src)
              }}
            >
              <AppIcon name="content_copy" size={16} className="shrink-0 text-text-secondary" />
              复制图片地址
            </button>
            <div className="my-1 border-t border-black/5 reader-dark:border-white/10" />
            <button
              type="button"
              role="menuitem"
              className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-red-500 transition-colors hover:bg-red-50 reader-dark:hover:bg-red-500/10"
              onClick={() => {
                const target = menuTarget
                setMenu(null)
                removeImageBlock(target)
              }}
            >
              <AppIcon name="delete" size={16} className="shrink-0" />
              删除图片
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
