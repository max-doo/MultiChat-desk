import { create } from 'zustand'
import type {
  BrowserBookmarkAddLinkInput,
  BrowserBookmarkAddShortcutInput,
  BrowserBookmarkCreateFolderInput,
  BrowserBookmarkImportResult,
  BrowserBookmarkMutationResult,
  BrowserBookmarksDocument,
  BrowserBookmarkRenameInput,
  BrowserBookmarkSource
} from '../../../shared/types/browserBookmarks'

interface BrowserBookmarksStore {
  document: BrowserBookmarksDocument | null
  initialized: boolean
  loading: boolean
  sources: BrowserBookmarkSource[]
  sourcesLoading: boolean
  importingKey: string | null
  error: string | null
  init: () => Promise<void>
  refresh: () => Promise<void>
  addLink: (input: BrowserBookmarkAddLinkInput) => Promise<BrowserBookmarkMutationResult | null>
  createFolder: (input: BrowserBookmarkCreateFolderInput) => Promise<BrowserBookmarkMutationResult | null>
  renameNode: (input: BrowserBookmarkRenameInput) => Promise<BrowserBookmarkMutationResult | null>
  removeNode: (id: string) => Promise<BrowserBookmarkMutationResult | null>
  addShortcut: (input: BrowserBookmarkAddShortcutInput) => Promise<BrowserBookmarkMutationResult | null>
  removeShortcut: (id: string) => Promise<BrowserBookmarkMutationResult | null>
  discoverSources: () => Promise<BrowserBookmarkSource[] | null>
  importSource: (sourceId: string) => Promise<BrowserBookmarkImportResult | null>
  importHtml: () => Promise<BrowserBookmarkImportResult | null>
  clearError: () => void
}

let initPromise: Promise<void> | null = null

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useBrowserBookmarksStore = create<BrowserBookmarksStore>((set, get) => {
  const acceptMutation = (
    result: { success: boolean; data?: BrowserBookmarkMutationResult; error?: string }
  ): BrowserBookmarkMutationResult => {
    if (!result.success || !result.data) {
      throw new Error(result.error || '书签操作失败')
    }
    set({ document: result.data.document, error: null })
    return result.data
  }

  const runMutation = async (
    operation: () => Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }>
  ): Promise<BrowserBookmarkMutationResult | null> => {
    try {
      return acceptMutation(await operation())
    } catch (error: unknown) {
      set({ error: errorMessage(error) })
      return null
    }
  }

  return {
    document: null,
    initialized: false,
    loading: false,
    sources: [],
    sourcesLoading: false,
    importingKey: null,
    error: null,

    init: async () => {
      if (get().initialized) return
      if (initPromise) return initPromise
      initPromise = (async () => {
        set({ loading: true })
        try {
          const result = await window.api.browserBookmarks.getDocument()
          if (!result.success || !result.data) {
            throw new Error(result.error || '书签数据读取失败')
          }
          set({
            document: result.data,
            initialized: true,
            loading: false,
            error: null
          })
        } catch (error: unknown) {
          set({ loading: false, error: errorMessage(error) })
          initPromise = null
        }
      })()
      return initPromise
    },

    refresh: async () => {
      set({ loading: true })
      try {
        const result = await window.api.browserBookmarks.getDocument()
        if (!result.success || !result.data) {
          throw new Error(result.error || '书签数据读取失败')
        }
        set({ document: result.data, loading: false, error: null })
      } catch (error: unknown) {
        set({ loading: false, error: errorMessage(error) })
      }
    },

    addLink: (input) => runMutation(() => window.api.browserBookmarks.addLink(input)),
    createFolder: (input) => runMutation(() => window.api.browserBookmarks.createFolder(input)),
    renameNode: (input) => runMutation(() => window.api.browserBookmarks.renameNode(input)),
    removeNode: (id) => runMutation(() => window.api.browserBookmarks.removeNode(id)),
    addShortcut: (input) => runMutation(() => window.api.browserBookmarks.addShortcut(input)),
    removeShortcut: (id) => runMutation(() => window.api.browserBookmarks.removeShortcut(id)),

    discoverSources: async () => {
      set({ sourcesLoading: true, error: null })
      try {
        const result = await window.api.browserBookmarks.discoverSources()
        if (!result.success || !result.data) {
          throw new Error(result.error || '浏览器书签检测失败')
        }
        set({ sources: result.data, sourcesLoading: false })
        return result.data
      } catch (error: unknown) {
        set({ sourcesLoading: false, error: errorMessage(error) })
        return null
      }
    },

    importSource: async (sourceId) => {
      set({ importingKey: sourceId, error: null })
      try {
        const result = await window.api.browserBookmarks.importSource(sourceId)
        if (!result.success || !result.data) {
          throw new Error(result.error || '书签导入失败')
        }
        set({ document: result.data.document, importingKey: null })
        return result.data
      } catch (error: unknown) {
        set({ importingKey: null, error: errorMessage(error) })
        return null
      }
    },

    importHtml: async () => {
      set({ importingKey: 'html', error: null })
      try {
        const result = await window.api.browserBookmarks.importHtml()
        if (!result.success) {
          throw new Error(result.error || 'HTML 书签导入失败')
        }
        if (!result.data) {
          set({ importingKey: null })
          return null
        }
        set({ document: result.data.document, importingKey: null })
        return result.data
      } catch (error: unknown) {
        set({ importingKey: null, error: errorMessage(error) })
        return null
      }
    },

    clearError: () => set({ error: null })
  }
})
