// 自由工作台 AI 伴读右键菜单（设计文档 2.6，对照原型 renderCompanionContextMenu）
//
// 共享组件：webview 右键（CustomContextMenu free 分支）、文件面板编辑器选区
// （WorkbenchSelectionMenuPlugin）、文档预览选区（useWorkbenchSelectionAi）三处入口复用。
//
// 行为契约（2026-11-30 用户裁决改版）：
// - 0 个 AI/Agent 窗口：提示 + 「+ 新建 AI 面板并注入」；
// - 一级菜单直接平铺全部 AI/Agent 面板行（每个面板一行，点击即注入该面板，
//   悬停联动高亮目标面板），不再单设「注入到指定 AI」汇总入口；
// - 「解释此选中内容/提取关键要点」：1 个目标点击直注，≥2 个目标经二级菜单选具体面板，
//   子菜单底部提供「填入底部统一发送栏」（≥2 网页 AI 时）；
// - 全链路严禁自动发送：一切注入只写输入框/草稿并聚焦；
// - 子菜单视口防溢出自动向左翻转。
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FreePaneState } from '../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { useAppStore } from '../../store/appStore'
import {
  collectCompanionTargets,
  flashTargetPane,
  injectIntoPane,
  injectIntoUnifiedBar,
  type CompanionMode,
  type CompanionTarget
} from './freeCompanion'
import { AppIcon } from '../icons/AppIcon'
import { FREE_MAX_PANES } from '../../../../shared/types/freeWorkbench'

export interface FreeCompanionMenuProps {
  x: number
  y: number
  /** 捕获点已转换的注入文本（xlsx 选区转 Markdown 等在捕获点完成）；展示与复制用 plainText */
  text: string
  /** 展示/复制用纯文本；缺省与 text 相同 */
  plainText?: string
  /** 布局内是否存在 file 面板：控制标注/摘录/导图类入口的显隐（2.6） */
  showWorkspaceEntries?: boolean
  /** 工作区委托条目（标注/摘录/加入导图等），仅在 showWorkspaceEntries 时渲染；点击即关闭并执行 */
  extraEntries?: Array<{
    key: string
    label: string
    icon: string
    color?: string
    disabled?: boolean
    onClick: () => void
  }>
  /** 加入导图（仅 showWorkspaceEntries 时渲染入口）；未提供时隐藏 */
  onMindmap?: () => void
  /** 复制选中文本；未提供时走 navigator.clipboard 写 plainText */
  onCopy?: () => void
  /** markdown 原文切片（仅 markdown 编辑器等有能力提取原文的入口提供）；存在时显示「复制 Markdown」 */
  markdownText?: string
  onClose: () => void
}

type SubmenuKey = 'explain' | 'summarize' | null

const MENU_WIDTH = 238
const SUBMENU_WIDTH = 224

function TargetIcon({ target }: { target: CompanionTarget }): JSX.Element {
  if (target.kind === 'agent') {
    return (
      <span className="w-4 h-4 rounded bg-indigo-600 text-white flex items-center justify-center shrink-0">
        <AppIcon name="smart_toy" size={10} />
      </span>
    )
  }
  if (target.logo) {
    return <img src={target.logo} alt="" className="w-4 h-4 rounded object-contain shrink-0" />
  }
  return <span className="w-4 h-4 rounded bg-gray-200 shrink-0" />
}

function FreeCompanionMenu({
  x,
  y,
  text,
  plainText,
  showWorkspaceEntries,
  extraEntries,
  onMindmap,
  onCopy,
  markdownText,
  onClose
}: FreeCompanionMenuProps): JSX.Element | null {
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const [submenu, setSubmenu] = useState<SubmenuKey>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)

  const targets = useMemo(() => collectCompanionTargets(panes), [panes])
  const webTargets = useMemo(() => targets.filter((t) => t.kind === 'ai'), [targets])
  const hasUnifiedTarget = webTargets.length >= 2
  const displayText = plainText ?? text
  const snippet = displayText.replace(/\s+/g, ' ').slice(0, 26) + (displayText.length > 26 ? '…' : '')

  // 一级菜单直接平铺面板行（每行约 42px），边界钳位按实际行数估算
  const estHeight = targets.length === 0 ? 150 : 170 + targets.length * 42
  const left = Math.max(10, Math.min(x, window.innerWidth - MENU_WIDTH - 10))
  const top = Math.max(10, Math.min(y, window.innerHeight - estHeight - 10))
  const subLeft =
    left + MENU_WIDTH + 6 + SUBMENU_WIDTH <= window.innerWidth
      ? left + MENU_WIDTH + 4
      : Math.max(10, left - SUBMENU_WIDTH - 4)
  const subTop = Math.max(10, Math.min(top + 24, window.innerHeight - (targets.length * 42 + 64)))

  // 点击外部 / Esc / 窗口失焦关闭（菜单本体与子菜单内点击不算外部）
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent): void => {
      const node = event.target as Node | null
      if (!node) return
      if (menuRef.current?.contains(node)) return
      if (submenuRef.current?.contains(node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const close = (): void => {
    useFreeWorkbenchStore.getState().setHoveredPane(null)
    onClose()
  }

  const runInject = (paneId: string, mode: CompanionMode): void => {
    close()
    void injectIntoPane(paneId, text, mode).then((result) => {
      if (!result.success) {
        console.warn('[FreeCompanion] 注入失败:', result.error)
      }
    })
  }

  const runFillUnified = (mode: CompanionMode): void => {
    close()
    injectIntoUnifiedBar(text, mode)
  }

  const runCopy = (): void => {
    close()
    if (onCopy) {
      onCopy()
      return
    }
    void navigator.clipboard.writeText(displayText).catch(() => undefined)
  }

  const runAddAiAndInject = (): void => {
    close()
    const store = useFreeWorkbenchStore.getState()
    const currentCount = selectOrderedCount(store.panes)
    if (currentCount >= FREE_MAX_PANES) return
    // 新建 AI 面板并注入：追加全高列 + 注入草稿文本（面板加载完成后由用户手动发送）
    const models = useAppStore.getState().models
    const preferred = models.find((m) => !m.hidden && m.enabled)?.id || models[0]?.id || 'chatgpt'
    const before = new Set(Object.keys(store.panes))
    store.addPane('ai')
    const after = useFreeWorkbenchStore.getState()
    const newPaneId = Object.keys(after.panes).find((id) => !before.has(id))
    if (!newPaneId) return
    const pane = after.panes[newPaneId]
    if (pane?.type === 'ai') {
      after.setAiModel(newPaneId, preferred)
    }
    flashTargetPane(newPaneId)
    // webview 尚未就绪：写入面板草稿态，挂载后注入
    const payload = text.trim()
    const tryInject = (attempt: number): void => {
      const ref = useAppStore.getState().webviewRefs.get(newPaneId)
      if (ref) {
        void ref.insertText(payload ? `${payload}\n` : payload).catch(() => undefined)
        return
      }
      if (attempt < 20) window.setTimeout(() => tryInject(attempt + 1), 500)
    }
    window.setTimeout(() => tryInject(0), 300)
  }

  const setHoveredPane = useFreeWorkbenchStore((s) => s.setHoveredPane)

  const renderTargetRows = (mode: CompanionMode): JSX.Element => (
    <div className="space-y-0.5">
      {targets.map((target) => (
        <button
          key={target.paneId}
          type="button"
          onMouseEnter={() => setHoveredPane(target.paneId)}
          onMouseLeave={() => setHoveredPane(null)}
          onClick={() => runInject(target.paneId, mode)}
          className="w-full px-2 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left transition-colors"
        >
          <TargetIcon target={target} />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-gray-800 truncate text-[12px]">{target.label}</div>
            <div className="text-[10px] text-gray-400 truncate">{target.sublabel}</div>
          </div>
        </button>
      ))}
    </div>
  )

  const unifiedFillRow = (mode: CompanionMode, inSubmenu: boolean): JSX.Element => (
    <button
      type="button"
      onClick={() => runFillUnified(mode)}
      className={`w-full px-2 py-1.5 rounded-xl hover:bg-blue-50/90 text-primary flex items-center justify-between gap-2 text-left font-medium transition-colors ${
        inSubmenu ? 'text-[12px]' : ''
      }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        {!inSubmenu && <AppIcon name="arrow_downward" size={15} className="text-primary" />}
        <span className="truncate">填入统一发送栏</span>
      </span>
      <span className={`shrink-0 ${inSubmenu ? 'text-[10px] text-gray-400' : 'px-1.5 py-0.5 rounded-md bg-blue-50 text-primary text-[9.5px] font-medium'}`}>
        {inSubmenu ? `${webTargets.length} AI` : '不自动发'}
      </span>
    </button>
  )

  const content = (
    <>
      {/* 全屏透明捕获遮罩：覆盖在 webview 合成层之上，点击任意处关闭 */}
      <div
        className="fixed inset-0 z-40 bg-transparent"
        onMouseDown={close}
        onContextMenu={(e) => {
          e.preventDefault()
          close()
        }}
      />

      <div
        ref={menuRef}
        data-free-companion
        onMouseDown={(e) => e.stopPropagation()}
        className="fixed z-50 w-[238px] rounded-2xl liquid-glass-menu p-1.5 text-[12.5px] context-menu-animate select-none"
        style={{ left, top }}
        role="menu"
      >
        <div className="px-2.5 py-1 mb-1 rounded-lg bg-slate-100/75 text-[10.5px] text-gray-500 flex items-center justify-between gap-2">
          <span className="truncate">“{snippet}”</span>
          <span className="shrink-0 tabular-nums text-gray-400">{displayText.length} 字</span>
        </div>

        <div className="space-y-0.5">
          {targets.length === 0 && (
            <>
              <div className="px-2.5 py-2 text-[11.5px] text-gray-400">当前布局暂无 AI 窗口</div>
              <button
                type="button"
                onClick={runAddAiAndInject}
                className="w-full px-2.5 py-1.5 rounded-xl hover:bg-blue-50/90 hover:text-primary flex items-center gap-2 text-left text-gray-700 font-medium transition-colors"
              >
                <span className="w-4 h-4 rounded bg-blue-50 text-primary flex items-center justify-center text-[12px] font-bold">
                  +
                </span>
                <span>新建 AI 面板并注入</span>
              </button>
            </>
          )}

          {targets.length >= 1 && (
            <>
              {/* 面板行平铺：一行一面板，点击即注入（raw 引用模式），悬停联动高亮面板 */}
              {targets.map((target, idx) => (
                <button
                  key={target.paneId}
                  type="button"
                  onMouseEnter={() => {
                    setSubmenu(null)
                    setHoveredPane(target.paneId)
                  }}
                  onMouseLeave={() => setHoveredPane(null)}
                  onClick={() => runInject(target.paneId, 'raw')}
                  className="w-full px-2.5 py-1.5 rounded-xl hover:bg-blue-50/90 hover:text-primary flex items-center justify-between gap-2 text-left text-gray-700 transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <TargetIcon target={target} />
                    <span className="min-w-0">
                      <span className="block font-medium truncate leading-tight">注入到 {target.label}</span>
                      {targets.length > 1 && (
                        <span className="block text-[10px] text-gray-400 truncate leading-tight">{target.sublabel}</span>
                      )}
                    </span>
                  </span>
                  {idx === 0 && targets.length === 1 && (
                    <span className="text-[10px] text-gray-400 shrink-0">待发送</span>
                  )}
                </button>
              ))}

              {hasUnifiedTarget && (
                <div onMouseEnter={() => setSubmenu(null)}>{unifiedFillRow('raw', false)}</div>
              )}

              <div className="my-1 border-t border-black/[0.06]" />

              {/* 解释/提取：单目标点击直注，多目标经二级菜单选具体面板 */}
              {targets.length === 1 ? (
                <>
                  <button
                    type="button"
                    onClick={() => runInject(targets[0].paneId, 'explain')}
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-700 transition-colors"
                  >
                    <AppIcon name="psychology" size={15} className="text-purple-500" />
                    <span className="font-medium">解释此选中内容</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runInject(targets[0].paneId, 'summarize')}
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-700 transition-colors"
                  >
                    <AppIcon name="format_list_bulleted" size={15} className="text-cyan-500" />
                    <span className="font-medium">提取关键要点</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onMouseEnter={() => setSubmenu('explain')}
                    onClick={() => setSubmenu('explain')}
                    className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors ${
                      submenu === 'explain' ? 'bg-purple-50/90 text-purple-700' : 'text-gray-700 hover:bg-black/[0.05]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <AppIcon name="psychology" size={15} className="text-purple-500" />
                      <span className="font-medium">解释此选中内容</span>
                    </span>
                    <AppIcon name="chevron_right" size={13} className="text-gray-400 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onMouseEnter={() => setSubmenu('summarize')}
                    onClick={() => setSubmenu('summarize')}
                    className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors ${
                      submenu === 'summarize' ? 'bg-cyan-50/90 text-cyan-700' : 'text-gray-700 hover:bg-black/[0.05]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <AppIcon name="format_list_bulleted" size={15} className="text-cyan-500" />
                      <span className="font-medium">提取关键要点</span>
                    </span>
                    <AppIcon name="chevron_right" size={13} className="text-gray-400 shrink-0" />
                  </button>
                </>
              )}
            </>
          )}
        </div>

        {((showWorkspaceEntries && extraEntries?.length) || onMindmap) && (
          <>
            <div className="my-1 border-t border-black/[0.06]" />
            {extraEntries?.map((entry) => (
              <button
                key={entry.key}
                type="button"
                disabled={entry.disabled}
                onMouseEnter={() => setSubmenu(null)}
                onClick={() => {
                  close()
                  entry.onClick()
                }}
                className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-700 transition-colors disabled:opacity-40"
              >
                <AppIcon name={entry.icon as never} size={15} className={entry.color || 'text-text-secondary'} />
                <span className="font-medium">{entry.label}</span>
              </button>
            ))}
            {onMindmap && (
              <button
                type="button"
                onMouseEnter={() => setSubmenu(null)}
                onClick={() => {
                  close()
                  onMindmap()
                }}
                className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-700 transition-colors"
              >
                <AppIcon name="diagram_flow_horizontal" size={15} className="text-indigo-500" />
                <span className="font-medium">加入导图</span>
              </button>
            )}
          </>
        )}

        <div className="my-1 border-t border-black/[0.06]" />
        <button
          type="button"
          onMouseEnter={() => setSubmenu(null)}
          onClick={runCopy}
          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-600 transition-colors"
        >
          <AppIcon name="content_copy" size={15} />
          <span className="font-medium">复制选中文本</span>
        </button>
        {markdownText && (
          <button
            type="button"
            onMouseEnter={() => setSubmenu(null)}
            onClick={() => {
              close()
              void navigator.clipboard.writeText(markdownText).catch(() => undefined)
            }}
            className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.05] flex items-center gap-2 text-left text-gray-600 transition-colors"
          >
            <AppIcon name="code" size={15} />
            <span className="font-medium">复制 Markdown</span>
          </button>
        )}
      </div>

      {/* 二级菜单：≥2 目标时强制走子菜单，视口防溢出自动向左翻转 */}
      {targets.length >= 2 && submenu && (
        <div
          ref={submenuRef}
          data-free-companion
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-[224px] rounded-2xl liquid-glass-menu p-1.5 text-[12px] context-menu-animate select-none"
          style={{ left: subLeft, top: subTop }}
          role="menu"
        >
          <div className="px-2 py-1 text-[10.5px] font-semibold text-gray-400">
            {submenu === 'explain' ? '选择 AI 解释此内容' : '选择 AI 提取要点'}
          </div>
          {renderTargetRows(submenu)}
          {hasUnifiedTarget && (
            <>
              <div className="my-1 border-t border-black/[0.06]" />
              {unifiedFillRow(submenu, true)}
            </>
          )}
        </div>
      )}
    </>
  )

  return createPortal(content, document.body)
}

/** 计算布局内面板总数（用于新建上限判定） */
function selectOrderedCount(panes: Record<string, FreePaneState>): number {
  return Object.keys(panes).length
}

export default FreeCompanionMenu
