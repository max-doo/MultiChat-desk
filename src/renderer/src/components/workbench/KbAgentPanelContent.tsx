// 知识库侧边栏「Agent」面板内容（主/副双栏 redesign）
//
// 会话实例模型：instanceKey 由面板身份派生——迁移面板继承 'ai'/'ai2' 老键
//（主进程 agent_pane_prefs/pin 全按 ownerId 持久化，迁移后进行中的会话完整连续），
// 新建实例为 kb-panel-{panelId}。多开会话并行互不干扰，销毁走 disposeAgentSessionStore
//（unpin 当前会话 + 清理 sessionOwnership + 摘 mutation 监听，注册在 disposer 表）。
import { memo, useEffect, type ReactNode } from 'react'
import AgentCard from './AgentCard'
import { AgentSessionStoreProvider, disposeAgentSessionStore } from '../../store/agentSessionStore'
import type { KbPanelInstance } from '../../store/workbenchStore'
import { kbAgentKeyOfPanel } from './kbPanelKeys'
import { registerPanelDisposer, unregisterPanelDisposer } from './kbPanelDisposers'

interface KbAgentPanelContentProps {
  panel: KbPanelInstance
  /** 面板可见性（位置态派生）：传给 AgentCard 的 isVisible（后台实例不收发渲染驱动） */
  visible: boolean
  /** 头部左侧注入位（主栏=类型徽章） */
  headerLeading?: ReactNode
  /** 头部右侧注入位（主栏=分栏/折叠，副栏=关闭面板） */
  headerActions?: ReactNode
}

function KbAgentPanelContentInner({ panel, visible, headerLeading, headerActions }: KbAgentPanelContentProps): JSX.Element {
  const instanceKey = kbAgentKeyOfPanel(panel)

  // 销毁收口注册（disposePanel 显式触发）：实例 store 的 pin/归属/监听清理。
  // 组件 unmount 不调用本函数——正常销毁路径以 disposePanel 为准，
  // unmount 只在窗口销毁/热重载等异常路径发生（届时进程整体退出，无需清理）。
  useEffect(() => {
    registerPanelDisposer(panel.id, () => {
      disposeAgentSessionStore(instanceKey)
    })
    return () => {
      unregisterPanelDisposer(panel.id)
    }
  }, [panel.id, instanceKey])

  return (
    // data-agent-instance 供全局右键菜单定位会话实例（添加到对话/在侧边聊天中提问）
    <div data-agent-instance={instanceKey} className="h-full w-full min-h-0 flex flex-col">
      <AgentSessionStoreProvider instanceKey={instanceKey}>
        <AgentCard
          isVisible={visible}
          hideModelSwitcher={true}
          kbCompactHeader={true}
          headerLeading={headerLeading}
          headerActions={headerActions}
        />
      </AgentSessionStoreProvider>
    </div>
  )
}

export default memo(KbAgentPanelContentInner)
