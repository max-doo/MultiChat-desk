// 浏览器面板书签与常用访问共享契约。
// 书签树由主进程持久化，自由工作台 web 面板与知识库侧边浏览器共用同一份数据。

export const BROWSER_BOOKMARKS_MANUAL_ROOT_ID = 'bookmarks-manual'
export const BROWSER_BOOKMARKS_IMPORT_ROOT_ID = 'bookmarks-import'

export type BrowserBookmarkBrowser = 'chrome' | 'edge'

export interface BrowserBookmarkImportMeta {
  sourceKey: string
  browser: BrowserBookmarkBrowser | 'html'
  label: string
  importedAt: number
}

export interface BrowserBookmarkLink {
  kind: 'link'
  id: string
  title: string
  url: string
  favicon?: string
  createdAt: number
}

export interface BrowserBookmarkFolder {
  kind: 'folder'
  id: string
  title: string
  createdAt: number
  children: BrowserBookmarkNode[]
  importMeta?: BrowserBookmarkImportMeta
}

export type BrowserBookmarkNode = BrowserBookmarkLink | BrowserBookmarkFolder

export interface BrowserBookmarkShortcut {
  id: string
  title: string
  url: string
  favicon?: string
  createdAt: number
}

export interface BrowserBookmarksDocument {
  version: 1
  root: BrowserBookmarkFolder
  shortcuts: BrowserBookmarkShortcut[]
  updatedAt: number
}

export interface BrowserBookmarkSource {
  sourceId: string
  browser: BrowserBookmarkBrowser
  browserLabel: string
  profileName: string
  count: number
  modifiedAt: number
}

export interface BrowserBookmarkMutationResult {
  document: BrowserBookmarksDocument
  changedId?: string
  created?: boolean
}

export interface BrowserBookmarkImportResult {
  document: BrowserBookmarksDocument
  sourceLabel: string
  imported: number
  skipped: number
  replaced: boolean
}

export interface BrowserBookmarkAddLinkInput {
  url: string
  title?: string
  favicon?: string
  folderId?: string
}

export interface BrowserBookmarkCreateFolderInput {
  title: string
  parentId?: string
}

export interface BrowserBookmarkRenameInput {
  id: string
  title: string
}

export interface BrowserBookmarkAddShortcutInput {
  url: string
  title?: string
  favicon?: string
}
