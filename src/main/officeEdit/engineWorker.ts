/**
 * office engine worker（node:worker_threads）入口。
 * docx-engine 的 parse/save 重计算全部在此线程执行（impl-plan 第 2 节）：
 * parse 300-400ms / save 100-400ms 级的 CPU 占用不阻塞主线程的 IPC 与 webview 轮询。
 *
 * 会话状态：sessionId → { parsed, bytes }。parsed.internal 含不可序列化字段，
 * 必须留在本线程；主线程持有原始字节副本用于崩溃恢复。
 * 本文件经 esbuild 单独打包为 out/main/officeEngineWorker.cjs（CJS），
 * 由 electron.vite.config.ts 的 multichat:office-worker 插件产出。
 */
import { parentPort } from 'node:worker_threads'
import { parseDocx, saveDocx, computeListMarkers } from '@genoffice/docx-engine'
import {
  analyzeBlocks,
  assembleSaveBlocks,
  verifySavedDocx
} from './docxEditCore'
import type { OfficeEditModel, OfficeEditOpenResult, OfficeSequenceEntry } from '../../shared/types/officeEdit'

interface SessionState {
  parsed: Awaited<ReturnType<typeof parseDocx>>
  bytes: Uint8Array
}

const sessions = new Map<string, SessionState>()

interface WorkerRequest {
  id: number
  method: 'open' | 'save' | 'close' | 'ping'
  payload?: Record<string, unknown>
}

interface WorkerResponse {
  id: number
  ok: boolean
  data?: unknown
  error?: string
}

function post(response: WorkerResponse): void {
  parentPort?.postMessage(response)
}

function toUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) return Uint8Array.from(value as number[])
  throw new Error('invalid bytes payload')
}

async function handleOpen(payload: Record<string, unknown>): Promise<{
  editable: boolean
  reason?: string
  lockStats?: OfficeEditModel['lockStats']
  model?: OfficeEditModel
  hasEditableText?: boolean
}> {
  const sessionId = String(payload.sessionId)
  const bytes = toUint8Array(payload.bytes)

  let parsed: Awaited<ReturnType<typeof parseDocx>>
  try {
    parsed = await parseDocx(bytes)
  } catch (err) {
    return { editable: false, reason: 'parse-error', lockStats: undefined, ...( { parseError: err instanceof Error ? err.message : String(err) } as object) } as never
  }

  // L4：文档保护 / 写保护不开放编辑入口（impl-plan 4.1）
  const protection = parsed.protection
  if (protection && protection.edit && protection.edit !== 'none' && protection.enforced !== false) {
    return { editable: false, reason: 'protected' }
  }
  if (parsed.writeProtection) {
    return { editable: false, reason: 'protected' }
  }
  // altChunk 未转换的内容在编辑器中不可见，保存即丢失——L4 不开门
  const extras = parsed.extras as { altChunksNeedConverter?: number }
  if ((extras.altChunksNeedConverter ?? 0) > 0) {
    return { editable: false, reason: 'altchunk' }
  }
  // 结构完备性：body 顶层元素必须与块一一对应（含 hidden 尾块，如 w:sectPr），
  // 否则渲染层序列无法覆盖正文，保存即丢内容——L4 不开门
  const elements = (parsed.extras as { elements?: unknown[] }).elements
  const visibleBlocks = parsed.blocks.filter((block) => !block.hidden)
  if (Array.isArray(elements) && elements.length !== parsed.blocks.length) {
    return { editable: false, reason: 'structure-mismatch' }
  }

  // 列表显示标记（引擎计算，渲染层只读展示）
  const listRefs = visibleBlocks.map((block) => ({
    numId: block.list?.numId ?? null,
    ilvl: block.list?.ilvl ?? 0,
    deleted: Boolean(block.paraMarkDel)
  }))
  const markers = computeListMarkers(listRefs, parsed.numbering as never)

  // structuredClone 边界：引擎对象转纯 JSON（Map/undefined 语义在签名归一化中已免疫）
  const plainBlocks = JSON.parse(JSON.stringify(visibleBlocks)) as never[]
  const analysis = analyzeBlocks(plainBlocks, markers)

  sessions.set(sessionId, { parsed, bytes })

  const model: OfficeEditModel = {
    blocks: analysis.blocks,
    lockStats: analysis.lockStats,
    mtime: 0,
    size: bytes.byteLength
  }
  return {
    editable: true,
    lockStats: analysis.lockStats,
    model,
    hasEditableText: analysis.hasEditableText
  }
}

async function handleSave(payload: Record<string, unknown>): Promise<{
  savedBytes?: ArrayBuffer
  identicalToSource: boolean
  verify: { ok: boolean; detail: string }
  warnings: string[]
  stats: { original: number; generated: number; deleted: number; reinserted: number }
}> {
  const sessionId = String(payload.sessionId)
  const sequence = payload.sequence as OfficeSequenceEntry[]
  const session = sessions.get(sessionId)
  if (!session) throw new Error('session-lost')

  const plainBlocks = JSON.parse(JSON.stringify(session.parsed.blocks.filter((b) => !b.hidden))) as never[]
  const assembled = assembleSaveBlocks(plainBlocks, {
    workspaceRoot: '',
    sessionId,
    sequence
  })

  const savedBytes = await saveDocx(session.parsed, assembled.saveBlocks as never)
  const identicalToSource = bytesEqual(savedBytes, session.bytes)

  const verify = identicalToSource
    ? { ok: true, detail: 'identical-output (engine short-circuit)' }
    : await verifySavedDocx({
        savedBytes,
        originalBlocks: plainBlocks,
        saveBlocks: assembled.saveBlocks,
        reparse: async (bytes) => (await parseDocx(bytes)) as never
      })

  // transferable 零拷贝回传：复制到独立 buffer（saveDocx 的 Uint8Array 可能视图共享）
  const out = savedBytes.slice().buffer
  return {
    savedBytes: out,
    identicalToSource,
    verify: { ok: verify.ok, detail: verify.detail },
    warnings: assembled.warnings,
    stats: assembled.stats
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

async function handleMessage(request: WorkerRequest): Promise<OfficeEditOpenResult | unknown> {
  const payload = request.payload ?? {}
  switch (request.method) {
    case 'ping':
      return { pong: true }
    case 'open':
      return handleOpen(payload)
    case 'save':
      return handleSave(payload)
    case 'close': {
      sessions.delete(String(payload.sessionId))
      return { closed: true }
    }
    default:
      throw new Error(`unknown method: ${String(request.method)}`)
  }
}

parentPort?.on('message', (request: WorkerRequest) => {
  void handleMessage(request)
    .then((data) => {
      const response: WorkerResponse = { id: request.id, ok: true, data }
      // savedBytes 走 transferable：避免大文件结构化克隆复制
      const transfers: ArrayBuffer[] = []
      const maybeBytes = (data as { savedBytes?: ArrayBuffer } | null)?.savedBytes
      if (maybeBytes instanceof ArrayBuffer) transfers.push(maybeBytes)
      parentPort?.postMessage(response, transfers)
    })
    .catch((err) => {
      post({ id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) })
    })
})