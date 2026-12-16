import { open, rm, type FileHandle } from 'fs/promises'
import type { UpdateBuildConfig } from './buildConfig'
import { hashFileSha512 } from './fileHash'
import {
  UpdateHttpError,
  assetRedirectPolicy,
  fetchWithValidatedRedirects
} from './http'

export type DownloadFailureCode = 'DOWNLOAD_FAILED' | 'NO_SPACE' | 'HASH_MISMATCH' | 'MISSING_ASSET'

export type DownloadResult =
  | { ok: true; size: number; sha512: string }
  | { ok: false; code: DownloadFailureCode; reason: string }

export interface DownloadRequest {
  url: string
  destinationPath: string
  expectedSize: number
  expectedSha512: string
  config: UpdateBuildConfig
  signal?: AbortSignal
  idleTimeoutMs?: number
  onProgress?: (received: number, total: number) => void
  fetchImpl?: typeof fetch
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset)
    if (bytesWritten <= 0) throw new Error('WRITE_STALLED')
    offset += bytesWritten
  }
}

export async function downloadVerifiedPackage(request: DownloadRequest): Promise<DownloadResult> {
  const idleTimeoutMs = request.idleTimeoutMs ?? 30_000
  const controller = new AbortController()
  let idleTimedOut = false
  let idleTimer: NodeJS.Timeout | null = null
  let handle: FileHandle | null = null

  const abortFromCaller = (): void => controller.abort()
  if (request.signal?.aborted) controller.abort()
  else request.signal?.addEventListener('abort', abortFromCaller, { once: true })

  const armIdleTimer = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      controller.abort()
    }, idleTimeoutMs)
  }

  const cleanup = async (): Promise<void> => {
    if (idleTimer) clearTimeout(idleTimer)
    request.signal?.removeEventListener('abort', abortFromCaller)
    if (handle) {
      await handle.close().catch(() => undefined)
      handle = null
    }
    await rm(request.destinationPath, { force: true }).catch(() => undefined)
  }

  try {
    armIdleTimer()
    const { response } = await fetchWithValidatedRedirects(
      request.url,
      assetRedirectPolicy(request.config),
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': 'MultiDeck'
        },
        fetchImpl: request.fetchImpl
      }
    )

    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined)
      await cleanup()
      return { ok: false, code: 'MISSING_ASSET', reason: '更新包不存在' }
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      await cleanup()
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: `下载失败 (${response.status})` }
    }
    const rawContentLength = response.headers.get('content-length')
    if (rawContentLength !== null) {
      const contentLength = Number(rawContentLength)
      if (!Number.isFinite(contentLength) || contentLength !== request.expectedSize) {
        await response.body?.cancel().catch(() => undefined)
        await cleanup()
        return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包大小与清单不符' }
      }
    }
    if (!response.body) {
      await cleanup()
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包响应为空' }
    }

    try {
      handle = await open(request.destinationPath, 'wx')
    } catch (error: unknown) {
      await cleanup()
      return errorCode(error) === 'ENOSPC'
        ? { ok: false, code: 'NO_SPACE', reason: '磁盘空间不足' }
        : { ok: false, code: 'DOWNLOAD_FAILED', reason: '无法创建更新缓存文件' }
    }

    const reader = response.body.getReader()
    let received = 0
    let reading = true
    try {
      while (reading) {
        const { done, value } = await reader.read()
        if (done) {
          reading = false
          break
        }
        if (!value || value.byteLength === 0) continue
        armIdleTimer()
        received += value.byteLength
        if (received > request.expectedSize) {
          await reader.cancel().catch(() => undefined)
          await cleanup()
          return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包超过清单声明大小' }
        }
        await writeAll(handle, value)
        request.onProgress?.(received, request.expectedSize)
      }
    } catch (error: unknown) {
      await reader.cancel().catch(() => undefined)
      await cleanup()
      if (idleTimedOut) {
        return { ok: false, code: 'DOWNLOAD_FAILED', reason: '下载超时，请重试' }
      }
      const code = errorCode(error)
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        return { ok: false, code: 'NO_SPACE', reason: '磁盘空间不足' }
      }
      if (error instanceof UpdateHttpError) {
        return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包下载失败' }
      }
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '写入更新缓存失败' }
    }

    try {
      await handle.sync()
      await handle.close()
      handle = null
    } catch (error: unknown) {
      const code = errorCode(error)
      await cleanup()
      return code === 'ENOSPC' || code === 'EDQUOT'
        ? { ok: false, code: 'NO_SPACE', reason: '磁盘空间不足' }
        : { ok: false, code: 'DOWNLOAD_FAILED', reason: '保存更新缓存失败' }
    }
    if (idleTimer) clearTimeout(idleTimer)

    if (received !== request.expectedSize) {
      await cleanup()
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包下载不完整' }
    }

    const verified = await hashFileSha512(request.destinationPath)
    if (verified.size !== request.expectedSize || verified.sha512 !== request.expectedSha512) {
      await cleanup()
      return { ok: false, code: 'HASH_MISMATCH', reason: '更新包摘要不匹配' }
    }

    request.signal?.removeEventListener('abort', abortFromCaller)
    return { ok: true, size: verified.size, sha512: verified.sha512 }
  } catch (error: unknown) {
    await cleanup()
    if (idleTimedOut) {
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '下载超时，请重试' }
    }
    if (request.signal?.aborted) {
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '下载已取消' }
    }
    if (error instanceof UpdateHttpError && error.code === 'INVALID_URL') {
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新地址不受信任' }
    }
    return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新包下载失败' }
  }
}
