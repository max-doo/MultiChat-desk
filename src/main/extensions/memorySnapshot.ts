/**
 * memorySnapshot.ts — 记忆内容动态注入扩展。
 *
 * 机制复用 workbenchContext 的隐藏 custom message 模式（内容寻址刷新）：
 * - 首回合（或压缩后首回合）注入完整快照，display:false 用户不可见。
 * - 之后每回合对快照内容求哈希，仅变化时重新注入最新完整快照；
 *   消息流 append-only，KV 前缀缓存失效仅限变化点之后。
 * - session_compact 后重置注入状态，下一回合无条件重注——压缩丢弃
 *   消息历史后记忆依然在位。
 * - 两块记忆（全局 MEMORY.md + 项目索引区）均为空时 buildMemorySnapshot
 *   返回 null，不注入任何内容（零成本）。
 *
 * 设计依据 docs/agent/agent-memory-design.md 2.2 通道三。
 */

import { createHash } from 'crypto'
import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { buildMemorySnapshot } from '../services/memoryStore'

export const MEMORY_SNAPSHOT_CUSTOM_TYPE = 'multideck:memory_snapshot'

/**
 * 注入状态桥接：哈希状态必须存放在服务层会话条目（同 workbenchContext 的模式），
 * 不能放工厂闭包——资源加载器 reload/扩展重注册会产生新闭包，闭包态会丢且
 * 旧 handler 残留导致双重注入。
 */
export interface MemorySnapshotExtensionBridge {
  getLastHash: () => string | null | undefined
  setLastHash: (hash: string | null) => void
}

export function createMemorySnapshotExtension(
  agentDir: string,
  cwd: string,
  bridge: MemorySnapshotExtensionBridge
): {
  name: string
  factory: (pi: ExtensionAPI) => void
  hidden: boolean
} {
  return {
    name: 'memory-snapshot',
    hidden: true,
    factory: (pi) => {
      pi.on('session_compact', () => {
        bridge.setLastHash(null)
      })

      pi.on('before_agent_start', async (event: BeforeAgentStartEvent): Promise<BeforeAgentStartEventResult | void> => {
        if (event.messageType !== 'user') return

        let snapshot: string | null = null
        try {
          snapshot = await buildMemorySnapshot(agentDir, cwd)
        } catch {
          // 记忆读取绝不阻断会话：任何 IO 异常降级为本回合无快照。
          return
        }
        if (!snapshot) {
          const lastHash = bridge.getLastHash()
          // 空记忆时不注入。两个例外状态都不要墓碑：
          // - undefined（从未注入过）：零成本承诺，首回合起就不注入任何内容；
          // - null（压缩重置）：压缩已重写消息历史，旧快照不在上下文中，无需纠正。
          // 仅当曾经注入过非空快照（哈希字符串）且记忆随后被清空时，才发一条
          // 空状态快照——消息流 append-only，模型需要明确的新状态，
          // 否则旧快照在上下文中永远是最新一条。
          if (lastHash === undefined || lastHash === null) return
          snapshot = '<memory_snapshot empty="true" />'
        }

        const hash = createHash('sha1').update(snapshot).digest('hex')
        const lastHash = bridge.getLastHash()
        if (hash === lastHash) return
        bridge.setLastHash(hash)

        return {
          message: {
            customType: MEMORY_SNAPSHOT_CUSTOM_TYPE,
            content: snapshot,
            display: false
          }
        }
      })
    }
  }
}
