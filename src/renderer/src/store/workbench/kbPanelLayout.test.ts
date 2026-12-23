import { describe, expect, it } from 'vitest'
import {
  buildKbPanelsSnapshot,
  demoteCacheEntryToSecondary,
  demotePrimaryToCache,
  findOrphanPanelIds,
  kbSecondaryExpanded,
  kbSidebarHasPanels,
  positionAsPrimary,
  promoteLatestCacheEntry,
  touchInstance,
  type KbPanelInstance,
  type KbPositionedState
} from './kbPanelLayout'

function panel(id: string, kind: KbPanelInstance['kind'], lastActiveAt: number): KbPanelInstance {
  return { id, kind, createdAt: 1, lastActiveAt }
}

describe('kbPanelLayout', () => {
  it('computes kbSidebarHasPanels and kbSecondaryExpanded', () => {
    expect(kbSidebarHasPanels({ kbPanels: {} })).toBe(false)
    expect(kbSidebarHasPanels({ kbPanels: { a: panel('a', 'ai', 1) } })).toBe(true)

    expect(kbSecondaryExpanded({ kbSecondary: { order: ['a'], activeId: 'a', open: true } }, true)).toBe(true)
    expect(kbSecondaryExpanded({ kbSecondary: { order: ['a'], activeId: 'a', open: true } }, false)).toBe(false)
    expect(kbSecondaryExpanded({ kbSecondary: { order: [], activeId: null, open: true } }, true)).toBe(false)
    expect(kbSecondaryExpanded({ kbSecondary: { order: ['a'], activeId: 'a', open: false } }, true)).toBe(false)
  })

  it('positions instance as primary uniquely without mutating source input', () => {
    const p1 = panel('p1', 'ai', 10)
    const p2 = panel('p2', 'agent', 20)
    const p3 = panel('p3', 'ai', 30)
    const source: KbPositionedState = {
      kbPrimary: { current: 'p1', cache: { ai: 'p1' } },
      kbSecondary: { order: ['p2', 'p3'], activeId: 'p3', open: true },
      kbPanels: { p1, p2, p3 }
    }
    const sourceSnapshot = JSON.stringify(source)

    const next = positionAsPrimary(source, p3)
    // Source remains untouched
    expect(JSON.stringify(source)).toBe(sourceSnapshot)
    // p3 becomes primary; old same-kind p1 demoted into secondary without disappearing
    expect(next.kbPrimary).toEqual({ current: 'p3', cache: { ai: 'p3' } })
    expect(next.kbSecondary.order).toEqual(['p2', 'p1'])
    expect(next.kbSecondary.activeId).toBe('p2')
  })

  it('preserves in-place mutation contract on demotePrimaryToCache, demoteCacheEntryToSecondary, and touchInstance', () => {
    const p1 = panel('p1', 'ai', 10)
    const p2 = panel('p2', 'ai', 20)
    const state: KbPositionedState = {
      kbPrimary: { current: 'p2', cache: { ai: 'p1' } },
      kbSecondary: { order: [], activeId: null, open: true },
      kbPanels: { p1, p2 }
    }

    // demoteCacheEntryToSecondary mutates state in place
    demoteCacheEntryToSecondary(state, 'ai', 'p2')
    expect(state.kbPrimary.cache.ai).toBeUndefined()
    expect(state.kbSecondary.order).toEqual(['p1'])
    expect(state.kbSecondary.activeId).toBe('p1')

    // demotePrimaryToCache both mutates state in place AND returns it
    const returned = demotePrimaryToCache(state)
    expect(returned).toBe(state)
    expect(state.kbPrimary).toEqual({ current: null, cache: { ai: 'p2' } })

    // touchInstance mutates state.kbPanels in place using injected now()
    touchInstance(state, 'p2', () => 999)
    expect(state.kbPanels.p2.lastActiveAt).toBe(999)
    expect(p2.lastActiveAt).toBe(20) // original panel instance object itself is copied
  })

  it('promotes the latest active cache entry when primary is empty', () => {
    const panels = {
      a: panel('a', 'ai', 10),
      b: panel('b', 'browser', 50),
      c: panel('c', 'mindmap', 30)
    }
    expect(promoteLatestCacheEntry({ current: null, cache: { ai: 'a', browser: 'b', mindmap: 'c' } }, panels)).toEqual({
      current: 'b',
      cache: { ai: 'a', browser: 'b', mindmap: 'c' }
    })
    expect(promoteLatestCacheEntry({ current: 'a', cache: { browser: 'b' } }, panels).current).toBe('a')
  })

  it('detects orphan panels not reachable from primary or secondary', () => {
    const panels = {
      cur: panel('cur', 'ai', 1),
      cached: panel('cached', 'browser', 2),
      sec: panel('sec', 'terminal', 3),
      orphan: panel('orphan', 'mindmap', 4)
    }
    expect(
      findOrphanPanelIds(
        { current: 'cur', cache: { browser: 'cached' } },
        { order: ['sec'], activeId: 'sec', open: true },
        panels
      )
    ).toEqual(['orphan'])
  })

  it('builds persistence snapshot stripping openerTabId and restoring open:true on auto-collapse', () => {
    const snap = buildKbPanelsSnapshot({
      sidebarOpen: true,
      kbPanels: {},
      kbPrimary: { current: null, cache: {} },
      kbPrimaryWidth: 420,
      kbSecondary: { order: ['b1'], activeId: 'b1', open: false },
      secondaryAutoCollapsed: true,
      panelBrowser: {
        b1: {
          activeTabId: 't1',
          tabs: [
            { id: 't1', url: 'https://example.com', title: 'Ex', openerTabId: 't0' },
            { id: 't2', url: 'https://b.example', title: 'B' }
          ]
        }
      },
      panelTerminal: {}
    })
    expect(snap.secondary.open).toBe(true)
    expect('panelBrowser' in snap).toBe(false)
    expect(snap.browser.b1.tabs[0]).not.toHaveProperty('openerTabId')
    expect(snap.browser.b1.tabs[1].url).toBe('https://b.example')
  })
})
