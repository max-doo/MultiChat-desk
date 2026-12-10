import { describe, expect, it } from 'vitest'
import {
  SURFACE_KEEPALIVE_MD_BYTES_LIMIT,
  SURFACE_KEEPALIVE_MD_BLOCK_LIMIT,
  SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT,
  syncSurfaceEntries
} from '../surfaceKeepAlive'

interface FakeApi {
  category: string
  size: number
  blocks: number
  dirty?: boolean
}

function sync(
  cache: Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>,
  activeSurfacePath: string,
  entries: Record<string, FakeApi>
) {
  return syncSurfaceEntries(cache, {
    activeSurfacePath,
    openTabPaths: Object.keys(entries),
    mruTabOrder: Object.keys(entries),
    keepAliveEnabled: true,
    readFrozen: (api) => {
      const value = api as FakeApi
      return { activeFileCategory: value.category, activeFileSize: value.size, isDirty: value.dirty === true }
    },
    readMarkdownBlockCount: (api) => (api as FakeApi).blocks
  }, (filePath) => entries[filePath])
}

describe('surfaceKeepAlive markdown rollout limits', () => {
  it('keeps only one small markdown surface', () => {
    const cache = new Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>()
    const entries = {
      'a.md': { category: 'markdown', size: 120_000, blocks: 400 },
      'b.md': { category: 'markdown', size: 130_000, blocks: 500 },
      'c.md': { category: 'markdown', size: 140_000, blocks: 600 }
    }
    sync(cache, 'a.md', entries)
    const surfaces = sync(cache, 'b.md', entries)
    const hidden = surfaces.filter((surface) => surface.filePath !== 'b.md')
    expect(hidden).toHaveLength(SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT)
  })

  it('does not retain oversized or block-heavy markdown', () => {
    const cache = new Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>()
    const entries = {
      'small.md': { category: 'markdown', size: 120_000, blocks: 400 },
      'large.md': { category: 'markdown', size: SURFACE_KEEPALIVE_MD_BYTES_LIMIT + 1, blocks: 400 },
      'dense.md': { category: 'markdown', size: 120_000, blocks: SURFACE_KEEPALIVE_MD_BLOCK_LIMIT + 1 }
    }
    sync(cache, 'small.md', entries)
    sync(cache, 'large.md', entries)
    sync(cache, 'dense.md', entries)
    expect([...cache.keys()]).toEqual(['small.md', 'dense.md'])
    expect(cache.has('large.md')).toBe(false)
  })
})
