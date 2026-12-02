/**
 * MCP 会话接线：按会话登记/关闭 transport，归一化内核配置，桥接 notify 诊断。
 * 设计细节见 docs/agent/agent-mcp-integration-design.md。
 */
import { join } from 'path'
import type {
  KernelLoadedMcpConfig,
  KernelMcpServerEntry,
  KernelMcpTransport,
  McpKernelBridge
} from './mcpKernelBridge'

interface SessionTransportBucket {
  transports: Set<KernelMcpTransport>
  closing: boolean
}

const sessionTransports = new Map<string, SessionTransportBucket>()

function bucketFor(sessionId: string): SessionTransportBucket {
  let bucket = sessionTransports.get(sessionId)
  if (!bucket) {
    bucket = { transports: new Set(), closing: false }
    sessionTransports.set(sessionId, bucket)
  }
  return bucket
}

/**
 * 包装内核 transport 工厂并登记到会话。closing 后新 transport 立即关闭，
 * 避免重连中迟到的连接成为孤儿进程。
 */
export function createRegisteredTransportFactory(
  bridge: McpKernelBridge,
  sessionId: string
): (entry: KernelMcpServerEntry, cwd: string, authProvider: unknown) => KernelMcpTransport {
  return (entry, cwd, authProvider) => {
    const transport = bridge.runtime.createDefaultTransport(entry, cwd, authProvider)
    const bucket = bucketFor(sessionId)
    if (bucket.closing) {
      void transport.close().catch(() => undefined)
      return transport
    }
    bucket.transports.add(transport)
    transport.onClose(() => {
      // 自然关闭（服务器退出/连接断开）后从重连登记中移除；
      // 不清理 closing 标记——关闭流程由 closeMcpTransports 全权负责。
      const current = sessionTransports.get(sessionId)
      current?.transports.delete(transport)
    })
    return transport
  }
}

/**
 * 在 session.dispose() 前关闭该会话的 transports；幂等，closing 后迟到的
 * transport 会立即关闭。pendingCloses 让 worker 级联与退出路径的
 * fire-and-forget 关闭仍被等待，避免 stdio 子进程泄漏。
 */
const pendingCloses = new Set<Promise<void>>()

export async function closeMcpTransports(sessionId: string): Promise<void> {
  const bucket = sessionTransports.get(sessionId)
  if (!bucket) return
  bucket.closing = true
  const closePromise = (async () => {
    const pending = [...bucket.transports].map((transport) =>
      transport.close().catch(() => undefined)
    )
    await Promise.all(pending)
    sessionTransports.delete(sessionId)
  })()
  pendingCloses.add(closePromise)
  try {
    await closePromise
  } finally {
    pendingCloses.delete(closePromise)
  }
}

/** 应用退出路径调用：等待所有仍在途的 close（含 fire-and-forget 发起的）。 */
export async function drainPendingMcpCloses(): Promise<void> {
  // 循环而非单次快照：等待期间可能有级联清理新登记 close。
  while (pendingCloses.size > 0) {
    await Promise.all([...pendingCloses])
  }
}
/** 诊断用：某会话当前登记的 transport 数。 */
export function countMcpTransports(sessionId: string): number {
  return sessionTransports.get(sessionId)?.transports.size ?? 0
}

/** 第一阶段开放的暴露档位；codemode 第二阶段验证后才开放。 */
const PHASE1_EXPOSURES = new Set(['direct', 'deferred', 'hidden'])

export interface NormalizedMcpConfig extends KernelLoadedMcpConfig {
  /** exposure 被归一化调整过的服务器（UI 标记"档位已调整"）。 */
  adjustedServers: string[]
}

/**
 * 自定义 loadConfig：显式使用会话 agentDir，禁读项目级可执行配置，并归一 exposure。
 * projectTrusted 必须为 false，否则工作区 .pi/mcp.json 可在会话启动时绕过审批 spawn 进程。
 * 未声明档位按 deferred；codemode 同样降级 deferred 并记入 adjustedServers。
 */
export function loadNormalizedMcpConfig(
  bridge: McpKernelBridge,
  agentDir: string,
  cwd: string
): NormalizedMcpConfig {
  const loaded = bridge.config.loadMcpConfig({ agentDir, cwd, projectTrusted: false })
  const adjustedServers: string[] = []
  const servers = loaded.servers.map((entry) => {
    const exposure = entry.config.exposure
    // toolExposure 逐工具覆盖同样按当前档位归一：手写 codemode 降级 deferred。
    let toolExposure = entry.config.toolExposure
    if (toolExposure) {
      let adjusted = false
      const normalizedEntries = Object.entries(toolExposure).map(([pattern, value]) => {
        if (!PHASE1_EXPOSURES.has(value)) {
          adjusted = true
          return [pattern, 'deferred'] as const
        }
        return [pattern, value] as const
      })
      if (adjusted) {
        toolExposure = Object.fromEntries(normalizedEntries)
        if (!adjustedServers.includes(entry.name)) adjustedServers.push(entry.name)
      }
    }
    if (!exposure) {
      return { ...entry, config: { ...entry.config, exposure: 'deferred', ...(toolExposure ? { toolExposure } : {}) } }
    }
    if (!PHASE1_EXPOSURES.has(exposure)) {
      if (!adjustedServers.includes(entry.name)) adjustedServers.push(entry.name)
      return { ...entry, config: { ...entry.config, exposure: 'deferred', ...(toolExposure ? { toolExposure } : {}) } }
    }
    if (toolExposure !== entry.config.toolExposure) {
      return { ...entry, config: { ...entry.config, toolExposure } }
    }
    return entry
  })
  // 第一阶段不激活 codemode（未注入 codemode 扩展），避免内核无谓的激活尝试。
  return { ...loaded, servers, adjustedServers, autoEnableCodemode: false }
}

export interface BridgedMcpNotification {
  /** 剥离 TUI 残留指引后的正文。 */
  message: string
  type: 'info' | 'warning' | 'error'
  /** 从文本中归并出的服务器名（无法识别时为空数组；组合警告可含多台）。 */
  serverNames: string[]
  /** 首个可归因服务器（兼容旧消费端）。 */
  serverName?: string
  sessionId?: string
  at: number
}

/** 内核 notify 文本的 TUI 残留指引（print 模式下 /mcp 退化为文本但指引无意义）。 */
const TUI_TRAILING_HINTS = [
  /\s*Run \/mcp to fix\.\s*$/i,
  /\s*Run `?\/mcp`?[^\n]*$/i
]

/**
 * 提取 notify 中可归因的服务器名；内核可能使用显式 server 名、reportProblems
 * 行首名或 `mcp__` 工具名。
 */
export function extractMcpServerNames(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(/MCP server "([A-Za-z0-9_-]+)"/gi)) {
    names.add(match[1])
  }
  for (const match of message.matchAll(/mcp__([A-Za-z0-9_]+)__/g)) {
    if (match[1]) names.add(match[1])
  }
  const lines = message.split('\n')
  for (const line of lines) {
    const hit = line.match(/^\s{1,4}([A-Za-z0-9_-]+):\s+\S/)
    if (hit) names.add(hit[1])
  }
  return [...names]
}

export function normalizeMcpNotification(
  raw: string,
  type: 'info' | 'warning' | 'error',
  sessionId?: string
): BridgedMcpNotification {
  let message = raw
  for (const pattern of TUI_TRAILING_HINTS) {
    message = message.replace(pattern, '')
  }
  message = message.trim()
  const serverNames = extractMcpServerNames(message)
  return { message, type, serverNames, serverName: serverNames[0], sessionId, at: Date.now() }
}

/** 判断一条 notify 是否来自 MCP 域（桥接只归并 MCP 相关通知，其余放过）。 */
export function isMcpNotification(raw: string): boolean {
  return /\bmcp\b|mcp__|MCP server/i.test(raw)
}

export function mcpConfigPath(agentDir: string): string {
  return join(agentDir, 'mcp.json')
}

export function mcpLogPath(agentDir: string): string {
  return join(agentDir, 'mcp.log')
}
