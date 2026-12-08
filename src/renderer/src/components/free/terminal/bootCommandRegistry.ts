// 终端标签启动命令的跨模块注册表。
//
// 启动命令不持久化是刻意的安全决策（重启后恢复的标签不偷偷自动执行命令），
// 因此 bootCommand 不能进 tab 状态/快照；而 FreeTerminalPaneContent 内部的
// bootCommandsRef 只有「+」菜单的 newTab 通道能写入，外部编排层（脚本运行等）
// 无法复用。本注册表把「tabId -> 启动命令」收敛为模块级内存表：
// spawn 时按 tab.id 查询，首帧写入与手动键入等价；代际守卫（spawnGen）
// 天然消化 StrictMode 双挂载的抢跑——同一 tabId 只有一个活会话吃到命令。
// 消费方读取后应即删（一次性语义：重开终端/重新挂载是新的用户意图，
// 是否带命令由当时的编排重新决定）。
import type { FreeTerminalTab } from '../../../../../shared/types/freeWorkbench'

const bootCommands = new Map<string, string>()

/** 登记标签的启动命令；会话 spawn 后首帧执行（等价手动键入 + 回车） */
export function registerTabBootCommand(tab: FreeTerminalTab, command: string): void {
  bootCommands.set(tab.id, command)
}

/** 查询并清除标签的启动命令（一次性消费） */
export function consumeTabBootCommand(tab: FreeTerminalTab): string | null {
  const command = bootCommands.get(tab.id) ?? null
  if (command !== null) bootCommands.delete(tab.id)
  return command
}

/** 标签关闭时清理未消费的登记，防内存表单调增长 */
export function releaseTabBootCommand(tabId: string): void {
  bootCommands.delete(tabId)
}
