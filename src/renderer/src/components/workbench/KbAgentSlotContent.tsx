// 知识库侧边栏「Agent」类型内容（redesign）
//
// 原 WorkbenchAiSidebar 内嵌的 local-agent 伪平台提升为独立类型：
// 组装方式保持「AgentSessionStoreProvider + AgentCard」原样，工作区跟随全局知识库
//（legacy 回退路径，与改造前零差异）。会话键沿用 'ai'/'ai2' 老键命名——
// 迁移用户（slot1→'ai'、slot2→'ai2'）的既有 Agent 会话归属与 pin 记录完全连续。
import { memo } from 'react'
import AgentCard from './AgentCard'
import { AgentSessionStoreProvider } from '../../store/agentSessionStore'
import type { KbSlotId } from '../../store/workbenchStore'

/** 槽位 id → Agent 会话实例键：沿用历史 'ai'/'ai2' 键保证迁移会话连续 */
export function kbAgentInstanceKey(slotId: KbSlotId): 'ai' | 'ai2' {
  return slotId === 'slot2' ? 'ai2' : 'ai'
}

interface KbAgentSlotContentProps {
  slotId: KbSlotId
  isActive?: boolean
  visible?: boolean
  /** 槽位 chrome 注入：类型徽章（头部最左侧） */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（头部右侧操作位） */
  headerActions?: React.ReactNode
}

function KbAgentSlotContentInner({
  slotId,
  isActive = true,
  visible = true,
  headerLeading,
  headerActions
}: KbAgentSlotContentProps): JSX.Element {
  const instanceKey = kbAgentInstanceKey(slotId)
  return (
    // data-agent-instance 供全局右键菜单定位会话实例（添加到对话/在侧边聊天中提问）
    <div data-agent-instance={instanceKey} className="h-full w-full min-h-0 flex flex-col">
      <AgentSessionStoreProvider instanceKey={instanceKey}>
        <AgentCard
          isVisible={visible && isActive}
          hideModelSwitcher={true}
          kbCompactHeader={true}
          headerLeading={headerLeading}
          headerActions={headerActions}
        />
      </AgentSessionStoreProvider>
    </div>
  )
}

export default memo(KbAgentSlotContentInner)
