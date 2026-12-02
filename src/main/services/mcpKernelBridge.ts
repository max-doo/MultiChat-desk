/**
 * pi 内核 MCP 内部模块桥接（深导入绕行，设计见 docs/agent/agent-mcp-integration-design.md）。
 *
 * 包 exports 不暴露内部模块，裸深导入和 createRequire.resolve 都会被拦截；这里用
 * require.resolve.paths 定位包根，再以 file:// URL 动态 import。深导入边界没有类型，
 * 因此手工收窄接口；pi 升级后必须复查内部路径与签名。
 */
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { pathToFileURL } from 'url'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

/** 内核 McpServerConfig 的最小结构（dist/core/mcp-servers.ts 形状的手工收窄）。 */
export interface KernelMcpServerConfig {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  exposure?: string
  toolExposure?: Record<string, string>
  timeout?: number
  description?: string
  auth?: { provider?: string }
  oauth?: Record<string, unknown>
}

export interface KernelMcpServerEntry {
  name: string
  config: KernelMcpServerConfig
  source: string
  scope?: 'global' | 'project' | 'extension'
  override?: string
}

export interface KernelLoadedMcpConfig {
  servers: KernelMcpServerEntry[]
  autoEnableCodemode?: boolean
  errors: string[]
  projectConfig?: string
}

/** pi-mcp McpTransport 的最小形状（dist/transports/transport.d.ts）。 */
export interface KernelMcpTransport {
  start(): Promise<void>
  send(message: unknown, options?: { signal?: AbortSignal }): Promise<void>
  close(): Promise<void>
  onMessage(listener: (message: unknown) => void): () => void
  onError(listener: (error: Error) => void): () => void
  onClose(listener: () => void): () => void
  setProtocolVersion?(version: string): void
}

interface KernelMcpConfigModule {
  loadMcpConfig(options: { agentDir: string; cwd: string; projectTrusted: boolean }): KernelLoadedMcpConfig
  updateMcpServerConfig(
    path: string,
    name: string,
    patch: { enabled?: boolean; exposure?: string },
    options?: { override?: boolean }
  ): void
  addMcpServerConfig(path: string, name: string, config: KernelMcpServerConfig): boolean
  removeMcpServerConfig(path: string, name: string): boolean
}

interface KernelMcpRuntimeModule {
  createDefaultTransport(
    entry: KernelMcpServerEntry,
    cwd: string,
    authProvider: unknown
  ): KernelMcpTransport
}

export interface McpKernelBridge {
  pkgRoot: string
  config: KernelMcpConfigModule
  runtime: KernelMcpRuntimeModule
}

let bridgePromise: Promise<McpKernelBridge> | null = null

function resolvePiPackageRoot(): string {
  // require.resolve.paths 返回 node_modules 搜索路径数组，不做 exports 校验，
  // 是 CJS 产物下唯一可用的包定位手段（createRequire.resolve 被 exports 拦死）。
  const searchPaths = require.resolve.paths('@earendil-works/pi-coding-agent') ?? []
  for (const base of searchPaths) {
    const candidate = join(base, '@earendil-works', 'pi-coding-agent', 'package.json')
    if (existsSync(candidate)) {
      return dirname(candidate)
    }
  }
  throw new Error('无法定位 @earendil-works/pi-coding-agent 包根（require.resolve.paths 探测失败）')
}

async function importKernelFile<T>(pkgRoot: string, relPath: string): Promise<T> {
  const url = pathToFileURL(join(pkgRoot, relPath)).href
  return importEsm<T>(url)
}

/**
 * 加载内核 MCP 内部模块。幂等缓存：进程内只解析一次。
 * 必须在首个会话创建前完成（buildSessionExtensions 链路中 await）。
 */
export function ensureMcpKernelBridge(): Promise<McpKernelBridge> {
  if (!bridgePromise) {
    bridgePromise = (async () => {
      const pkgRoot = resolvePiPackageRoot()
      const [config, runtime] = await Promise.all([
        importKernelFile<KernelMcpConfigModule>(pkgRoot, join('dist', 'extensions', 'mcp', 'config.js')),
        importKernelFile<KernelMcpRuntimeModule>(pkgRoot, join('dist', 'extensions', 'mcp', 'runtime.js'))
      ])
      if (typeof config.loadMcpConfig !== 'function' || typeof config.addMcpServerConfig !== 'function') {
        throw new Error('pi 内核 MCP config 模块签名漂移：loadMcpConfig/addMcpServerConfig 缺失')
      }
      if (typeof runtime.createDefaultTransport !== 'function') {
        throw new Error('pi 内核 MCP runtime 模块签名漂移：createDefaultTransport 缺失')
      }
      return { pkgRoot, config, runtime }
    })()
    bridgePromise.catch(() => {
      // 失败后允许重试（例如依赖尚未安装完成的边缘场景）。
      bridgePromise = null
    })
  }
  return bridgePromise
}

/** 测试与诊断用：读取已解析的包根，未加载返回 null。 */
export function peekPiPackageRoot(): string | null {
  try {
    return resolvePiPackageRoot()
  } catch {
    return null
  }
}
