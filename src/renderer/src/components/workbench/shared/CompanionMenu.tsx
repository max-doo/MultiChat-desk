// 跨工作台 AI 伴读右键菜单（设计文档 2.6，对照原型 renderCompanionContextMenu）
//
// 共享组件：webview 右键（CustomContextMenu free 分支）、文件面板编辑器选区
// （WorkbenchSelectionMenuPlugin）、文档预览选区（useWorkbenchSelectionAi）三处入口复用。
// 本组件不 import 任何 store：布局状态与注入能力一律经 CompanionHost 由宿主注入。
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
import { AppIcon } from '../../icons/AppIcon'
import { useReaderScopeAttributes } from '../markdown/darkCanvasContext'
import type { CompanionHost, CompanionMode, CompanionTarget } from './companion'

export interface CompanionMenuProps {
  x: number
  y: number
  /** 捕获点已转换的注入文本（xlsx 选区转 Markdown 等在捕获点完成）；展示与复制用 plainText */
  text: string
  /** 展示/复制用纯文本；缺省与 text 相同 */
  plainText?: string
  /** 伴读宿主：布局状态、注入与面板创建能力 */
  host: CompanionHost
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

type SubmenuKey = 'explain' | 'summarize' | 'agent' | null

const MENU_WIDTH = 238
const SUBMENU_WIDTH = 224
const MENU_BODY_TEXT = 'text-fg-primary'
const MENU_MUTED_TEXT = 'text-fg-muted'
const MENU_ITEM_HOVER =
  'hover:bg-surface-hover'
const MENU_DIVIDER =
  'my-1 border-t border-border-subtle'

function TargetIcon({ target }: { target: CompanionTarget }): JSX.Element {
  if (target.kind === 'agent') {
    return (
      <span className="w-4 h-4 rounded bg-accent-indigo-fill text-on-fill flex items-center justify-center shrink-0">
        <AppIcon name="smart_toy" size={10} />
      </span>
    )
  }
  if (target.logo) {
    return <img src={target.logo} alt="" className="w-4 h-4 rounded object-contain shrink-0" />
  }
  return <span className="w-4 h-4 rounded bg-surface-active shrink-0" />
}

function CompanionMenu({
  x,
  y,
  text,
  plainText,
  host,
  showWorkspaceEntries,
  extraEntries,
  onMindmap,
  onCopy,
  markdownText,
  onClose
}: CompanionMenuProps): JSX.Element | null {
  const targets = host.useTargets()
  const readerScopeAttributes = useReaderScopeAttributes()
  const [submenu, setSubmenu] = useState<SubmenuKey>(null)
  const [sendAgentError, setSendAgentError] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)

  const webTargets = useMemo(() => targets.filter((t) => t.kind === 'ai'), [targets])
  const hasUnifiedTarget = webTargets.length >= 2
  const displayText = plainText ?? text

  // 一级菜单直接平铺面板行（每行约 42px），边界钳位按实际行数估算
  const estHeight = targets.length === 0 ? 120 : 140 + targets.length * 42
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
    host.setHoveredPane(null)
    onClose()
  }

  const runInject = (paneId: string, mode: CompanionMode): void => {
    close()
    void host.injectIntoPane(paneId, text, mode).then((result) => {
      if (!result.success) {
        console.warn('[Companion] 注入失败:', result.error)
      }
    })
  }

  const runFillUnified = (mode: CompanionMode): void => {
    close()
    host.injectIntoUnifiedBar(text, mode)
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
    // 菜单入口注入原文 + 换行（与快捷动作入口的引号包装有意不同，见 freeCompanionHost）
    const payload = text.trim()
    host.addAiPaneAndInject(payload ? `${payload}\n` : payload)
  }

  const runSendToAgent = (): void => {
    const agentTargets = targets.filter((target) => target.kind === 'agent')
    if (agentTargets.length > 1 && !host.getPreferredAgentTargetId()) {
      setSubmenu('agent')
      return
    }
    const result = host.sendToAgent(text)
    if (!result.success) {
      setSendAgentError(result.error || '发送到 Agent 失败')
      return
    }
    close()
  }

  const renderTargetRows = (mode: CompanionMode): JSX.Element => (
    <div className="space-y-0.5">
      {targets.map((target) => (
        <button
          key={target.paneId}
          type="button"
          onMouseEnter={() => host.setHoveredPane(target.paneId)}
          onMouseLeave={() => host.setHoveredPane(null)}
          onClick={() => runInject(target.paneId, mode)}
          className={`w-full px-2 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left transition-colors`}
        >
          <TargetIcon target={target} />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-fg-primary truncate text-[12px]">{target.label}</div>
            <div className={`text-[10px] ${MENU_MUTED_TEXT} truncate`}>{target.sublabel}</div>
          </div>
        </button>
      ))}
    </div>
  )

  const unifiedFillRow = (mode: CompanionMode, inSubmenu: boolean): JSX.Element => (
    <button
      type="button"
      onClick={() => runFillUnified(mode)}
      className={`w-full px-2 py-1.5 rounded-xl hover:bg-info/10 text-primary flex items-center justify-between gap-2 text-left font-medium transition-colors ${
        inSubmenu ? 'text-[12px]' : ''
      }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        {!inSubmenu && <AppIcon name="arrow_downward" size={15} className="text-primary" />}
        <span className="truncate">填入统一发送栏</span>
      </span>
      <span className={`shrink-0 ${inSubmenu ? `text-[10px] ${MENU_MUTED_TEXT}` : 'px-1.5 py-0.5 rounded-md bg-info/10 text-primary text-[9.5px] font-medium'}`}>
        {inSubmenu ? `${webTargets.length} AI` : '不自动发'}
      </span>
    </button>
  )

  const content = (
    <>
      {/* 全屏透明捕获遮罩：覆盖在 webview 合成层之上，点击任意处关闭 */}
      <div
        className="fixed inset-0 z-40 bg-transparent no-drag"
        onMouseDown={close}
        onContextMenu={(e) => {
          e.preventDefault()
          close()
        }}
      />

      <div
        ref={menuRef}
        {...readerScopeAttributes}
        data-companion-menu
        onMouseDown={(e) => e.stopPropagation()}
        className="fixed z-50 w-[238px] rounded-2xl liquid-glass-menu p-1.5 text-[12.5px] context-menu-animate select-none"
        style={{ left, top }}
        role="menu"
      >
        <div className="space-y-0.5">
          <button
            type="button"
            onMouseEnter={() => {
              setSubmenu(null)
              setSendAgentError(null)
              const agent = targets.find((target) => target.kind === 'agent')
              host.setHoveredPane(agent?.paneId ?? null)
            }}
            onMouseLeave={() => host.setHoveredPane(null)}
            onClick={runSendToAgent}
            className={`w-full px-2.5 py-1.5 rounded-xl hover:bg-info/10 hover:text-primary flex items-center gap-2 text-left ${MENU_BODY_TEXT} font-medium transition-colors`}
          >
            <AppIcon name="smart_toy" size={15} className="text-primary" />
            <span>发送到Agent</span>
          </button>
          {sendAgentError && (
            <div className="px-2.5 pb-1 text-[10.5px] text-error">{sendAgentError}</div>
          )}
          <div className={MENU_DIVIDER} />
          {targets.length === 0 && (
            <>
              <div className={`px-2.5 py-2 text-[11.5px] ${MENU_MUTED_TEXT}`}>当前布局暂无 AI 窗口</div>
              <button
                type="button"
                onClick={runAddAiAndInject}
                className={`w-full px-2.5 py-1.5 rounded-xl hover:bg-info/10 hover:text-primary flex items-center gap-2 text-left ${MENU_BODY_TEXT} font-medium transition-colors`}
              >
                <span className="w-4 h-4 rounded bg-info/10 text-primary flex items-center justify-center text-[12px] font-bold">
                  +
                </span>
                <span>新建网页 AI 面板并注入</span>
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
                    host.setHoveredPane(target.paneId)
                  }}
                  onMouseLeave={() => host.setHoveredPane(null)}
                  onClick={() => runInject(target.paneId, 'raw')}
                  className={`w-full px-2.5 py-1.5 rounded-xl hover:bg-info/10 hover:text-primary flex items-center justify-between gap-2 text-left ${MENU_BODY_TEXT} transition-colors`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <TargetIcon target={target} />
                    <span className="min-w-0">
                      <span className="block font-medium truncate leading-tight">注入到 {target.label}</span>
                      {targets.length > 1 && (
                        <span className={`block text-[10px] ${MENU_MUTED_TEXT} truncate leading-tight`}>{target.sublabel}</span>
                      )}
                    </span>
                  </span>
                  {idx === 0 && targets.length === 1 && (
                    <span className={`text-[10px] ${MENU_MUTED_TEXT} shrink-0`}>待发送</span>
                  )}
                </button>
              ))}

              {hasUnifiedTarget && (
                <div onMouseEnter={() => setSubmenu(null)}>{unifiedFillRow('raw', false)}</div>
              )}

              <div className={MENU_DIVIDER} />

              {/* 解释/提取：单目标点击直注，多目标经二级菜单选具体面板 */}
              {targets.length === 1 ? (
                <>
                  <button
                    type="button"
                    onClick={() => runInject(targets[0].paneId, 'explain')}
                    className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left ${MENU_BODY_TEXT} transition-colors`}
                  >
                    <AppIcon name="psychology" size={15} className="text-accent-purple" />
                    <span className="font-medium">解释此选中内容</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runInject(targets[0].paneId, 'summarize')}
                    className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left ${MENU_BODY_TEXT} transition-colors`}
                  >
                    <AppIcon name="format_list_bulleted" size={15} className="text-accent-cyan" />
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
                      submenu === 'explain'
                        ? 'bg-info/10 text-info'
                        : `${MENU_BODY_TEXT} ${MENU_ITEM_HOVER}`
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <AppIcon name="psychology" size={15} className="text-accent-purple" />
                      <span className="font-medium">解释此选中内容</span>
                    </span>
                    <AppIcon name="chevron_right" size={13} className={`${MENU_MUTED_TEXT} shrink-0`} />
                  </button>

                  <button
                    type="button"
                    onMouseEnter={() => setSubmenu('summarize')}
                    onClick={() => setSubmenu('summarize')}
                    className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors ${
                      submenu === 'summarize'
                        ? 'bg-info/10 text-info'
                        : `${MENU_BODY_TEXT} ${MENU_ITEM_HOVER}`
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <AppIcon name="format_list_bulleted" size={15} className="text-accent-cyan" />
                      <span className="font-medium">提取关键要点</span>
                    </span>
                    <AppIcon name="chevron_right" size={13} className={`${MENU_MUTED_TEXT} shrink-0`} />
                  </button>
                </>
              )}
            </>
          )}
        </div>

        {((showWorkspaceEntries && extraEntries?.length) || onMindmap) && (
          <>
            <div className={MENU_DIVIDER} />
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
                className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left ${MENU_BODY_TEXT} transition-colors disabled:opacity-40`}
              >
                <AppIcon name={entry.icon as never} size={15} className={entry.color || 'text-fg-muted'} />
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
                className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left ${MENU_BODY_TEXT} transition-colors`}
              >
                <AppIcon name="diagram_flow_horizontal" size={15} className="text-accent-indigo" />
                <span className="font-medium">加入导图</span>
              </button>
            )}
          </>
        )}

        <div className={MENU_DIVIDER} />
        <button
          type="button"
          onMouseEnter={() => setSubmenu(null)}
          onClick={runCopy}
          className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left text-fg-secondary transition-colors`}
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
            className={`w-full px-2.5 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left text-fg-secondary transition-colors`}
          >
            <AppIcon name="code" size={15} />
            <span className="font-medium">复制 Markdown</span>
          </button>
        )}
      </div>

      {/* 二级菜单：≥2 目标时强制走子菜单，视口防溢出自动向左翻转 */}
      {submenu && (submenu === 'agent' || targets.length >= 2) && (
        <div
          ref={submenuRef}
          {...readerScopeAttributes}
          data-companion-menu
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-[224px] rounded-2xl liquid-glass-menu p-1.5 text-[12px] context-menu-animate select-none"
          style={{ left: subLeft, top: subTop }}
          role="menu"
        >
          <div className={`px-2 py-1 text-[10.5px] font-semibold ${MENU_MUTED_TEXT}`}>
            {submenu === 'agent'
              ? '选择 Agent'
              : submenu === 'explain'
                ? '选择 AI 解释此内容'
                : '选择 AI 提取要点'}
          </div>
          {submenu === 'agent' ? (
            <div className="space-y-0.5">
              {targets.filter((target) => target.kind === 'agent').map((target) => (
                <button
                  key={target.paneId}
                  type="button"
                  onClick={() => runInject(target.paneId, 'raw')}
                  className={`w-full px-2 py-1.5 rounded-xl ${MENU_ITEM_HOVER} flex items-center gap-2 text-left transition-colors`}
                >
                  <TargetIcon target={target} />
                  <span className="min-w-0">
                    <span className="block font-medium text-fg-primary truncate text-[12px]">{target.label}</span>
                    <span className={`block text-[10px] ${MENU_MUTED_TEXT} truncate`}>{target.sublabel}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : renderTargetRows(submenu)}
          {submenu !== 'agent' && hasUnifiedTarget && (
            <>
              <div className={MENU_DIVIDER} />
              {unifiedFillRow(submenu, true)}
            </>
          )}
        </div>
      )}
    </>
  )

  return createPortal(content, document.body)
}

export default CompanionMenu
