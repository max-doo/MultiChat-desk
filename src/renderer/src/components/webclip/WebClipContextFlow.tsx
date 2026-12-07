// 浏览器右键剪藏流程宿主（全局单例，Layout 挂载）。
//
// 链路：webview 右键菜单条目（主进程 clip_send/clip_save_note）在 CustomContextMenu
// 点击时派发 webclip:start-flow 事件 → 本宿主接管交互式后续（目标选择/工作区两级
// 菜单锚定在右键点位，toast 全局底部居中）。
//
// 为什么独立于 CustomContextMenu：剪藏动作需要交互式二级流程（目标选择、文件夹
// 两级菜单），无法在 executeWebviewContextMenuAction 的一次性委托中完成；
// 且目标投递是全局语义（自由面板/侧边槽位），不依赖右键所在的具体表面。

import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../../store/appStore'
import WorkspaceDropdownMenu from '../workbench/WorkspaceDropdownMenu'
import { useWebClipController } from './useWebClipController'
import { freeWebClipAdapter } from './freeWebClipAdapter'
import { workbenchWebClipAdapter } from './workbenchWebClipAdapter'
import { WebClipNoteMenuContent, WebClipSendMenuContent, WebClipToastPill } from './webClipMenuContent'
import { WEBCLIP_START_FLOW_EVENT, type WebClipStartFlowDetail } from './webclipFlowBus'

const MENU_WIDTH = 288

export default function WebClipContextFlow(): JSX.Element | null {
  // 适配器按产品模式静态选择：browser 型 webview 只在 workbench/free_workbench 存在，
  // 其余模式不会有触发源，落到 workbench 适配器也不会被消费。
  const productMode = useAppStore((s) => s.productMode)
  const adapter = productMode === 'free_workbench' ? freeWebClipAdapter : workbenchWebClipAdapter
  const controller = useWebClipController(adapter)
  const controllerRef = useRef(controller)
  useEffect(() => {
    controllerRef.current = controller
  })

  // 流程锚点：右键点击点位（菜单打开期间固定，不随页面滚动漂移）
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const onStartFlow = (event: Event): void => {
      const detail = (event as CustomEvent<WebClipStartFlowDetail>).detail
      if (!detail?.url || (detail.action !== 'send' && detail.action !== 'note')) return
      setAnchorPoint({ x: detail.x, y: detail.y })
      const current = controllerRef.current
      if (detail.action === 'send') {
        current.startSend(detail.url)
      } else {
        current.startNote(detail.url)
      }
    }
    window.addEventListener(WEBCLIP_START_FLOW_EVENT, onStartFlow)
    return () => window.removeEventListener(WEBCLIP_START_FLOW_EVENT, onStartFlow)
  }, [])

  return (
    <>
      {controller.sendMenuOpen && anchorPoint && (
        <WorkspaceDropdownMenu
          anchorPoint={anchorPoint}
          onClose={controller.closeSendMenu}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择发送目标"
        >
          <WebClipSendMenuContent targets={controller.menuTargets} onPick={controller.pickTarget} />
        </WorkspaceDropdownMenu>
      )}

      {controller.noteMenuOpen && anchorPoint && (
        <WorkspaceDropdownMenu
          anchorPoint={anchorPoint}
          onClose={controller.closeNoteMenu}
          menuWidth={MENU_WIDTH}
          ariaLabel="选择笔记保存位置"
        >
          <WebClipNoteMenuContent controller={controller} />
        </WorkspaceDropdownMenu>
      )}

      {controller.toast && (
        <WebClipToastPill toast={controller.toast} className="fixed bottom-8 left-1/2 -translate-x-1/2" />
      )}
    </>
  )
}
