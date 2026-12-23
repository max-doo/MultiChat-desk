import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import {
  adoptLegacyConversationFrontmatter,
  normalizeConversationFrontmatter
} from '../../../../shared/utils/conversationFrontmatter'
import { isConversationUrlForPlatform } from '../../../../shared/utils/conversationUrl'
import type { ReaderBackgroundTheme } from '../../../../shared/utils/readerTheme'
import { defaultSelectors } from '../../../../shared/config/selectors'
import {
  looksLikeConversationTranscript,
  stripFrontmatter
} from '../../../../shared/utils/noteTranscript'

export type { ReaderBackgroundTheme } from '../../../../shared/utils/readerTheme'

export type EditorMode = 'wysiwyg' | 'source'
export type WorkbenchSortKey = 'name' | 'mtime' | 'size'
export type WorkbenchSortOrder = 'asc' | 'desc'
export type ImageBackgroundTheme = 'checkerboard' | 'light' | 'dark'

export interface WorkbenchSortPreference {
  key: WorkbenchSortKey
  order: WorkbenchSortOrder
}

export interface WorkbenchTabItem {
  path: string
  isPinned: boolean
  isPreview: boolean
  editorMode?: EditorMode
}

export type WorkbenchTabInsertTarget =
  | { kind: 'before' | 'after' | 'replace'; path: string }
  | { kind: 'append' }

export interface PersistedEditorWebTab {
  url: string
  title: string
  favicon?: string
  zoomFactor?: number
  audioMuted?: boolean
}

export interface PersistedWorkspaceTabs {
  tabs: WorkbenchTabItem[]
  activePath: string | null
  /** 编辑区网页标签快照（键为 tabId）；旧版本数据没有该字段，按没有网页标签处理 */
  webTabs?: Record<string, PersistedEditorWebTab>
}

export const WORKBENCH_NEW_TAB_PREFIX = '__new_tab__:'
/** 编辑区网页标签路径前缀（与新标签页同属虚拟标签：不对应磁盘文件） */
export const WORKBENCH_WEB_TAB_PREFIX = '__web_tab__:'
/**
 * 编辑区网页标签的 browser-use/governor 面板编号：以 `kb-browser-` 前缀开头，
 * 主进程 surfaceOfPane 据此把编辑区网页归入文档工作台工作面。该契约跨进程，不能更改。
 */
export const EDITOR_BROWSER_PANE_KEY = 'kb-browser-editor'

const READER_BG_THEMES = new Set<ReaderBackgroundTheme>(['auto', 'light', 'sepia', 'green', 'dark'])

export function isReaderBackgroundTheme(value: unknown): value is ReaderBackgroundTheme {
  return typeof value === 'string' && READER_BG_THEMES.has(value as ReaderBackgroundTheme)
}

export function isNewTabPath(path: string | null | undefined): boolean {
  return Boolean(path && path.startsWith(WORKBENCH_NEW_TAB_PREFIX))
}

export function isWebTabPath(path: string | null | undefined): boolean {
  return Boolean(path && path.startsWith(WORKBENCH_WEB_TAB_PREFIX))
}

export function webTabPathOf(tabId: string): string {
  return `${WORKBENCH_WEB_TAB_PREFIX}${tabId}`
}

export function webTabIdOf(path: string): string {
  return isWebTabPath(path) ? path.slice(WORKBENCH_WEB_TAB_PREFIX.length) : ''
}

/** 新标签页或网页标签：都不对应磁盘文件 */
export function isVirtualTabPath(path: string | null | undefined): boolean {
  return isNewTabPath(path) || isWebTabPath(path)
}

const LEGACY_CONVERSATION_KEYS = new Set([
  'source',
  'source_url',
  'source_key',
  'source_kind',
  'platform',
  'captured_at',
  'title',
  'id',
  'updated_at'
])

/**
 * 保存普通 Markdown 时只收敛明确标成会话的文档；没有 source_kind 的旧会话
 * 文档，只有来源确属已配置平台的会话页才补类型，避免误改用户自己的文档。
 */
export function normalizeMarkdownFrontmatter(content: string): string {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const raw = bom ? content.slice(1) : content
  const normalized = normalizeConversationFrontmatter(raw)
  if (normalized !== raw) return bom + normalized
  const frontmatter = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---/)?.[1]
  if (!frontmatter) return content
  if (/^source_kind\s*:/im.test(frontmatter)) return content
  const keys = [...frontmatter.matchAll(/^([A-Za-z0-9_-]+)\s*:/gm)].map((match) =>
    match[1].toLowerCase()
  )
  if (keys.some((key) => !LEGACY_CONVERSATION_KEYS.has(key))) return content
  const sourceUrl = /^(?:source|source_url|source_key)\s*:\s*["']?(https:\/\/.+?)["']?\s*$/im.exec(
    frontmatter
  )?.[1]
  if (!sourceUrl) return content
  if (!looksLikeConversationTranscript(stripFrontmatter(raw))) {
    return content
  }
  const isConversation = Object.entries(defaultSelectors.models).some(
    ([platformId, config]) =>
      !!config.newConversationUrl &&
      isConversationUrlForPlatform(platformId, sourceUrl, config.newConversationUrl)
  )
  if (!isConversation) return content
  return bom + adoptLegacyConversationFrontmatter(raw)
}

export const relinkKey = (workspaceRoot: string, relativePath: string): string =>
  `${workspaceRoot.replace(/\\/g, '/').toLowerCase()}\n${relativePath}`

export function normalizeWorkspaceTabKey(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function sanitizeShowHiddenFilesMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key && value === true) {
      out[normalizeWorkspaceTabKey(key)] = true
    }
  }
  return out
}

export function orderPinnedTabs(tabs: WorkbenchTabItem[]): WorkbenchTabItem[] {
  const pinned: WorkbenchTabItem[] = []
  const normal: WorkbenchTabItem[] = []
  for (const tab of tabs) {
    if (tab.isPinned) pinned.push(tab)
    else normal.push(tab)
  }
  return [...pinned, ...normal]
}

export function sanitizePersistedTabs(raw: unknown): Record<string, PersistedWorkspaceTabs> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, PersistedWorkspaceTabs> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue
    const record = val as { tabs?: unknown; activePath?: unknown; webTabs?: unknown }
    const cleanWebTabs: Record<string, PersistedEditorWebTab> = {}
    if (record.webTabs && typeof record.webTabs === 'object') {
      for (const [tabId, entry] of Object.entries(record.webTabs as Record<string, unknown>)) {
        if (!tabId || !entry || typeof entry !== 'object') continue
        const candidate = entry as Partial<PersistedEditorWebTab>
        if (typeof candidate.url !== 'string' || !/^https?:\/\//i.test(candidate.url)) continue
        if (typeof candidate.title !== 'string') continue
        cleanWebTabs[tabId] = {
          url: candidate.url,
          title: candidate.title,
          ...(typeof candidate.favicon === 'string' && candidate.favicon
            ? { favicon: candidate.favicon }
            : {}),
          ...(typeof candidate.zoomFactor === 'number' && candidate.zoomFactor > 0
            ? { zoomFactor: candidate.zoomFactor }
            : {})
        }
      }
    }
    if (!Array.isArray(record.tabs)) continue
    const seen = new Set<string>()
    const cleanTabs: WorkbenchTabItem[] = []
    for (const item of record.tabs) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as Partial<WorkbenchTabItem>
      if (typeof candidate.path !== 'string' || !candidate.path || seen.has(candidate.path)) {
        continue
      }
      if (isWebTabPath(candidate.path) && !cleanWebTabs[webTabIdOf(candidate.path)]) continue
      seen.add(candidate.path)
      cleanTabs.push({
        path: candidate.path,
        isPinned: Boolean(candidate.isPinned),
        isPreview: Boolean(candidate.isPreview) && !candidate.isPinned,
        ...(candidate.editorMode === 'wysiwyg' || candidate.editorMode === 'source'
          ? { editorMode: candidate.editorMode }
          : {})
      })
    }
    out[key] = {
      tabs: orderPinnedTabs(cleanTabs),
      activePath:
        typeof record.activePath === 'string' && record.activePath ? record.activePath : null,
      ...(Object.keys(cleanWebTabs).length > 0 ? { webTabs: cleanWebTabs } : {})
    }
  }
  return out
}

const FLATTEN_NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const flattenedFilesCache = new WeakMap<WorkbenchFileNode[], Map<string, WorkbenchFileNode[]>>()

/** 按当前排序拍平文件列表（目录优先，与树渲染一致），用于删除后挑相邻文件及快速打开弹窗 */
export function flattenSortedFiles(
  nodes: WorkbenchFileNode[],
  sort: WorkbenchSortPreference
): WorkbenchFileNode[] {
  const sortKey = `${sort.key}:${sort.order}`
  let bySort = flattenedFilesCache.get(nodes)
  const cached = bySort?.get(sortKey)
  if (cached) return cached

  const dir = sort.order === 'asc' ? 1 : -1
  const flat: WorkbenchFileNode[] = []
  const walk = (list: WorkbenchFileNode[]): void => {
    const sorted = [...list].sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1
      if (!a.isDirectory && b.isDirectory) return 1
      if (sort.key === 'name' || a.isDirectory || b.isDirectory) {
        return dir * FLATTEN_NAME_COLLATOR.compare(a.name, b.name)
      }
      if (sort.key === 'mtime') return dir * ((a.mtime ?? 0) - (b.mtime ?? 0))
      const diff = (a.size ?? 0) - (b.size ?? 0)
      return diff !== 0 ? dir * diff : FLATTEN_NAME_COLLATOR.compare(a.name, b.name)
    })
    for (const node of sorted) {
      if (node.isHiddenItem) continue
      if (node.isDirectory) {
        if (node.children) walk(node.children)
      } else {
        flat.push(node)
      }
    }
  }
  walk(nodes)

  if (!bySort) {
    bySort = new Map()
    flattenedFilesCache.set(nodes, bySort)
  }
  bySort.set(sortKey, flat)
  return flat
}
