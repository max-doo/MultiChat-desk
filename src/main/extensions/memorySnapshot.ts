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
 *
 * 状态三值语义：
 * - undefined：从未注入——空记忆零成本不注入，非空注入快照。
 * - 'force'：历史被改写（压缩/rewind）后的强制重注——无论记忆内容是否与
 *   上次注入相同，下一回合必须按当前真实状态注入一次（快照或空墓碑），
 *   因为无法保证被改写后的历史里残留的快照是什么。压缩逐回合发生频次低，
 *   代价上限一条小消息，换取所有剧本下的正确性。
 * - 哈希字符串：内容寻址命中——相同不重复注入。
 */
export interface MemorySnapshotExtensionBridge {
  getLastHash: () => string | null | undefined
  setLastHash: (hash: string | null) => void
}

export const MEMORY_SNAPSHOT_FORCE_REINJECT = 'force'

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
        bridge.setLastHash(MEMORY_SNAPSHOT_FORCE_REINJECT)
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
          // 空记忆时的墓碑语义：
          // - undefined（从未注入过）：零成本承诺，不注入任何内容；
          // - 'force' 或哈希字符串：注入空状态快照——append-only 的消息流里
          //   可能残留已失效的非空旧快照（清空记忆/历史改写），模型需要明确的
          //   新状态纠正；代价一条 20 token 小消息，仅在状态翻转时发生一次。
          if (lastHash === undefined) return
          snapshot = '<memory_snapshot empty="true" />'
        }

        const hash = createHash('sha1').update(snapshot).digest('hex')
        const lastHash = bridge.getLastHash()
        if (lastHash !== MEMORY_SNAPSHOT_FORCE_REINJECT && hash === lastHash) return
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
