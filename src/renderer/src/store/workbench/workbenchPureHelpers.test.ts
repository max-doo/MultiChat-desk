import { describe, expect, it } from 'vitest'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import {
  WORKBENCH_NEW_TAB_PREFIX,
  WORKBENCH_WEB_TAB_PREFIX,
  flattenSortedFiles,
  isNewTabPath,
  isReaderBackgroundTheme,
  isVirtualTabPath,
  isWebTabPath,
  normalizeMarkdownFrontmatter,
  normalizeWorkspaceTabKey,
  orderPinnedTabs,
  relinkKey,
  sanitizePersistedTabs,
  sanitizeShowHiddenFilesMap,
  webTabIdOf,
  webTabPathOf
} from './workbenchPureHelpers'

function file(name: string, opts?: { mtime?: number; size?: number; hidden?: boolean }): WorkbenchFileNode {
  return {
    id: name,
    name,
    path: name,
    fullPath: `/repo/${name}`,
    isDirectory: false,
    category: 'markdown',
    mtime: opts?.mtime,
    size: opts?.size,
    isHiddenItem: opts?.hidden
  }
}

describe('workbenchPureHelpers', () => {
  it('round-trips virtual tab paths and validates reader themes', () => {
    const newPath = `${WORKBENCH_NEW_TAB_PREFIX}1`
    const webPath = webTabPathOf('tab-42')
    expect(webPath).toBe(`${WORKBENCH_WEB_TAB_PREFIX}tab-42`)
    expect(isNewTabPath(newPath)).toBe(true)
    expect(isWebTabPath(newPath)).toBe(false)
    expect(isWebTabPath(webPath)).toBe(true)
    expect(webTabIdOf(webPath)).toBe('tab-42')
    expect(webTabIdOf('notes/a.md')).toBe('')
    expect(isVirtualTabPath(newPath)).toBe(true)
    expect(isVirtualTabPath(webPath)).toBe(true)
    expect(isVirtualTabPath('notes/a.md')).toBe(false)

    expect(isReaderBackgroundTheme('sepia')).toBe(true)
    expect(isReaderBackgroundTheme('neon')).toBe(false)
  })

  it('normalizes legacy conversation frontmatter while leaving user notes untouched', () => {
    const plain = '---\ntags:\n  - idea\nsource_url: https://chatgpt.com/c/abc\n---\n\nhello'
    expect(normalizeMarkdownFrontmatter(plain)).toBe(plain)

    const explicitPlain = '---\nsource_kind: plain\nsource_url: https://chatgpt.com/c/abc\n---\n\nhello'
    expect(normalizeMarkdownFrontmatter(explicitPlain)).toBe(explicitPlain)

    const noFm = '# just markdown'
    expect(normalizeMarkdownFrontmatter(noFm)).toBe(noFm)
  })

  it('normalizes workspace keys and sanitizes showHiddenFiles map keeping only true entries', () => {
    expect(normalizeWorkspaceTabKey('D:\\Repo\\Notes\\\\')).toBe('d:/repo/notes')
    expect(relinkKey('D:\\Repo', 'a/b.md')).toBe('d:/repo\na/b.md')
    expect(
      sanitizeShowHiddenFilesMap({
        'D:\\RepoA\\': true,
        'D:\\RepoB': false,
        'D:\\RepoC': 'yes',
        '': true
      })
    ).toEqual({ 'd:/repoa': true })
  })

  it('partitions pinned tabs stably and sanitizes persisted workspace tabs', () => {
    expect(
      orderPinnedTabs([
        { path: 'a.md', isPinned: false, isPreview: false },
        { path: 'b.md', isPinned: true, isPreview: false },
        { path: 'c.md', isPinned: false, isPreview: true },
        { path: 'd.md', isPinned: true, isPreview: false }
      ]).map((t) => t.path)
    ).toEqual(['b.md', 'd.md', 'a.md', 'c.md'])

    const sanitized = sanitizePersistedTabs({
      ws: {
        activePath: 'a.md',
        webTabs: {
          ok: { url: 'https://example.com', title: 'OK', favicon: 'https://example.com/i.ico', zoomFactor: 1.2 },
          badProto: { url: 'javascript:alert(1)', title: 'Bad' },
          badTitle: { url: 'https://x.com', title: 123 }
        },
        tabs: [
          { path: 'a.md', isPinned: true, isPreview: true, editorMode: 'source' },
          { path: 'a.md', isPinned: false, isPreview: false }, // duplicate
          { path: webTabPathOf('ok'), isPinned: false, isPreview: false },
          { path: webTabPathOf('badProto'), isPinned: false, isPreview: false }, // filtered
          { path: webTabPathOf('missing'), isPinned: false, isPreview: false }, // filtered
          { path: '', isPinned: false, isPreview: false },
          null
        ]
      }
    })
    expect(sanitized.ws.tabs).toEqual([
      { path: 'a.md', isPinned: true, isPreview: false, editorMode: 'source' },
      { path: webTabPathOf('ok'), isPinned: false, isPreview: false }
    ])
    expect(Object.keys(sanitized.ws.webTabs ?? {})).toEqual(['ok'])
  })

  it('flattens sorted files directory-first, skips hidden items, supports name/mtime/size, and caches by reference', () => {
    const tree: WorkbenchFileNode[] = [
      file('z.md', { mtime: 10, size: 100 }),
      file('hidden.md', { hidden: true }),
      file('a2.md', { mtime: 30, size: 50 }),
      file('a10.md', { mtime: 20, size: 50 }),
      {
        id: 'dir',
        name: 'dir',
        path: 'dir',
        fullPath: '/repo/dir',
        isDirectory: true,
        category: 'other',
        children: [file('inside.md', { mtime: 5, size: 10 })]
      }
    ]

    const byNameAsc = flattenSortedFiles(tree, { key: 'name', order: 'asc' })
    expect(byNameAsc.map((n) => n.name)).toEqual(['inside.md', 'a2.md', 'a10.md', 'z.md'])
    // WeakMap cache hit returns exact same array reference
    expect(flattenSortedFiles(tree, { key: 'name', order: 'asc' })).toBe(byNameAsc)

    const byMtimeDesc = flattenSortedFiles(tree, { key: 'mtime', order: 'desc' })
    expect(byMtimeDesc.map((n) => n.name)).toEqual(['inside.md', 'a2.md', 'a10.md', 'z.md'])

    const bySizeAsc = flattenSortedFiles(tree, { key: 'size', order: 'asc' })
    expect(bySizeAsc.map((n) => n.name)).toEqual(['inside.md', 'a2.md', 'a10.md', 'z.md'])
  })
})
