import { setTimeout as sleep } from 'node:timers/promises'
import type { UpdateBuildConfig } from './buildConfig'

export class UpdateHttpError extends Error {
  constructor(
    public readonly code: 'INVALID_URL' | 'REDIRECT_LIMIT' | 'HTTP_ERROR' | 'TOO_LARGE' | 'NETWORK_ERROR' | 'ABORTED' | 'TIMEOUT',
    message: string,
    public readonly status?: number
  ) {
    super(message)
    this.name = 'UpdateHttpError'
  }
}

export interface RedirectPolicy {
  allowedHosts: string[]
  protocol: 'http:' | 'https:'
}

function validateUrl(rawUrl: string, policy: RedirectPolicy): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new UpdateHttpError('INVALID_URL', '更新地址无效')
  }
  if (url.protocol !== policy.protocol) {
    throw new UpdateHttpError('INVALID_URL', '更新地址协议不受支持')
  }
  if (url.username || url.password) {
    throw new UpdateHttpError('INVALID_URL', '更新地址不得包含凭据')
  }
  if (!policy.allowedHosts.includes(url.host)) {
    throw new UpdateHttpError('INVALID_URL', '更新地址主机不受信任')
  }
  return url
}

export function assetRedirectPolicy(config: UpdateBuildConfig): RedirectPolicy {
  return {
    allowedHosts: config.allowedAssetHosts,
    protocol: config.assetProtocol
  }
}

export function apiRedirectPolicy(config: UpdateBuildConfig): RedirectPolicy {
  return {
    allowedHosts: config.allowedApiHosts,
    protocol: config.assetProtocol
  }
}

export async function fetchWithValidatedRedirects(
  initialUrl: string,
  policy: RedirectPolicy,
  options: {
    signal?: AbortSignal
    headers?: Record<string, string>
    maxRedirects?: number
    fetchImpl?: typeof fetch
  } = {}
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5
  const fetchImpl = options.fetchImpl ?? fetch
  let currentUrl = validateUrl(initialUrl, policy).href

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    let response: Response
    try {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: options.headers,
        signal: options.signal
      })
    } catch (error: unknown) {
      if (options.signal?.aborted) {
        throw new UpdateHttpError('ABORTED', '请求已取消')
      }
      if (error instanceof UpdateHttpError) throw error
      throw new UpdateHttpError('NETWORK_ERROR', '更新网络请求失败')
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new UpdateHttpError('HTTP_ERROR', '更新重定向缺少目标地址')
      }
      if (redirectCount === maxRedirects) {
        throw new UpdateHttpError('REDIRECT_LIMIT', '更新重定向次数过多')
      }
      let next: URL
      try {
        next = new URL(location, currentUrl)
      } catch {
        throw new UpdateHttpError('INVALID_URL', '更新重定向地址无效')
      }
      currentUrl = validateUrl(next.href, policy).href
      continue
    }

    return { response, finalUrl: currentUrl }
  }

  throw new UpdateHttpError('REDIRECT_LIMIT', '更新重定向次数过多')
}

export async function readLimitedResponseBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.ok) {
    throw new UpdateHttpError('HTTP_ERROR', `更新请求失败 (${response.status})`, response.status)
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new UpdateHttpError('TOO_LARGE', '更新响应超过大小限制')
  }
  if (!response.body) return Buffer.alloc(0)

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  let reading = true
  try {
    while (reading) {
      const { done, value } = await reader.read()
      if (done) {
        reading = false
        break
      }
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new UpdateHttpError('TOO_LARGE', '更新响应超过大小限制')
      }
      chunks.push(Buffer.from(value))
    }
  } catch (error: unknown) {
    if (error instanceof UpdateHttpError) throw error
    throw new UpdateHttpError('NETWORK_ERROR', '读取更新响应失败')
  }
  return Buffer.concat(chunks, total)
}

export function createTimedSignal(
  timeoutMs: number,
  parent?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController()
  let didTimeout = false
  const abortFromParent = (): void => controller.abort()
  if (parent?.aborted) {
    controller.abort()
  } else {
    parent?.addEventListener('abort', abortFromParent, { once: true })
  }
  const timer = setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', abortFromParent)
    }
  }
}


const RETRYABLE_CHECK_HTTP_STATUSES = new Set([502, 503, 504])

// Retry only small idempotent metadata GETs, never package downloads or verification.
export async function withTransientCheckRetry<T>(
  request: (signal: AbortSignal) => Promise<T>,
  options: {
    signal: AbortSignal
    timeoutMs: number
    retryDelayMs?: number
    onRetry?: (error: UpdateHttpError) => void
  }
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    if (options.signal.aborted) throw new UpdateHttpError('ABORTED', '请求已取消')
    const timed = createTimedSignal(options.timeoutMs, options.signal)
    try {
      return await request(timed.signal)
    } catch (cause: unknown) {
      if (options.signal.aborted) throw new UpdateHttpError('ABORTED', '请求已取消')
      const error = timed.timedOut()
        ? new UpdateHttpError('TIMEOUT', '更新请求超时')
        : cause
      const retryable = error instanceof UpdateHttpError &&
        (error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' ||
          (error.code === 'HTTP_ERROR' && RETRYABLE_CHECK_HTTP_STATUSES.has(error.status ?? 0)))
      if (attempt > 0 || !retryable) throw error
      options.onRetry?.(error)
    } finally {
      timed.cleanup()
    }
    try {
      await sleep(options.retryDelayMs ?? 450, undefined, { signal: options.signal })
    } catch {
      throw new UpdateHttpError('ABORTED', '请求已取消')
    }
  }
}
