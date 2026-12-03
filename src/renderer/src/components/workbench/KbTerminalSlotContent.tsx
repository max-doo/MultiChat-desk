// 知识库侧边栏「终端」类型内容（槽位接入）
//
// 复用自由工作台终端面板（FreeTerminalPaneContent：xterm + 多标签 + 标签条顶栏），
// 状态落在 workbenchStore 槽位切片（kbTerminalSlotStore 适配），经 TerminalHostProvider
// 注入宿主：多标签/shell 选择/工作区与 Agent 启动菜单/Ctrl+T/W 快捷键/OSC 标题全套继承；
// 与自由面板的能力差只有三处刻意裁剪：无 Zen 最大化、无面板级关闭按钮（由槽位
// chrome 承担）、cwd 回退绑定知识库当前工作区。
// 保活：槽位类型切换只切 display，xterm 与 PTY 会话不被打断（与浏览器/AI 槽位同原则）。
import { memo, useEffect, useMemo } from 'react'
import type { FreeTerminalPaneState } from '../../../../shared/types/freeWorkbench'
import type { KbSlotId } from '../../store/workbenchStore'
import { useWorkbenchStore } from '../../store/workbenchStore'
import FreeTerminalPaneContent from '../free/terminal/FreeTerminalPaneContent'
import { TerminalHostProvider } from '../free/terminal/terminalHostContext'
import { createKbTerminalHost, ensureKbTerminalSeeded, kbTerminalPaneId } from './kbTerminalSlotStore'

interface KbTerminalSlotContentProps {
  slotId: KbSlotId
  /** 槽位 chrome 注入：类型徽章（标签条最左侧） */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（标签条最右侧） */
  headerActions?: React.ReactNode
}

function KbTerminalSlotContentInner({
  slotId,
  headerLeading,
  headerActions
}: KbTerminalSlotContentProps): JSX.Element {
  const snapshot = useWorkbenchStore((s) => s.slotTerminal[slotId])

  // 首次转终端类型播种默认标签（幂等，strict-mode 双调用安全）
  useEffect(() => {
    ensureKbTerminalSeeded(slotId)
  }, [slotId])

  // host 引用固定：slotId 不变即稳定，下层 effect 不反复重跑
  const host = useMemo(() => createKbTerminalHost(slotId), [slotId])
  const paneId = useMemo(() => kbTerminalPaneId(slotId), [slotId])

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
        <FreeTerminalPaneContent
          pane={pane}
          canClose={true}
          headerLeading={headerLeading}
          headerActions={headerActions}
          kbCompactHeader={true}
        />
      ) : (
        <div className="flex-1 min-h-0 bg-[#141414]" />
      )}
    </TerminalHostProvider>
  )
}

export default memo(KbTerminalSlotContentInner)
