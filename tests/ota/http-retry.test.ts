import { describe, expect, it, vi } from 'vitest'
import { UpdateHttpError, readLimitedResponseBody, withTransientCheckRetry } from '../../src/main/updater/http'

const cfg = () => ({ signal: new AbortController().signal, timeoutMs: 25, retryDelayMs: 0 })

describe('bounded update metadata retry', () => {
  it('recovers a broken first connection without exposing an error to the caller', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(new UpdateHttpError('NETWORK_ERROR', 'connection reset'))
      .mockResolvedValueOnce('metadata received')
    await expect(withTransientCheckRetry(request, cfg())).resolves.toBe('metadata received')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('gives the retry a fresh deadline after an expired request', async () => {
    const request = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockImplementationOnce((signal) => new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new UpdateHttpError('ABORTED', 'deadline')), { once: true })))
      .mockResolvedValueOnce('manifest bytes')
    await expect(withTransientCheckRetry(request, cfg())).resolves.toBe('manifest bytes')
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0][0]).not.toBe(request.mock.calls[1][0])
  })

  it('retries 503 only once and preserves the ultimate error', async () => {
    const request = vi.fn(() => readLimitedResponseBody(new Response('', { status: 503 }), 1024))
    await expect(withTransientCheckRetry(request, cfg())).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 503 })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([403, 404, 429])('does not retry HTTP %s', async (status) => {
    const request = vi.fn(() => readLimitedResponseBody(new Response('', { status }), 1024))
    await expect(withTransientCheckRetry(request, cfg())).rejects.toMatchObject({ status })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('does not retry an untrusted URL or a caller cancellation', async () => {
    const invalid = vi.fn().mockRejectedValue(new UpdateHttpError('INVALID_URL', 'wrong host'))
    await expect(withTransientCheckRetry(invalid, cfg())).rejects.toMatchObject({ code: 'INVALID_URL' })
    expect(invalid).toHaveBeenCalledTimes(1)
    const controller = new AbortController()
    const cancelled = vi.fn(async () => { controller.abort(); throw new UpdateHttpError('NETWORK_ERROR','abort') })
    await expect(withTransientCheckRetry(cancelled, { ...cfg(), signal: controller.signal })).rejects.toMatchObject({ code: 'ABORTED' })
    expect(cancelled).toHaveBeenCalledTimes(1)
  })
})
