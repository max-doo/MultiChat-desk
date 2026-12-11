import type {
  BrowserBookmarkFolder,
  BrowserBookmarkLink,
  BrowserBookmarkNode,
  BrowserBookmarkShortcut
} from '../../../../../../shared/types/browserBookmarks'

export interface BookmarkGroup {
  id: string
  folderId: string
  title: string
  path: string[]
  links: BrowserBookmarkLink[]
  totalLinks: number
}

export interface BookmarkLinkLocation {
  link: BrowserBookmarkLink
  folder: BrowserBookmarkFolder
  folderPath: BrowserBookmarkFolder[]
}

export interface BookmarkSearchMatch {
  link: BrowserBookmarkLink
  folder: BrowserBookmarkFolder
  folderPath: BrowserBookmarkFolder[]
}

export function canonicalHttpUrl(raw: string, allowBareHost = false): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidate = allowBareHost && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? `https://${trimmed}`
    : trimmed
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

export function isBookmarkableUrl(url: string | undefined): url is string {
  return Boolean(url && canonicalHttpUrl(url))
}

export function countBookmarkLinks(nodes: BrowserBookmarkNode[]): number {
  let total = 0
  for (const node of nodes) {
    total += node.kind === 'link' ? 1 : countBookmarkLinks(node.children)
  }
  return total
}

export function findFolderPath(
  root: BrowserBookmarkFolder,
  folderId: string
): BrowserBookmarkFolder[] | null {
  if (root.id === folderId) return [root]
  for (const child of root.children) {
    if (child.kind !== 'folder') continue
    const path = findFolderPath(child, folderId)
    if (path) return [root, ...path]
  }
  return null
}

export function findLinkByUrl(
  root: BrowserBookmarkFolder,
  rawUrl: string
): BookmarkLinkLocation | null {
  const target = canonicalHttpUrl(rawUrl)
  if (!target) return null
  const visit = (
    folder: BrowserBookmarkFolder,
    folderPath: BrowserBookmarkFolder[]
  ): BookmarkLinkLocation | null => {
    for (const child of folder.children) {
      if (child.kind === 'link') {
        if (canonicalHttpUrl(child.url) === target) {
          return { link: child, folder, folderPath }
        }
        continue
      }
      const found = visit(child, [...folderPath, child])
      if (found) return found
    }
    return null
  }
  return visit(root, [root])
}

export function collectBookmarkGroups(root: BrowserBookmarkFolder): BookmarkGroup[] {
  const groups: BookmarkGroup[] = []
  const directLinks = root.children.filter(
    (node): node is BrowserBookmarkLink => node.kind === 'link'
  )
  if (directLinks.length > 0) {
    groups.push({
      id: root.id,
      folderId: root.id,
      title: root.title,
      path: [root.title],
      links: directLinks,
      totalLinks: directLinks.length
    })
  }
  const visit = (folder: BrowserBookmarkFolder, path: string[]): void => {
    const links = folder.children.filter(
      (node): node is BrowserBookmarkLink => node.kind === 'link'
    )
    if (links.length > 0) {
      groups.push({
        id: folder.id,
        folderId: folder.id,
        title: folder.title,
        path,
        links,
        totalLinks: countBookmarkLinks(folder.children)
      })
    }
    for (const child of folder.children) {
      if (child.kind === 'folder') visit(child, [...path, child.title])
    }
  }
  for (const child of root.children) {
    if (child.kind === 'folder') visit(child, [child.title])
  }
  return groups
}

export function searchBookmarks(
  root: BrowserBookmarkFolder,
  query: string,
  limit = 200
): BookmarkSearchMatch[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return []
  const matches: BookmarkSearchMatch[] = []
  const visit = (folder: BrowserBookmarkFolder, folderPath: BrowserBookmarkFolder[]): void => {
    if (matches.length >= limit) return
    for (const child of folder.children) {
      if (matches.length >= limit) return
      if (child.kind === 'link') {
        if (
          child.title.toLocaleLowerCase().includes(needle) ||
          child.url.toLocaleLowerCase().includes(needle)
        ) {
          matches.push({ link: child, folder, folderPath })
        }
        continue
      }
      visit(child, [...folderPath, child])
    }
  }
  visit(root, [root])
  return matches
}

export function findShortcutByUrl(
  shortcuts: BrowserBookmarkShortcut[],
  rawUrl: string
): BrowserBookmarkShortcut | null {
  const target = canonicalHttpUrl(rawUrl)
  if (!target) return null
  return shortcuts.find((shortcut) => canonicalHttpUrl(shortcut.url) === target) ?? null
}

export function shortcutInitial(title: string, url: string): string {
  const source = title.trim() || url.replace(/^https?:\/\/(www\.)?/i, '')
  return source.slice(0, 1).toLocaleUpperCase() || '·'
}

export function bookmarkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return url
  }
}

export function formatBookmarkDate(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(timestamp)
  } catch {
    return ''
  }
}

