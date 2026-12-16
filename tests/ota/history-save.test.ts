import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadHistory(historyUpdate: ReturnType<typeof vi.fn>) {
  vi.resetModules()
  vi.stubGlobal('window', { api: { historyUpdate } })
  return (await import('../../src/renderer/src/store/appStore')).useAppStore.getState()
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('OTA history save gate', () => {
  it('allows updating when a transient first write failure succeeds on retry', async () => {
    const historyUpdate = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'temporary failure' })
      .mockResolvedValueOnce({ success: true })
    const history = await loadHistory(historyUpdate)
    const write = history.updateHistory('active', { title: 'work in progress' })
    await expect(history.flushAllHistoryMonitoring({ requireSaved: true })).resolves.toBeUndefined()
    await write
    expect(historyUpdate).toHaveBeenCalledTimes(2)
  })

  it('does not let a later successful write hide an earlier discarded write', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const historyUpdate = vi.fn(async (_type, id: string) => (
      id === 'failed' ? { success: false, error: 'disk refused write' } : { success: true }
    ))
    const history = await loadHistory(historyUpdate)
    const writes = [
      history.updateHistory('failed', { title: 'unsaved' }),
      history.updateHistory('ok', { title: 'saved' })
    ]
    await expect(history.flushAllHistoryMonitoring({ requireSaved: true })).rejects.toThrow()
    await Promise.all(writes)
    expect(historyUpdate.mock.calls.map((call) => call[1])).toEqual(['failed', 'failed', 'ok'])
    await expect(history.flushAllHistoryMonitoring({ requireSaved: true })).rejects.toThrow()
    await expect(history.flushAllHistoryMonitoring()).resolves.toBeUndefined()
  })
})
