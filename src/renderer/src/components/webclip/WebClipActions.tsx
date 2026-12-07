// 浏览器面板工具栏剪藏入口：「发送到 AI/Agent」与「保存网页为笔记」。
//
// 自由工作台（FreeWebPaneContent）与文档工作台（KbBrowserSurface）共用本组件，
// 宿主差异（目标枚举/投递管线/零目标语义）全部收敛进传入的 WebClipAdapter；
// 菜单锚定地址栏按钮（WorkspaceDropdownMenu），toast 落面板底部（需要宿主链上
// 有 relative 容器承接，两个宿主均已满足）。

import { useRef } from 'react'
import WorkspaceDropdownMenu from '../workbench/WorkspaceDropdownMenu'
import { AppIcon } from '../icons/AppIcon'
import { useWebClipController, type WebClipAdapter } from './useWebClipController'
import { WebClipNoteMenuContent, WebClipSendMenuContent, WebClipToastPill } from './webClipMenuContent'

const MENU_WIDTH = 288

interface WebClipActionsProps {
  adapter: WebClipAdapter
  /** 当前活动标签 URL（空/undefined 时入口禁用） */
  url: string | undefined
  /** 活动标签休眠态：休眠时禁用（与浏览操作同一条禁用语义） */
  isHibernated?: boolean
}

export default function WebClipActions({ adapter, url, isHibernated }: WebClipActionsProps): JSX.Element {
  const sendBtnRef = useRef<HTMLButtonElement | null>(null)
  const noteBtnRef = useRef<HTMLButtonElement | null>(null)
  const controller = useWebClipController(adapter)

  const canUse = Boolean(url) && !isHibernated

  const rootIconButtonClass = (enabled: boolean): string =>
    `w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
      enabled
        ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
        : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
    }`

  return (
    <>
      <button
        ref={sendBtnRef}
        type="button"
        onClick={() => url && controller.startSend(url)}
        disabled={!canUse || controller.capturing}
        title="发送网页到 AI/Agent"
        className={rootIconButtonClass(canUse && !controller.capturing)}
      >
        {controller.capturing ? (
          <AppIcon name="progress_activity" size={16} className="animate-spin" />
        ) : (
          <AppIcon name="send" size={16} />
        )}
      </button>
      <button
        ref={noteBtnRef}
        type="button"
        onClick={() => url && controller.startNote(url)}
        disabled={!canUse || controller.capturing}
        title="保存网页为笔记"
        className={rootIconButtonClass(canUse && !controller.capturing)}
      >
        <AppIcon name="note_add" size={16} />
      </button>

      {/* 发送到 AI/agent：多目标选择菜单 */}
      {controller.sendMenuOpen && (
        <WorkspaceDropdownMenu
          anchorRef={sendBtnRef}
          onClose={controller.closeSendMenu}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择发送目标"
        >
          <WebClipSendMenuContent targets={controller.menuTargets} onPick={controller.pickTarget} />
        </WorkspaceDropdownMenu>
      )}

      {/* 保存为笔记：工作区 → 子文件夹两级菜单 */}
      {controller.noteMenuOpen && (
        <WorkspaceDropdownMenu
          anchorRef={noteBtnRef}
          onClose={controller.closeNoteMenu}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择笔记保存位置"
        >
          <WebClipNoteMenuContent controller={controller} />
        </WorkspaceDropdownMenu>
      )}

      {/* 轻量结果提示：面板底部悬浮 pill（宿主链上需有 relative 容器） */}
      {controller.toast && (
        <WebClipToastPill toast={controller.toast} className="absolute bottom-3 left-1/2 -translate-x-1/2" />
      )}
    </>
  )
}
