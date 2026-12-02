/**
 * MCP 配置与运行状态：mcp.json 只经内核 helper 读写，信任与 notify 状态留在宿主侧。
 * 连接可用性由 AgentSessionService 从活跃会话采集，本服务只负责归并视图。
 */
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import type Store from 'electron-store'
import {
  ensureMcpKernelBridge,
  type KernelMcpServerConfig,
  type McpKernelBridge
} from './mcpKernelBridge'
import {
  mcpConfigPath,
  mcpLogPath,
  type BridgedMcpNotification
} from './mcpSupport'

/** 第一阶段开放的暴露档位（UI 表单可选值；codemode 二期开放）。 */
export const MCP_PHASE1_EXPOSURES = ['direct', 'deferred', 'hidden'] as const
export type McpPhase1Exposure = (typeof MCP_PHASE1_EXPOSURES)[number]

export interface McpServerInput {
  name: string
  type: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  exposure: McpPhase1Exposure
  /** 工具级档位覆盖（通配符按内核 `*` 语义）；undefined 保留现有值，{} 清除。 */
  toolExposure?: Record<string, string>
  enabled?: boolean
  description?: string
}

export interface McpServerView {
  name: string
  type: 'stdio' | 'http'
  config: KernelMcpServerConfig
  enabled: boolean
  exposure: string
  /** loadConfig 归一化时档位被调整（如 codemode→deferred）。 */
  exposureAdjusted: boolean
  trusted: boolean
  /** 最近一次 notify 归并的失败/警示明细（首行粒度）。 */
  lastError?: string
  /** 配置错误（内核解析层）。 */
  configErrors: string[]
}

// 双下划线与 MCP 工具名分隔符冲突（mcp__<server>__<tool>），
// 会让信任查询与审批叙事按首个 __ 错切分。
const NAME_PATTERN = /^(?!.*__)[A-Za-z0-9_-]+$/
const TRUST_STORE_KEY = 'mcp_trusted_servers'
const MAX_NOTIFICATIONS_PER_SERVER = 20

/**
 * 服务器名归一化键：内核工具名把非字母数字下划线字符替换为下划线且
 * "只差 - 和 _ 的名称视为同一服务器"，信任标记按同一口径归一，
 * 否则 listServers 的 my-server 与 mcp__my_server__x 查询对不上。
 */
function normalizeServerKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_]/g, '_')
}

/**
 * loadConfig 归一化结果的接收端（buildSessionExtensions 的 loadConfig 闭包调用）。
 * 接口独立于类以便测试与替换。
 */
export interface McpConfigSnapshot {
  serverNames: string[]
  adjustedServers: string[]
  errors: string[]
}

export class McpConfigService {
  private readonly agentDir: string
  private readonly store: Store<Record<string, unknown>>
  private bridge: McpKernelBridge | null = null
  private notifications = new Map<string, BridgedMcpNotification[]>()
  private snapshot: McpConfigSnapshot = { serverNames: [], adjustedServers: [], errors: [] }
  private globalConfigErrors: string[] = []

  constructor(agentDir: string, store: Store<Record<string, unknown>>) {
    this.agentDir = agentDir
    this.store = store
  }

  public async init(): Promise<void> {
    this.bridge = await ensureMcpKernelBridge()
  }

  private requireBridge(): McpKernelBridge {
    if (!this.bridge) {
      throw new Error('McpConfigService 未初始化（init 未完成或内核桥接加载失败）')
    }
    return this.bridge
  }

  /** loadConfig 闭包回报归一化结果（每个会话 session_start 时）。 */
  public recordSnapshot(snapshot: McpConfigSnapshot): void {
    this.snapshot = snapshot
  }

  /** notify 桥接归并（逐会话 uiContext.notify 转发至此）。 */
  public recordNotification(notification: BridgedMcpNotification): void {
    const serverNames = notification.serverNames.length > 0
      ? notification.serverNames
      : notification.serverName
        ? [notification.serverName]
        : []
    if (serverNames.length === 0) return
    for (const serverName of serverNames) {
      // 与 isServerTrusted / listServers 使用同一归一键；内核工具名会把 '-' 归一成 '_'。
      const key = normalizeServerKey(serverName)
      // 重连成功是恢复信号：清除该服务器的失败记录。
      if (notification.type === 'info' && /reconnect/i.test(notification.message)) {
        this.notifications.delete(key)
        continue
      }
      const list = this.notifications.get(key) ?? []
      list.push({ ...notification, serverName })
      if (list.length > MAX_NOTIFICATIONS_PER_SERVER) {
        list.splice(0, list.length - MAX_NOTIFICATIONS_PER_SERVER)
      }
      this.notifications.set(key, list)
    }
  }

  public listServers(): McpServerView[] {
    const bridge = this.requireBridge()
    const path = mcpConfigPath(this.agentDir)
    let servers: McpServerView[] = []
    this.globalConfigErrors = []
    if (existsSync(path)) {
      // 用内核解析器获得权威结构；projectTrusted 恒 false，cwd 只影响不读取的项目层。
      const loaded = bridge.config.loadMcpConfig({ agentDir: this.agentDir, cwd: this.agentDir, projectTrusted: false })
      const attributed = new Set<string>()
      servers = loaded.servers.map((entry) => {
        const type: 'stdio' | 'http' = entry.config.url ? 'http' : 'stdio'
        const notifications = this.notifications.get(normalizeServerKey(entry.name)) ?? []
        const lastFailure = [...notifications].reverse().find((n) => n.type === 'error' || n.type === 'warning')
        const configErrors = loaded.errors.filter((err) => err.includes(`"${entry.name}"`))
        for (const err of configErrors) attributed.add(err)
        // 视图曝光档位与 loadConfig 归一化后的生效档一致（否则 codemode 手写配置
        // 显示 codemode 却实际按 deferred 运行，"已调整"标记自相矛盾）。
        const rawExposure = entry.config.exposure
        const viewExposure = !rawExposure
          ? 'deferred'
          : (MCP_PHASE1_EXPOSURES as readonly string[]).includes(rawExposure)
            ? rawExposure
            : 'deferred'
        return {
          name: entry.name,
          type,
          config: entry.config,
          enabled: entry.config.enabled !== false,
          exposure: viewExposure,
          exposureAdjusted: this.snapshot.adjustedServers.includes(entry.name),
          trusted: this.isServerTrusted(entry.name),
          lastError: lastFailure?.message,
          configErrors
        }
      })
      this.globalConfigErrors = loaded.errors.filter((err) => !attributed.has(err))
    }
    return servers
  }

  public getGlobalConfigErrors(): string[] {
    return [...this.globalConfigErrors]
  }

  public upsertServer(input: McpServerInput): { replaced: boolean } {
    this.validateServerInput(input)
    const bridge = this.requireBridge()
    const existing = this.listServers().find((server) => server.name === input.name)
    const config = this.buildServerConfig(input, existing?.enabled)
    // 内核 helper 是全量替换：未由表单管理的字段必须回抄，否则普通编辑会静默清空高级配置。
    // 表单字段以提交值为准，清空后不回抄；description 等未管理字段保留；
    // 跨类型字段不回抄，避免 HTTP/stdio 切换后仍按旧 url 连接；toolExposure 单独处理。
    const FORM_MANAGED_KEYS = new Set([
      'type', 'command', 'args', 'env', 'cwd', 'url', 'headers', 'exposure', 'enabled'
    ])
    if (existing?.config) {
      for (const key of Object.keys(existing.config) as Array<keyof KernelMcpServerConfig>) {
        if (FORM_MANAGED_KEYS.has(key)) continue
        if (!(key in config) && !(input.toolExposure !== undefined && key === 'toolExposure')) {
          Object.assign(config as Record<string, unknown>, { [key]: existing.config[key] })
        }
      }
    }
    const replaced = bridge.config.addMcpServerConfig(mcpConfigPath(this.agentDir), input.name, config)
    return { replaced }
  }

  public removeServer(name: string): void {
    if (!NAME_PATTERN.test(name)) throw new Error(`服务器名称不合法：${name}`)
    const bridge = this.requireBridge()
    bridge.config.removeMcpServerConfig(mcpConfigPath(this.agentDir), name)
    this.notifications.delete(normalizeServerKey(name))
    const trusted = this.trustedServers()
    if (trusted.delete(name)) this.persistTrusted(trusted)
  }

  public setServerEnabled(name: string, enabled: boolean): void {
    if (!NAME_PATTERN.test(name)) throw new Error(`服务器名称不合法：${name}`)
    const bridge = this.requireBridge()
    bridge.config.updateMcpServerConfig(mcpConfigPath(this.agentDir), name, { enabled })
  }

  public setServerTrusted(name: string, trusted: boolean): void {
    if (!NAME_PATTERN.test(name)) throw new Error(`服务器名称不合法：${name}`)
    const set = this.trustedServers()
    if (trusted) set.add(normalizeServerKey(name))
    else set.delete(normalizeServerKey(name))
    this.persistTrusted(set)
  }

  public isServerTrusted(name: string): boolean {
    return this.trustedServers().has(normalizeServerKey(name))
  }

  /** mcp.log 尾部（服务器自身日志的辅助查看入口，不含连接错误）。 */
  public async readLogTail(serverName?: string, maxLines = 40): Promise<string[]> {
    const path = mcpLogPath(this.agentDir)
    if (!existsSync(path)) return []
    try {
      const raw = await readFile(path, 'utf8')
      const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0)
      const scoped = serverName ? lines.filter((line) => line.includes(`[${serverName}]`)) : lines
      return scoped.slice(-maxLines)
    } catch {
      return []
    }
  }

  private trustedServers(): Set<string> {
    const raw = this.store.get(TRUST_STORE_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((item): item is string => typeof item === 'string'))
  }

  private persistTrusted(set: Set<string>): void {
    this.store.set(TRUST_STORE_KEY, [...set])
  }

  private validateServerInput(input: McpServerInput): void {
    if (!NAME_PATTERN.test(input.name)) {
      throw new Error('服务器名称只能包含字母、数字、下划线与连字符，且不能包含连续双下划线')
    }
    if (!MCP_PHASE1_EXPOSURES.includes(input.exposure)) {
      throw new Error(`当前版本不开放 ${input.exposure} 暴露档位`)
    }
    if (input.type === 'stdio') {
      if (!input.command || !input.command.trim()) {
        throw new Error('stdio 服务器必须提供 command')
      }
    } else {
      if (!input.url || !/^https?:\/\//.test(input.url)) {
        throw new Error('HTTP 服务器必须提供 http(s) URL')
      }
    }
    if (input.toolExposure !== undefined) {
      if (typeof input.toolExposure !== 'object' || input.toolExposure === null || Array.isArray(input.toolExposure)) {
        throw new Error('toolExposure 必须是对象：工具名/通配符到档位的映射')
      }
      for (const [pattern, value] of Object.entries(input.toolExposure)) {
        if (!pattern.trim()) throw new Error('toolExposure 的工具名/通配符不能为空')
        if (typeof value !== 'string' || !MCP_PHASE1_EXPOSURES.includes(value as McpPhase1Exposure)) {
          throw new Error(`toolExposure "${pattern}" 档位必须是 direct/deferred/hidden`)
        }
      }
    }
  }

  private buildServerConfig(input: McpServerInput, currentEnabled?: boolean): KernelMcpServerConfig {
    // exposure 必须显式写盘；内核默认 codemode 当前不可达。
    const base: KernelMcpServerConfig = {
      exposure: input.exposure,
      ...(input.enabled !== undefined
        ? { enabled: input.enabled }
        : currentEnabled === false
          ? { enabled: false }
          : {}),
      ...(input.description?.trim() ? { description: input.description.trim() } : {})
    }
    if (input.toolExposure !== undefined && Object.keys(input.toolExposure).length > 0) {
      base.toolExposure = { ...input.toolExposure }
    }
    if (input.type === 'stdio') {
      return {
        ...base,
        type: 'stdio',
        command: input.command!.trim(),
        ...(input.args?.length ? { args: input.args } : {}),
        ...(input.env && Object.keys(input.env).length ? { env: input.env } : {}),
        ...(input.cwd?.trim() ? { cwd: input.cwd.trim() } : {})
      }
    }
    return {
      ...base,
      type: 'streamable-http',
      url: input.url!.trim(),
      ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {})
    }
  }
}
