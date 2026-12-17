// 顶部单胶囊（文档 2.1，严格对照原型）：
//   [布局缩略图（块拼合、无外框容器）｜布局名称+预设菜单｜+ 新增面板]
// - 缩略图直接由 computeLayoutRects 的矩形块拼合渲染，外层不套边框；
// - hover/点击缩略图弹出布局管理浮层；预设菜单行内重命名、删除、底栏开关、
//   保存更新/还原与四模板新建布局；+ 按钮追加全高列（上限 4 禁用）。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  computeLayoutRects,
  countPanes,
  FREE_MAX_PANES
} from '../../../../../shared/utils/freeLayout'
import type { FreeLayoutTemplate, FreePaneType } from '../../../../../shared/types/freeWorkbench'
import {
  computePresetDirty,
  selectOrderedPanes,
  useFreeWorkbenchStore
} from '../../../store/freeWorkbenchStore'
import { AppIcon } from '../../icons/AppIcon'
import { FREE_PANE_TYPE_META, FREE_THUMB_GAP } from '../freePaneConstants'
import FreeLayoutManagerPopover from '../runtime/FreeLayoutManagerPopover'

type PillPopover = 'manager' | 'presets' | 'add' | null

const ADD_PANE_TYPE_LABELS: Record<Exclude<FreePaneType, 'empty'>, string> = {
  ai: '网页 AI',
  agent: '本地 Agent',
  file: '文件面板',
  web: '浏览器面板',
  mindmap: '思维导图',
  terminal: '终端'
}

const LAYOUT_TEMPLATES: Array<{
  id: FreeLayoutTemplate
  label: string
  rects: Array<{ x: number; y: number; w: number; h: number }>
}> = [
  { id: 'single', label: '单窗', rects: [{ x: 0, y: 0, w: 100, h: 100 }] },
  {
    id: 'two_cols',
    label: '左右双栏',
    rects: [
      { x: 0, y: 0, w: 50, h: 100 },
      { x: 50, y: 0, w: 50, h: 100 }
    ]
  },
  {
    id: 'left_one_right_two',
    label: '左一右二',
    rects: [
      { x: 0, y: 0, w: 50, h: 100 },
      { x: 50, y: 0, w: 50, h: 50 },
      { x: 50, y: 50, w: 50, h: 50 }
    ]
  },
  {
    id: 'quad',
    label: '四宫格',
    rects: [
      { x: 0, y: 0, w: 50, h: 50 },
      { x: 50, y: 0, w: 50, h: 50 },
      { x: 0, y: 50, w: 50, h: 50 },
      { x: 50, y: 50, w: 50, h: 50 }
    ]
  }
]

function FreeTopPillInner(): JSX.Element | null {
  const init = useFreeWorkbenchStore((s) => s.init)
  const initialized = useFreeWorkbenchStore((s) => s.initialized)
  const layout = useFreeWorkbenchStore((s) => s.layout)
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const unifiedBarVisible = useFreeWorkbenchStore((s) => s.unifiedBarVisible)
  const presets = useFreeWorkbenchStore((s) => s.presets)
  const activePresetId = useFreeWorkbenchStore((s) => s.activePresetId)
  const maximizedPaneId = useFreeWorkbenchStore((s) => s.maximizedPaneId)

  const [popover, setPopover] = useState<PillPopover>(null)
  const [popoverPinned, setPopoverPinned] = useState(false)
  const [creatingLayout, setCreatingLayout] = useState(false)
  const [newLayoutName, setNewLayoutName] = useState('')
  const [newLayoutTemplate, setNewLayoutTemplate] = useState<FreeLayoutTemplate>('two_cols')
  const [renamingPresetId, setRenamingPresetId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const popoverRef = useRef<PillPopover>(null)
  const popoverPinnedRef = useRef(false)
  popoverRef.current = popover
  popoverPinnedRef.current = popoverPinned

  const thumbBtnRef = useRef<HTMLButtonElement | null>(null)
  const presetBtnRef = useRef<HTMLButtonElement | null>(null)
  const addBtnRef = useRef<HTMLButtonElement | null>(null)
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    void init()
  }, [init])

  const activePreset = useMemo(
    () => presets.find((p) => p.id === activePresetId) || null,
    [presets, activePresetId]
  )
  const isDirty = useMemo(
    () => computePresetDirty(activePreset, layout, panes, unifiedBarVisible),
    [activePreset, layout, panes, unifiedBarVisible]
  )
  const paneCount = countPanes(layout)
  // 统一发送栏的实际可用条件：布局内网页 AI 面板 ≥ 2（与 FreeUnifiedBar 显隐契约一致）；
  // 不满足时设置项整行隐藏，避免出现永远无法生效的配置。
  const aiPaneCount = useMemo(
    () => selectOrderedPanes({ layout, panes }).filter((p) => p.type === 'ai').length,
    [layout, panes]
  )

  const thumbRects = useMemo(
    () => (layout ? computeLayoutRects(layout, 100, 100, FREE_THUMB_GAP).panes : []),
    [layout]
  )

  const clearHoverTimer = useCallback((): void => {
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }, [])

  const closePopover = useCallback((): void => {
    setPopover(null)
    setPopoverPinned(false)
    setCreatingLayout(false)
    setRenamingPresetId(null)
  }, [])

  // 点击外部 / Escape / 宿主失焦关闭浮层；hover 唤出的管理浮层有独立 hover-intent 关闭逻辑。
  // webview 内容运行在独立进程，其内部点击不会派发宿主 pointerdown，只会让宿主窗口失焦，
  // 因此必须同时监听 blur，否则点击面板网页空白处无法收起菜单。
  useEffect(() => {
    if (!popover) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement
      if (target.closest('[data-free-popover]')) return
      if (target.closest('[data-free-pill]')) return
      closePopover()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closePopover()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', closePopover)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', closePopover)
    }
  }, [popover, closePopover])

  // 点击钉住的菜单打开期间，标题栏空白区必须临时退出原生拖动命中；
  // 否则 OS 按 HTCAPTION 吞掉点击，pointerdown 到不了渲染进程。
  // hover 唤出的浮层不加此类，避免鼠标掠过胶囊时短暂失去窗口拖动能力。
  useEffect(() => {
    if (!popover || (!popoverPinned && popover !== 'add')) return
    document.body.classList.add('free-pill-popover-open')
    return () => document.body.classList.remove('free-pill-popover-open')
  }, [popover, popoverPinned])

  const scheduleHoverClose = useCallback((): void => {
    clearHoverTimer()
    hoverCloseTimerRef.current = setTimeout(() => {
      hoverCloseTimerRef.current = null
      // 仅收回 hover 唤出且未钉住的布局/预设菜单；新增菜单始终由点击开关管理
      const current = popoverRef.current
      if ((current === 'manager' || current === 'presets') && !popoverPinnedRef.current) {
        setPopover(null)
        setCreatingLayout(false)
      }
    }, 180)
  }, [clearHoverTimer])

  const openManager = useCallback(
    (pinned: boolean): void => {
      clearHoverTimer()
      setPopoverPinned(pinned)
      setPopover('manager')
    },
    [clearHoverTimer]
  )

  const openPresets = useCallback(
    (pinned: boolean): void => {
      clearHoverTimer()
      setPopoverPinned(pinned)
      setPopover('presets')
    },
    [clearHoverTimer]
  )

  const handleThumbClick = useCallback((): void => {
    if (popover === 'manager') {
      if (popoverPinned) closePopover()
      else setPopoverPinned(true)
      return
    }
    openManager(true)
  }, [popover, popoverPinned, closePopover, openManager])

  const handlePresetClick = useCallback((): void => {
    if (popover === 'presets') {
      if (popoverPinned) closePopover()
      else setPopoverPinned(true)
      return
    }
    setCreatingLayout(false)
    openPresets(true)
  }, [popover, popoverPinned, closePopover, openPresets])

  const commitRename = useCallback((): void => {
    if (!renamingPresetId) return
    useFreeWorkbenchStore.getState().renamePreset(renamingPresetId, renameDraft)
    setRenamingPresetId(null)
  }, [renamingPresetId, renameDraft])

  if (!initialized) {
    return (
      <div className="flex items-center p-[2px] gap-0.5 glass-panel shadow-soft rounded-full no-drag">
        <div className="h-6 px-3 text-caption text-text-secondary flex items-center">布局</div>
      </div>
    )
  }

  const thumbRect = thumbBtnRef.current?.getBoundingClientRect() ?? null
  const presetRect = presetBtnRef.current?.getBoundingClientRect() ?? null
  const addRect = addBtnRef.current?.getBoundingClientRect() ?? null

  return (
    <div
      data-free-pill
      className="flex items-center p-[2px] gap-0.5 glass-panel shadow-soft rounded-full no-drag"
    >
      {/* 布局缩略图：块拼合、外层不套边框容器 */}
      <button
        ref={thumbBtnRef}
        type="button"
        title="布局管理"
        onMouseEnter={() => {
          if (popover === null) openManager(false)
          else if (popover === 'manager') clearHoverTimer()
        }}
        onMouseLeave={scheduleHoverClose}
        onClick={handleThumbClick}
        className={`h-6 px-2 rounded-full flex items-center justify-center transition-all duration-150 active:scale-95 ${
          popover === 'manager' ? 'bg-white/90 dark:bg-white/10' : 'hover:bg-white/80 dark:hover:bg-white/10'
        }`}
      >
        <div className="relative w-[26px] h-4">
          {thumbRects.map((rect) => (
            <div
              key={rect.paneId}
              style={{
                left: `${rect.x}%`,
                top: `${rect.y}%`,
                width: `${rect.w}%`,
                height: `${rect.h}%`
              }}
              className={`absolute rounded-[2px] border ${
                maximizedPaneId === rect.paneId
                  ? 'bg-primary-fill/75 border-primary'
                  : 'bg-white/95 border-slate-500/60 dark:bg-gray-600 dark:border-gray-400/70'
              }`}
            />
          ))}
        </div>
      </button>

      <div className="w-px h-3.5 bg-black/10 dark:bg-white/10 shrink-0" />

      {/* 布局名称 + 预设菜单（前无图标） */}
      <button
        ref={presetBtnRef}
        type="button"
        onMouseEnter={() => {
          if (popover === 'presets') {
            clearHoverTimer()
            return
          }
          setCreatingLayout(false)
          openPresets(false)
        }}
        onMouseLeave={scheduleHoverClose}
        onClick={handlePresetClick}
        className={`h-6 pl-2.5 pr-2 rounded-full flex items-center gap-1.5 text-label font-medium transition-all duration-150 active:scale-95 max-w-[160px] ${
          popover === 'presets' ? 'bg-white/90 text-gray-900 dark:bg-white/10 dark:text-gray-100' : 'text-gray-700 dark:text-gray-300 hover:bg-white/80 dark:hover:bg-white/10'
        }`}
      >
        <span className="truncate">{activePreset?.name || '未命名'}</span>
        {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-primary-fill shrink-0" />}
        <AppIcon
          name="expand_more"
          size={12}
          className={`shrink-0 transition-transform duration-200 ${
            popover === 'presets' ? 'rotate-180 text-gray-600 dark:text-gray-300' : 'text-gray-400 dark:text-gray-500'
          }`}
        />
      </button>

      <div className="w-px h-3.5 bg-black/10 dark:bg-white/10 shrink-0" />

      {/* 新增面板：根级右侧追加全高列，上限 4 禁用 */}
      <button
        ref={addBtnRef}
        type="button"
        disabled={paneCount >= FREE_MAX_PANES}
        title={paneCount >= FREE_MAX_PANES ? '最多 4 个窗口' : '新增面板'}
        onClick={() => setPopover(popover === 'add' ? null : 'add')}
        className={`w-6 h-6 rounded-full flex items-center justify-center transition-all duration-150 active:scale-90 disabled:text-gray-300 dark:disabled:text-gray-600 disabled:cursor-not-allowed ${
          popover === 'add' ? 'bg-white/90 dark:bg-white/10 text-primary' : 'text-gray-500 dark:text-gray-400 hover:text-primary hover:bg-white/80 dark:hover:bg-white/10'
        }`}
      >
        <AppIcon name="add" size={14} />
      </button>

      {popover === 'manager' &&
        thumbRect &&
        createPortal(
          <FreeLayoutManagerPopover
            anchorRect={thumbRect}
            onMouseEnter={clearHoverTimer}
            onMouseLeave={scheduleHoverClose}
            onPin={() => setPopoverPinned(true)}
          />,
          document.body
        )}

      {popover === 'presets' &&
        presetRect &&
        createPortal(
          <div
            data-free-popover="presets"
            onMouseEnter={clearHoverTimer}
            onMouseLeave={scheduleHoverClose}
            className="fixed w-[280px] rounded-2xl liquid-glass-menu p-2 z-popover context-menu-animate context-menu-origin-top-center text-label"
            style={{
              top: presetRect.bottom + 8,
              left: Math.min(window.innerWidth - 296, Math.max(12, presetRect.left - 40))
            }}
          >
            {creatingLayout ? (
              <div className="space-y-2.5 p-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-gray-800 dark:text-gray-100">新建布局</span>
                  <button
                    type="button"
                    onClick={() => setCreatingLayout(false)}
                    className="text-caption text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-100"
                  >
                    返回
                  </button>
                </div>
                <input
                  type="text"
                  value={newLayoutName}
                  autoFocus
                  onChange={(e) => setNewLayoutName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      useFreeWorkbenchStore
                        .getState()
                        .createPresetFromTemplate(newLayoutName, newLayoutTemplate, unifiedBarVisible)
                      setNewLayoutName('')
                      closePopover()
                    }
                  }}
                  placeholder="布局名称（如：代码审查）"
                  className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white/90 dark:border-white/10 dark:bg-gray-800/90 dark:text-gray-100 dark:placeholder:text-gray-500 text-label focus:outline-none focus:border-primary"
                />
                <div className="grid grid-cols-4 gap-1.5">
                  {LAYOUT_TEMPLATES.map((tpl) => {
                    const selected = newLayoutTemplate === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setNewLayoutTemplate(tpl.id)}
                        className={`p-1.5 rounded-xl border flex flex-col items-center gap-1.5 transition-all ${
                          selected
                            ? 'bg-blue-50/90 border-primary dark:bg-blue-400/15 dark:border-blue-400/40'
                            : 'bg-white/60 border-transparent hover:bg-white dark:bg-white/[0.04] dark:hover:bg-white/10'
                        }`}
                      >
                        <div className="relative w-[34px] h-[22px]">
                          {tpl.rects.map((r, idx) => (
                            <div
                              key={idx}
                              style={{
                                left: `calc(${r.x}% + 1px)`,
                                top: `calc(${r.y}% + 1px)`,
                                width: `calc(${r.w}% - 2px)`,
                                height: `calc(${r.h}% - 2px)`
                              }}
                              className={`absolute rounded-[2px] ${
                                selected
                                  ? 'bg-primary-fill/20 border border-primary'
                                  : 'bg-white border border-slate-400/70 dark:bg-gray-600 dark:border-gray-400/60'
                              }`}
                            />
                          ))}
                        </div>
                        <span
                          className={`text-caption ${
                            selected ? 'text-primary font-medium' : 'text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          {tpl.label}
                        </span>
                      </button>
                    )
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    useFreeWorkbenchStore
                      .getState()
                      .createPresetFromTemplate(newLayoutName, newLayoutTemplate, unifiedBarVisible)
                    setNewLayoutName('')
                    closePopover()
                  }}
                  className="w-full h-8 rounded-lg bg-primary-fill text-white font-medium text-label hover:opacity-90"
                >
                  创建并切换
                </button>
              </div>
            ) : (
              <>
                <div className="space-y-0.5 max-h-[210px] overflow-y-auto">
                  {presets.map((preset) => {
                    const isActive = preset.id === activePresetId
                    const isRenaming = renamingPresetId === preset.id
                    if (isRenaming) {
                      return (
                        <div
                          key={preset.id}
                          className="px-2 py-1.5 rounded-xl bg-blue-50/70 border border-blue-200/80 dark:bg-blue-400/10 dark:border-blue-400/25 flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            autoFocus
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                commitRename()
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                setRenamingPresetId(null)
                              }
                            }}
                            onBlur={commitRename}
                            className="flex-1 min-w-0 h-6 px-2 rounded-md border border-blue-300 bg-white text-label text-gray-800 dark:border-blue-400/40 dark:bg-gray-800 dark:text-gray-100 focus:outline-none"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={commitRename}
                            title="确认"
                            className="w-5 h-5 rounded flex items-center justify-center text-primary hover:bg-blue-100 dark:hover:bg-blue-400/15 shrink-0"
                          >
                            <AppIcon name="check" size={12} />
                          </button>
                        </div>
                      )
                    }
                    return (
                      <div
                        key={preset.id}
                        onClick={() => {
                          useFreeWorkbenchStore.getState().switchPreset(preset.id)
                          closePopover()
                        }}
                        className={`group px-2.5 py-2 rounded-xl cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                          isActive
                            ? 'bg-blue-50/90 text-primary dark:bg-blue-400/15 font-medium'
                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-gray-700 dark:text-gray-300'
                        }`}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span className="truncate text-label">{preset.name}</span>
                          <span className="text-caption text-gray-400 dark:text-gray-500 shrink-0">
                            {countPanes(preset.layout)} 窗
                          </span>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            title="重命名"
                            onClick={(e) => {
                              e.stopPropagation()
                              setRenamingPresetId(preset.id)
                              setRenameDraft(preset.name)
                            }}
                            className="w-5 h-5 rounded flex items-center justify-center text-gray-400 dark:text-gray-500 hover:bg-black/10 dark:hover:bg-white/10 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                          >
                            <AppIcon name="edit" size={12} />
                          </button>
                          {presets.length > 1 && (
                            <button
                              type="button"
                              title="删除"
                              onClick={(e) => {
                                e.stopPropagation()
                                useFreeWorkbenchStore
                                  .getState()
                                  .setConfirmRequest({ kind: 'deletePreset', id: preset.id })
                              }}
                              className="w-5 h-5 rounded flex items-center justify-center text-gray-400 dark:text-gray-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-300 transition-colors"
                            >
                              <AppIcon name="close" size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>

                <div className="border-t border-black/[0.06] dark:border-white/[0.08] mt-1.5 pt-2 space-y-1.5">
                  {aiPaneCount >= 2 && (
                    <label className="px-2 py-1 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.06] flex items-center justify-between cursor-pointer">
                      <span className="text-caption text-gray-700 dark:text-gray-300">显示底部统一发送栏</span>
                      <input
                        type="checkbox"
                        checked={unifiedBarVisible}
                        onChange={(e) =>
                          useFreeWorkbenchStore.getState().setUnifiedBarVisible(e.target.checked)
                        }
                        className="rounded accent-primary"
                      />
                    </label>
                  )}
                  {isDirty && activePreset && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          useFreeWorkbenchStore.getState().savePresetUpdate()
                          closePopover()
                        }}
                        className="flex-1 h-7 rounded-lg bg-primary-fill text-white font-medium hover:opacity-90 text-caption"
                      >
                        保存更新
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          useFreeWorkbenchStore.getState().revertPreset()
                          closePopover()
                        }}
                        className="h-7 px-2.5 rounded-lg border border-gray-200 bg-white/80 text-gray-600 hover:bg-gray-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/10 text-caption"
                      >
                        还原
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setCreatingLayout(true)}
                    className="w-full h-7 rounded-lg border border-dashed border-blue-300/80 bg-blue-50/40 hover:bg-blue-50 dark:border-blue-400/30 dark:bg-blue-400/10 dark:hover:bg-blue-400/15 text-primary font-medium text-caption flex items-center justify-center gap-1 transition-colors"
                  >
                    <AppIcon name="add" size={12} />
                    <span>新建布局</span>
                  </button>
                </div>
              </>
            )}
          </div>,
          document.body
        )}

      {popover === 'add' &&
        addRect &&
        createPortal(
          <div
            data-free-popover="add"
            className="fixed w-44 rounded-2xl liquid-glass-menu p-1.5 z-popover context-menu-animate context-menu-origin-top-center text-label text-gray-700 dark:text-gray-200"
            style={{
              top: addRect.bottom + 8,
              left: Math.min(window.innerWidth - 190, Math.max(12, addRect.left - 64))
            }}
          >
            {(Object.keys(ADD_PANE_TYPE_LABELS) as Array<Exclude<FreePaneType, 'empty'>>).map((type) => {
              const meta = FREE_PANE_TYPE_META[type]
              const label = ADD_PANE_TYPE_LABELS[type]
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    useFreeWorkbenchStore.getState().addPane(type)
                    closePopover()
                  }}
                  className="w-full px-3 py-2 rounded-xl hover:bg-black/[0.05] dark:hover:bg-white/[0.07] flex items-center gap-2.5 text-left transition-colors"
                >
                  <AppIcon name={meta.icon} size={18} className={`shrink-0 ${meta.iconColorClass}`} />
                  <span className="font-medium">{label}</span>
                </button>
              )
            })}
          </div>,
          document.body
        )}
    </div>
  )
}

const FreeTopPill = memo(FreeTopPillInner)
export default FreeTopPill
