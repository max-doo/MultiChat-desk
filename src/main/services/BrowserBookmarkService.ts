import { createHash, randomUUID } from 'crypto'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, extname, join, normalize } from 'path'
import {
  BROWSER_BOOKMARKS_IMPORT_ROOT_ID,
  BROWSER_BOOKMARKS_MANUAL_ROOT_ID,
  type BrowserBookmarkAddLinkInput,
  type BrowserBookmarkAddShortcutInput,
  type BrowserBookmarkBrowser,
  type BrowserBookmarkCreateFolderInput,
  type BrowserBookmarkFolder,
  type BrowserBookmarkImportResult,
  type BrowserBookmarkLink,
  type BrowserBookmarkMutationResult,
  type BrowserBookmarkNode,
  type BrowserBookmarkRenameInput,
  type BrowserBookmarksDocument,
  type BrowserBookmarkShortcut,
  type BrowserBookmarkSource
} from '../../shared/types/browserBookmarks'

const DOCUMENT_VERSION = 1
const MAX_BOOKMARK_FILE_BYTES = 20 * 1024 * 1024
const MAX_IMPORT_NODES = 20000
const MAX_IMPORT_DEPTH = 64
const MAX_TITLE_LENGTH = 512
const MAX_FAVICON_LENGTH = 128 * 1024
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

interface ChromiumBrowserRoot {
  browser: BrowserBookmarkBrowser
  browserLabel: string
  rootPath: string
}

interface DiscoveredSource {
  sourceId: string
  filePath: string
  browser: BrowserBookmarkBrowser
  browserLabel: string
  profileName: string
}

interface ParsedImport {
  roots: BrowserBookmarkFolder[]
  imported: number
  skipped: number
}

interface MinimalElement {
  tagName: string
  textContent: string | null
  children: ArrayLike<MinimalElement>
  nextElementSibling: MinimalElement | null
  getAttribute: (name: string) => string | null
}

interface MinimalDocument {
  querySelector: (selector: string) => MinimalElement | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function titleOf(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return (trimmed || fallback).slice(0, MAX_TITLE_LENGTH)
}

function normalizeHttpUrl(raw: unknown, allowBareHost = false): string | null {
  if (typeof raw !== 'string') return null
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

function normalizeFavicon(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_FAVICON_LENGTH) return undefined
  if (/^data:image\//i.test(trimmed)) return trimmed
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

function hashSourceKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function now(): number {
  return Date.now()
}

function createLink(title: string, url: string, favicon?: string): BrowserBookmarkLink {
  return {
    kind: 'link',
    id: `bookmark-${randomUUID()}`,
    title,
    url,
    ...(favicon ? { favicon } : {}),
    createdAt: now()
  }
}

function createFolder(title: string, children: BrowserBookmarkNode[] = []): BrowserBookmarkFolder {
  return {
    kind: 'folder',
    id: `bookmark-folder-${randomUUID()}`,
    title,
    createdAt: now(),
    children
  }
}

function createDefaultDocument(): BrowserBookmarksDocument {
  return {
    version: DOCUMENT_VERSION,
    root: {
      kind: 'folder',
      id: 'bookmarks-root',
      title: '书签',
      createdAt: now(),
      children: [
        {
          kind: 'folder',
          id: BROWSER_BOOKMARKS_MANUAL_ROOT_ID,
          title: '我的书签',
          createdAt: now(),
          children: []
        },
        {
          kind: 'folder',
          id: BROWSER_BOOKMARKS_IMPORT_ROOT_ID,
          title: '导入',
          createdAt: now(),
          children: []
        }
      ]
    },
    shortcuts: [],
    updatedAt: now()
  }
}

function countLinks(nodes: BrowserBookmarkNode[]): number {
  let total = 0
  for (const node of nodes) {
    if (node.kind === 'link') total += 1
    else total += countLinks(node.children)
  }
  return total
}

function findFolder(folder: BrowserBookmarkFolder, id: string): BrowserBookmarkFolder | null {
  if (folder.id === id) return folder
  for (const child of folder.children) {
    if (child.kind !== 'folder') continue
    const found = findFolder(child, id)
    if (found) return found
  }
  return null
}

function findLinkByUrl(folder: BrowserBookmarkFolder, url: string): BrowserBookmarkLink | null {
  for (const child of folder.children) {
    if (child.kind === 'link') {
      if (child.url === url) return child
      continue
    }
    const found = findLinkByUrl(child, url)
    if (found) return found
  }
  return null
}

function findNode(
  folder: BrowserBookmarkFolder,
  id: string
): { node: BrowserBookmarkNode; parent: BrowserBookmarkFolder } | null {
  for (const child of folder.children) {
    if (child.id === id) return { node: child, parent: folder }
    if (child.kind === 'folder') {
      const found = findNode(child, id)
      if (found) return found
    }
  }
  return null
}

function sanitizeImportMeta(value: unknown): BrowserBookmarkFolder['importMeta'] | undefined {
  if (!isRecord(value)) return undefined
  const browser = value.browser
  if (browser !== 'chrome' && browser !== 'edge' && browser !== 'html') return undefined
  if (typeof value.sourceKey !== 'string' || !value.sourceKey) return undefined
  if (typeof value.label !== 'string' || !value.label) return undefined
  return {
    sourceKey: value.sourceKey,
    browser,
    label: value.label.slice(0, MAX_TITLE_LENGTH),
    importedAt: typeof value.importedAt === 'number' ? value.importedAt : now()
  }
}

function normalizePersistedNode(value: unknown): BrowserBookmarkNode | null {
  if (!isRecord(value)) return null
  if (value.kind === 'link') {
    const url = normalizeHttpUrl(value.url)
    if (!url) return null
    const favicon = normalizeFavicon(value.favicon)
    return {
      kind: 'link',
      id: typeof value.id === 'string' && value.id ? value.id : `bookmark-${randomUUID()}`,
      title: titleOf(value.title, hostOfUrl(url)),
      url,
      ...(favicon ? { favicon } : {}),
      createdAt: typeof value.createdAt === 'number' ? value.createdAt : now()
    }
  }
  if (value.kind === 'folder') {
    const rawChildren = Array.isArray(value.children) ? value.children : []
    const children = rawChildren
      .map(normalizePersistedNode)
      .filter((node): node is BrowserBookmarkNode => Boolean(node))
    const importMeta = sanitizeImportMeta(value.importMeta)
    return {
      kind: 'folder',
      id: typeof value.id === 'string' && value.id ? value.id : `bookmark-folder-${randomUUID()}`,
      title: titleOf(value.title, '未命名文件夹'),
      createdAt: typeof value.createdAt === 'number' ? value.createdAt : now(),
      children,
      ...(importMeta ? { importMeta } : {})
    }
  }
  return null
}

function normalizePersistedDocument(value: unknown): BrowserBookmarksDocument {
  if (!isRecord(value) || value.version !== DOCUMENT_VERSION || !isRecord(value.root)) {
    throw new Error('书签数据格式不受支持')
  }
  const root = normalizePersistedNode(value.root)
  if (!root || root.kind !== 'folder') {
    throw new Error('书签数据根节点无效')
  }
  if (!findFolder(root, BROWSER_BOOKMARKS_MANUAL_ROOT_ID)) {
    root.children.unshift(createFolder('我的书签'))
    const manual = root.children.find(
      (node) => node.kind === 'folder' && node.title === '我的书签'
    )
    if (manual?.kind === 'folder') manual.id = BROWSER_BOOKMARKS_MANUAL_ROOT_ID
  }
  if (!findFolder(root, BROWSER_BOOKMARKS_IMPORT_ROOT_ID)) {
    const imported = createFolder('导入')
    imported.id = BROWSER_BOOKMARKS_IMPORT_ROOT_ID
    root.children.push(imported)
  }
  const shortcuts = Array.isArray(value.shortcuts)
    ? value.shortcuts
        .map((entry): BrowserBookmarkShortcut | null => {
          if (!isRecord(entry)) return null
          const url = normalizeHttpUrl(entry.url)
          if (!url) return null
          const favicon = normalizeFavicon(entry.favicon)
          return {
            id: typeof entry.id === 'string' && entry.id ? entry.id : `shortcut-${randomUUID()}`,
            title: titleOf(entry.title, hostOfUrl(url)),
            url,
            ...(favicon ? { favicon } : {}),
            createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : now()
          }
        })
        .filter((entry): entry is BrowserBookmarkShortcut => Boolean(entry))
    : []
  return {
    version: DOCUMENT_VERSION,
    root,
    shortcuts,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : now()
  }
}

function browserRoots(): ChromiumBrowserRoot[] {
  const roots: ChromiumBrowserRoot[] = []
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    roots.push(
      {
        browser: 'chrome',
        browserLabel: 'Chrome',
        rootPath: join(localAppData, 'Google', 'Chrome', 'User Data')
      },
      {
        browser: 'edge',
        browserLabel: 'Edge',
        rootPath: join(localAppData, 'Microsoft', 'Edge', 'User Data')
      }
    )
    return roots
  }
  if (process.platform === 'darwin') {
    const appSupport = join(homedir(), 'Library', 'Application Support')
    roots.push(
      {
        browser: 'chrome',
        browserLabel: 'Chrome',
        rootPath: join(appSupport, 'Google', 'Chrome')
      },
      {
        browser: 'edge',
        browserLabel: 'Edge',
        rootPath: join(appSupport, 'Microsoft Edge')
      }
    )
    return roots
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  roots.push(
    {
      browser: 'chrome',
      browserLabel: 'Chrome',
      rootPath: join(configHome, 'google-chrome')
    },
    {
      browser: 'edge',
      browserLabel: 'Edge',
      rootPath: join(configHome, 'microsoft-edge')
    }
  )
  return roots
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export class BrowserBookmarkService {
  private readonly filePath: string
  private document: BrowserBookmarksDocument | null = null
  private readonly sourceCache = new Map<string, DiscoveredSource>()
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(dataRoot: string) {
    this.filePath = join(dataRoot, 'browser', 'bookmarks.json')
  }

  public async init(): Promise<void> {
    if (this.document) return
    await mkdir(dirname(this.filePath), { recursive: true })
    try {
      const raw = await readFile(this.filePath, 'utf8')
      this.document = normalizePersistedDocument(JSON.parse(raw))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        this.document = createDefaultDocument()
        return
      }
      const corruptPath = `${this.filePath}.corrupt-${Date.now()}`
      try {
        await rename(this.filePath, corruptPath)
      } catch {
        throw new Error(`书签数据读取失败：${error instanceof Error ? error.message : String(error)}`)
      }
      this.document = createDefaultDocument()
      await this.persist(this.document)
    }
  }

  public getDocument(): BrowserBookmarksDocument {
    return structuredClone(this.requireDocument())
  }

  public addLink(input: BrowserBookmarkAddLinkInput): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      const url = normalizeHttpUrl(input.url)
      if (!url) throw new Error('只能收藏 http 或 https 网址')
      const favicon = normalizeFavicon(input.favicon)
      const existing = findLinkByUrl(document.root, url)
      if (existing) {
        if (favicon && existing.favicon !== favicon) {
          existing.favicon = favicon
          return this.commitMutation(document, { changedId: existing.id, created: false })
        }
        return {
          document: structuredClone(document),
          changedId: existing.id,
          created: false
        }
      }
      const target =
        (input.folderId ? findFolder(document.root, input.folderId) : null) ||
        findFolder(document.root, BROWSER_BOOKMARKS_MANUAL_ROOT_ID)
      if (!target) throw new Error('未找到书签目标文件夹')
      const link = createLink(titleOf(input.title, hostOfUrl(url)), url, favicon)
      target.children.push(link)
      return this.commitMutation(document, { changedId: link.id, created: true })
    })
  }

  public createFolder(
    input: BrowserBookmarkCreateFolderInput
  ): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      const title = titleOf(input.title, '')
      if (!title) throw new Error('文件夹名称不能为空')
      const parent =
        (input.parentId ? findFolder(document.root, input.parentId) : null) ||
        findFolder(document.root, BROWSER_BOOKMARKS_MANUAL_ROOT_ID)
      if (!parent) throw new Error('未找到父文件夹')
      const folder = createFolder(title)
      parent.children.unshift(folder)
      return this.commitMutation(document, { changedId: folder.id, created: true })
    })
  }

  public renameNode(input: BrowserBookmarkRenameInput): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      const title = titleOf(input.title, '')
      if (!title) throw new Error('名称不能为空')
      if (
        input.id === document.root.id ||
        input.id === BROWSER_BOOKMARKS_MANUAL_ROOT_ID ||
        input.id === BROWSER_BOOKMARKS_IMPORT_ROOT_ID
      ) {
        throw new Error('系统书签文件夹不能重命名')
      }
      const found = findNode(document.root, input.id)
      if (!found) throw new Error('书签不存在')
      found.node.title = title
      return this.commitMutation(document, { changedId: input.id })
    })
  }

  public removeNode(id: string): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      if (
        id === document.root.id ||
        id === BROWSER_BOOKMARKS_MANUAL_ROOT_ID ||
        id === BROWSER_BOOKMARKS_IMPORT_ROOT_ID
      ) {
        throw new Error('系统书签文件夹不能删除')
      }
      const found = findNode(document.root, id)
      if (!found) throw new Error('书签不存在')
      found.parent.children = found.parent.children.filter((node) => node.id !== id)
      return this.commitMutation(document)
    })
  }

  public addShortcut(
    input: BrowserBookmarkAddShortcutInput
  ): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      const url = normalizeHttpUrl(input.url, true)
      if (!url) throw new Error('只能添加 http 或 https 网址')
      const favicon = normalizeFavicon(input.favicon)
      const existing = document.shortcuts.find((shortcut) => shortcut.url === url)
      if (existing) {
        if (favicon && existing.favicon !== favicon) {
          existing.favicon = favicon
          return this.commitMutation(document, { changedId: existing.id, created: false })
        }
        return {
          document: structuredClone(document),
          changedId: existing.id,
          created: false
        }
      }
      const shortcut: BrowserBookmarkShortcut = {
        id: `shortcut-${randomUUID()}`,
        title: titleOf(input.title, hostOfUrl(url)),
        url,
        ...(favicon ? { favicon } : {}),
        createdAt: now()
      }
      document.shortcuts.unshift(shortcut)
      return this.commitMutation(document, { changedId: shortcut.id, created: true })
    })
  }

  public removeShortcut(id: string): Promise<BrowserBookmarkMutationResult> {
    return this.enqueueMutation(async () => {
      const document = this.requireDocument()
      document.shortcuts = document.shortcuts.filter((shortcut) => shortcut.id !== id)
      return this.commitMutation(document)
    })
  }

  public async discoverSources(): Promise<BrowserBookmarkSource[]> {
    this.sourceCache.clear()
    const results: BrowserBookmarkSource[] = []
    for (const browserRoot of browserRoots()) {
      if (!(await pathExists(browserRoot.rootPath))) continue
      const profiles = await this.listProfiles(browserRoot.rootPath)
      for (const profile of profiles) {
        const filePath = join(browserRoot.rootPath, profile.key, 'Bookmarks')
        if (!(await pathExists(filePath))) continue
        try {
          const parsed = await this.parseChromiumFile(filePath)
          if (parsed.imported === 0 && countLinks(parsed.roots) === 0) continue
          const fileStat = await stat(filePath)
          const sourceId = `bookmark-source-${randomUUID()}`
          this.sourceCache.set(sourceId, {
            sourceId,
            filePath,
            browser: browserRoot.browser,
            browserLabel: browserRoot.browserLabel,
            profileName: profile.name
          })
          results.push({
            sourceId,
            browser: browserRoot.browser,
            browserLabel: browserRoot.browserLabel,
            profileName: profile.name,
            count: parsed.imported,
            modifiedAt: fileStat.mtimeMs
          })
        } catch {
          // 浏览器正在写入或单个 Profile 文件损坏时不阻塞其他来源。
        }
      }
    }
    return results.sort((a, b) =>
      a.browser === b.browser
        ? a.profileName.localeCompare(b.profileName, 'zh-CN')
        : a.browser.localeCompare(b.browser)
    )
  }

  public async importSource(sourceId: string): Promise<BrowserBookmarkImportResult> {
    return this.enqueueMutation(async () => {
      const source = this.sourceCache.get(sourceId)
      if (!source) throw new Error('浏览器书签来源已失效，请重新检测')
      const parsed = await this.parseChromiumFile(source.filePath)
      if (parsed.imported === 0) throw new Error('该 Profile 中没有可导入的书签')
      const sourceKey = hashSourceKey(
        `${source.browser}:${normalize(source.filePath).toLowerCase()}`
      )
      const label = `${source.browserLabel} · ${source.profileName}`
      const document = this.requireDocument()
      const replaced = this.replaceImportedSource(
        document,
        sourceKey,
        label,
        source.browser,
        parsed.roots
      )
      document.updatedAt = now()
      await this.persist(document)
      return {
        document: structuredClone(document),
        sourceLabel: label,
        imported: parsed.imported,
        skipped: parsed.skipped,
        replaced
      }
    })
  }

  public async importHtml(filePath: string): Promise<BrowserBookmarkImportResult> {
    return this.enqueueMutation(async () => {
      if (!/\.(html?|htm)$/i.test(filePath)) {
        throw new Error('请选择 HTML 书签文件')
      }
      const parsed = await this.parseNetscapeHtml(filePath)
      if (parsed.imported === 0) throw new Error('HTML 文件中没有可导入的书签')
      const sourceKey = hashSourceKey(`html:${normalize(filePath).toLowerCase()}`)
      const label = `HTML · ${basename(filePath, extname(filePath))}`
      const document = this.requireDocument()
      const replaced = this.replaceImportedSource(
        document,
        sourceKey,
        label,
        'html',
        parsed.roots
      )
      document.updatedAt = now()
      await this.persist(document)
      return {
        document: structuredClone(document),
        sourceLabel: label,
        imported: parsed.imported,
        skipped: parsed.skipped,
        replaced
      }
    })
  }

  private requireDocument(): BrowserBookmarksDocument {
    if (!this.document) throw new Error('书签服务尚未初始化')
    return this.document
  }

  private enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(task, task)
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async commitMutation(
    document: BrowserBookmarksDocument,
    result: Omit<BrowserBookmarkMutationResult, 'document'> = {}
  ): Promise<BrowserBookmarkMutationResult> {
    const before = structuredClone(document)
    document.updatedAt = now()
    try {
      await this.persist(document)
      return { document: structuredClone(document), ...result }
    } catch (error) {
      this.document = before
      throw error
    }
  }

  private async persist(document: BrowserBookmarksDocument): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(document, null, 2), 'utf8')
    await rename(temporary, this.filePath)
  }

  private async listProfiles(
    rootPath: string
  ): Promise<Array<{ key: string; name: string }>> {
    const profiles: Array<{ key: string; name: string }> = []
    try {
      const raw = await readFile(join(rootPath, 'Local State'), 'utf8')
      const localState = JSON.parse(raw) as Record<string, unknown>
      const profile = isRecord(localState.profile) ? localState.profile : null
      const infoCache = profile && isRecord(profile.info_cache) ? profile.info_cache : null
      if (infoCache) {
        for (const [key, value] of Object.entries(infoCache)) {
          if (!this.isImportableProfile(key) || !isRecord(value)) continue
          profiles.push({ key, name: titleOf(value.name, key) })
        }
      }
    } catch {
      // Local State 缺失或损坏时回退扫描 Profile 目录。
    }
    if (profiles.length > 0) return profiles
    try {
      const entries = await readdir(rootPath, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || !this.isImportableProfile(entry.name)) continue
        if (!(await pathExists(join(rootPath, entry.name, 'Bookmarks')))) continue
        profiles.push({ key: entry.name, name: entry.name })
      }
    } catch {
      // 浏览器未安装或无权限：返回空列表。
    }
    return profiles
  }

  private isImportableProfile(profileKey: string): boolean {
    return (
      profileKey !== 'Guest Profile' &&
      profileKey !== 'System Profile' &&
      !profileKey.startsWith('System') &&
      !profileKey.startsWith('.')
    )
  }

  private async parseChromiumFile(filePath: string): Promise<ParsedImport> {
    const fileStat = await stat(filePath)
    if (fileStat.size > MAX_BOOKMARK_FILE_BYTES) {
      throw new Error('Bookmarks 文件过大，已停止导入')
    }
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    if (raw.version !== DOCUMENT_VERSION || !isRecord(raw.roots)) {
      throw new Error('浏览器书签文件版本不受支持')
    }
    const roots = raw.roots
    let imported = 0
    let skipped = 0
    let seen = 0
    const parsedRoots: BrowserBookmarkFolder[] = []
    const rootDefinitions: Array<{ key: string; title: string }> = [
      { key: 'bookmark_bar', title: '书签栏' },
      { key: 'other', title: '其他书签' },
      { key: 'synced', title: '移动设备书签' }
    ]
    for (const definition of rootDefinitions) {
      const rawRoot = roots[definition.key]
      if (!isRecord(rawRoot) || rawRoot.type !== 'folder') continue
      const children = this.parseChromiumChildren(rawRoot.children, (count) => {
        seen += count
        if (seen > MAX_IMPORT_NODES) throw new Error('书签数量超过导入上限')
      })
      imported += this.countInNodes(children)
      skipped += this.countSkippedChildren(rawRoot.children)
      if (children.length > 0) {
        const folder = createFolder(definition.title, children)
        parsedRoots.push(folder)
      }
    }
    return { roots: parsedRoots, imported, skipped }
  }

  private parseChromiumChildren(
    rawChildren: unknown,
    noteSeen: (count: number) => void,
    depth = 0
  ): BrowserBookmarkNode[] {
    if (!Array.isArray(rawChildren)) return []
    if (depth > MAX_IMPORT_DEPTH) throw new Error('书签文件夹层级过深')
    const nodes: BrowserBookmarkNode[] = []
    for (const rawChild of rawChildren) {
      if (!isRecord(rawChild)) continue
      noteSeen(1)
      if (rawChild.type === 'url') {
        const url = normalizeHttpUrl(rawChild.url)
        if (!url) continue
        nodes.push(createLink(titleOf(rawChild.name, hostOfUrl(url)), url))
        continue
      }
      if (rawChild.type !== 'folder') continue
      const children = this.parseChromiumChildren(rawChild.children, noteSeen, depth + 1)
      if (children.length === 0) continue
      nodes.push(createFolder(titleOf(rawChild.name, '未命名文件夹'), children))
    }
    return nodes
  }

  private countSkippedChildren(rawChildren: unknown): number {
    if (!Array.isArray(rawChildren)) return 0
    let skipped = 0
    for (const rawChild of rawChildren) {
      if (!isRecord(rawChild)) {
        skipped += 1
        continue
      }
      if (rawChild.type === 'url' && !normalizeHttpUrl(rawChild.url)) skipped += 1
      else if (rawChild.type === 'folder') skipped += this.countSkippedChildren(rawChild.children)
    }
    return skipped
  }

  private countInNodes(nodes: BrowserBookmarkNode[]): number {
    let count = 0
    for (const node of nodes) {
      count += node.kind === 'link' ? 1 : this.countInNodes(node.children)
    }
    return count
  }

  private replaceImportedSource(
    document: BrowserBookmarksDocument,
    sourceKey: string,
    label: string,
    browser: BrowserBookmarkBrowser | 'html',
    roots: BrowserBookmarkFolder[]
  ): boolean {
    const importRoot = findFolder(document.root, BROWSER_BOOKMARKS_IMPORT_ROOT_ID)
    if (!importRoot) throw new Error('导入文件夹不存在')
    const existing = importRoot.children.find(
      (node): node is BrowserBookmarkFolder =>
        node.kind === 'folder' && node.importMeta?.sourceKey === sourceKey
    )
    if (existing) {
      existing.title = label
      existing.children = roots
      existing.importMeta = {
        sourceKey,
        browser,
        label,
        importedAt: now()
      }
      return true
    }
    const folder = createFolder(label, roots)
    folder.importMeta = { sourceKey, browser, label, importedAt: now() }
    importRoot.children.unshift(folder)
    return false
  }

  private async parseNetscapeHtml(filePath: string): Promise<ParsedImport> {
    const fileStat = await stat(filePath)
    if (fileStat.size > MAX_BOOKMARK_FILE_BYTES) {
      throw new Error('HTML 书签文件过大，已停止导入')
    }
    const html = await readFile(filePath, 'utf8')
    const { parseHTML } = await importEsm<typeof import('linkedom')>('linkedom')
    const document = parseHTML(html).document as unknown as MinimalDocument
    const rootList = document.querySelector('dl')
    if (!rootList) throw new Error('未识别到 Netscape 书签结构')
    let seen = 0
    let skipped = 0
    const parseList = (list: MinimalElement, depth = 0): BrowserBookmarkNode[] => {
      if (depth > MAX_IMPORT_DEPTH) throw new Error('书签文件夹层级过深')
      const elements = this.flattenListElements(list.children)
      const nodes: BrowserBookmarkNode[] = []
      for (let index = 0; index < elements.length; index += 1) {
        const element = elements[index]
        if (element.tagName.toLowerCase() !== 'dt') continue
        seen += 1
        if (seen > MAX_IMPORT_NODES) throw new Error('书签数量超过导入上限')
        const anchor = this.directChild(element, 'a')
        const heading = this.directChild(element, 'h3')
        if (anchor) {
          const url = normalizeHttpUrl(this.attributeOf(anchor, 'href'))
          if (!url) {
            skipped += 1
            continue
          }
          const favicon =
            normalizeFavicon(this.attributeOf(anchor, 'icon')) ??
            normalizeFavicon(this.attributeOf(anchor, 'icon_uri'))
          nodes.push(createLink(titleOf(anchor.textContent, hostOfUrl(url)), url, favicon))
          continue
        }
        if (!heading) continue
        let childList = this.directChild(element, 'dl')
        let nextIndex = index
        if (!childList) {
          nextIndex = index + 1
          while (nextIndex < elements.length && elements[nextIndex].tagName.toLowerCase() === 'p') {
            nextIndex += 1
          }
          const candidate = elements[nextIndex]
          if (candidate?.tagName.toLowerCase() === 'dl') childList = candidate
        }
        if (!childList) continue
        const children = parseList(childList, depth + 1)
        if (nextIndex > index) index = nextIndex
        if (children.length > 0) {
          nodes.push(createFolder(titleOf(heading.textContent, '未命名文件夹'), children))
        }
      }
      return nodes
    }
    const nodes = parseList(rootList)
    const roots = nodes.length > 0 ? [createFolder('HTML 书签', nodes)] : []
    return {
      roots,
      imported: this.countInNodes(roots),
      skipped
    }
  }

  private directChild(element: MinimalElement, tagName: string): MinimalElement | null {
    for (const child of Array.from(element.children)) {
      if (child.tagName.toLowerCase() === tagName) return child
    }
    return null
  }

  private attributeOf(element: MinimalElement, name: string): string | null {
    return element.getAttribute(name) ?? element.getAttribute(name.toUpperCase())
  }

  private flattenListElements(children: ArrayLike<MinimalElement>): MinimalElement[] {
    const flattened: MinimalElement[] = []
    const visit = (items: ArrayLike<MinimalElement>): void => {
      for (const item of Array.from(items)) {
        if (item.tagName.toLowerCase() === 'p') {
          visit(item.children)
          continue
        }
        flattened.push(item)
      }
    }
    visit(children)
    return flattened
  }
}
