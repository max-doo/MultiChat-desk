// 知识库侧边栏「终端」面板内容（主/副双栏 redesign）
//
// 复用共享终端面板（TerminalPaneContent：xterm + 多标签 + 标签条顶栏），
// 状态落在 workbenchStore 面板切片（kbTerminalPanelStore 适配），经 TerminalHostProvider
// 注入宿主：多标签/shell 选择/工作区与 Agent 启动菜单/Ctrl+T/W 快捷键/OSC 标题全套继承。
//
// 关闭确认（dev-plan）：标签级关闭守卫经 confirmCloseTab 实时进程查询裁决——
// 有存活子进程弹确认框列进程清单，空闲直通不打扰；会话 id 由 spawn 回写提供寻址。
import { memo, useCallback, useEffect, useMemo, type ReactNode } from 'react'
import type { FreeTerminalPaneState } from '../../../../../../shared/types/freeWorkbench'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import TerminalPaneContent from '../../../pane-surfaces/terminal/TerminalPaneContent'
import { TerminalHostProvider } from '../../../pane-surfaces/terminal/terminalHostContext'
import { createKbTerminalHost, ensureKbTerminalSeeded, kbTerminalPaneId } from './kbTerminalPanelStore'
import { confirmTerminalKill } from '../../kbTerminalCloseConfirm'

interface KbTerminalPanelContentProps {
  panelId: string
  /** 头部左侧注入位（主栏=类型徽章） */
  headerLeading?: ReactNode
  /** 头部右侧注入位（主栏=分栏/折叠，副栏=关闭面板） */
  headerActions?: ReactNode
}

function KbTerminalPanelContentInner({ panelId, headerLeading, headerActions }: KbTerminalPanelContentProps): JSX.Element {
  const snapshot = useWorkbenchStore((s) => s.panelTerminal[panelId])

  // 面板首次创建时播种默认标签（幂等，strict-mode 双调用安全）
  useEffect(() => {
    ensureKbTerminalSeeded(panelId)
  }, [panelId])

  // 标签级关闭守卫：实时进程树查询（hasChildren 轮询快速位不参与关闭决策——
  // 轮询间隙内新启进程被判空闲即静默杀死是本方案要解决的头号痛点的低频复活）。
  // 查询返回空数组时直通，空闲标签关闭体验与 free 完全一致。
  const confirmCloseTab = useCallback(
    async (tabId: string): Promise<boolean> => {
      const tabs = useWorkbenchStore.getState().panelTerminal[panelId]?.tabs ?? []
      const tab = tabs.find((t) => t.id === tabId)
      if (!tab?.sessionId) return true
      return confirmTerminalKill([tab.sessionId], '终端标签')
    },
    [panelId]
  )

  // host 引用固定：panelId/guard 不变即稳定，下层 effect 不反复重跑
  const host = useMemo(() => createKbTerminalHost(panelId, confirmCloseTab), [panelId, confirmCloseTab])
  const paneId = useMemo(() => kbTerminalPaneId(panelId), [panelId])

  const pane = useMemo<FreeTerminalPaneState>(
    () => ({
      id: paneId,
      type: 'terminal',
      tabs: snapshot?.tabs ?? [],
      activeTabId: snapshot?.activeTabId ?? ''
    }),
    [paneId, snapshot]
  )

  return (
    <TerminalHostProvider value={host}>
      {/* 快照未播种时渲染空壳而不进面板：normalizeTabs 的空数组 legacy 回退会
          白起一个随即被杀的 PTY 会话，等一拍快照就绪再挂载 */}
      {snapshot && snapshot.tabs.length > 0 ? (
        <TerminalPaneContent
          pane={pane}
          canClose={true}
          kbCompactHeader={true}
          headerLeading={headerLeading}
          headerActions={headerActions}
        />
      ) : (
        <div className="flex-1 min-h-0 bg-terminal-canvas" />
      )}
    </TerminalHostProvider>
  )
}

export default memo(KbTerminalPanelContentInner)
