import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  EpubImageAssetInput,
  EpubMetadata,
  EpubOpenResult,
  EpubReaderSettings,
  EpubSearchMatch,
  EpubTocItem,
  EpubTocLabelUpdate
} from '../../../../../shared/types/epub'
import {
  WORKBENCH_EPUB_EDIT_SOURCE,
  WORKBENCH_EPUB_MODE_QUERY,
  WORKBENCH_EPUB_READ_SOURCE,
  buildEpubResourceUrl,
  spliceBodyIntoXhtml
} from '../../../../../shared/utils/epubRuntime'
import { resolveReaderTheme } from '../../../../../shared/utils/readerTheme'
import { useAppearanceStore } from '../../../store/appearanceStore'
import { useFilePaneId, useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { type HtmlEditLeaveDecision, type WorkbenchAiAction, useWorkbenchStore } from '../../../store/workbenchStore'
import { freeCompanionHost } from '../../free-workbench/companion/freeCompanionHost'
import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
import FileTypeIcon from '../FileTypeIcon'
import WorkbenchDropDown from '../WorkbenchDropDown'
import WorkbenchHtmlEditLeaveDialog from '../WorkbenchHtmlEditLeaveDialog'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../WorkbenchImageLightbox'
import { PreviewFallbackState, PreviewHeader } from '../WorkbenchPreviewChrome'
import WorkbenchReaderThemePicker from '../WorkbenchReaderThemePicker'
import WorkbenchSelectionMenu from '../WorkbenchSelectionMenu'
import WorkbenchSendToAiButton from '../WorkbenchSendToAiButton'
import { WORKBENCH_SELECTION_AI_ACTIONS } from '../useWorkbenchSelectionAi'
import CompanionMenu from '../shared/CompanionMenu'
import { sendSelectionToWorkbenchAgent } from '../agentSelection'
import { ReaderCanvasProvider } from '../markdown/darkCanvasContext'
import EpubSidebar, { type EpubSidebarTab, tocOverrideKey } from './EpubSidebar'
import EpubSourceEditor, { validateXhtmlSnippet } from './EpubSourceEditor'
import EpubVisualEditToolbar, {
  type EpubEditSubMode,
  type EpubVisualFormatState
} from './EpubVisualEditToolbar'
import {
  loadEpubReaderSettings,
  loadEpubReadingProgress,
  saveEpubReaderSettings,
  saveEpubReadingProgress
} from './epubPreferences'

interface WorkbenchEpubDocumentProps {
  isActive: boolean
}

interface PendingSerialize {
  resolve: (bodyXhtml: string) => void
  reject: (err: Error) => void
  timer: number
}

interface SelectionMenuState {
  x: number
  y: number
  text: string
}

function uint8ToDataUrl(bytes: Uint8Array, mediaType: string): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return `data:${mediaType};base64,${btoa(binary)}`
}

function computeRelativeImgSrc(fromChapterPath: string, targetEntryPath: string): string {
  const fromParts = fromChapterPath.replace(/\\/g, '/').split('/').slice(0, -1)
  const toParts = targetEntryPath.replace(/\\/g, '/').split('/')
  let common = 0
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) {
    common += 1
  }
  const ups = Array(fromParts.length - common).fill('..')
  const rest = toParts.slice(common).map((s) => encodeURIComponent(s))
  return [...ups, ...rest].join('/')
}

function formatMtime(mtime: number): string {
  const date = new Date(mtime)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const EPUB_READER_CONTENT_WIDTH_PX: Record<EpubReaderSettings['contentWidth'], number> = {
  narrow: 640,
  medium: 760,
  wide: 940
}

export default function WorkbenchEpubDocument({ isActive }: WorkbenchEpubDocumentProps): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const filePaneId = useFilePaneId()
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const setMarkdownBackgroundTheme = useWorkbenchStore((s) => s.setMarkdownBackgroundTheme)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const askAi = useWorkbenchStore((s) => s.askAi)
  const resolvedAppTheme = useAppearanceStore((s) => s.resolvedTheme)
  const readerTheme = resolveReaderTheme(markdownBackgroundTheme, resolvedAppTheme)

  const [book, setBook] = useState<EpubOpenResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarTab, setSidebarTab] = useState<EpubSidebarTab>('toc')
  const [currentSpineIndex, setCurrentSpineIndex] = useState(0)
  const [scrollRatio, setScrollRatio] = useState(0)
  const [readerSettings, setReaderSettings] = useState<EpubReaderSettings>(() =>
    loadEpubReaderSettings()
  )
  const [frameBust, setFrameBust] = useState(0)

  // 搜索状态
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<EpubSearchMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [activeSearchIndex, setActiveSearchIndex] = useState(0)
  const [pendingHighlight, setPendingHighlight] = useState<{
    query: string
    matchIndexInChapter: number
  } | null>(null)

  // 划词菜单 & 图片灯箱
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null)
  const [lightboxState, setLightboxState] = useState<{
    open: boolean
    items: LightboxImageItem[]
    activeIndex: number
  }>({ open: false, items: [], activeIndex: 0 })

  // 轻度编辑状态
  const [isEditMode, setIsEditMode] = useState(false)
  const [editSubMode, setEditSubMode] = useState<EpubEditSubMode>('visual')
  const [sourceXhtml, setSourceXhtml] = useState('')
  const [editVisualDirty, setEditVisualDirty] = useState(false)
  const [editUndoState, setEditUndoState] = useState({ canUndo: false, canRedo: false })
  const [editFormats, setEditFormats] = useState<EpubVisualFormatState>({
    bold: false,
    italic: false,
    underline: false,
    strikeThrough: false,
    blockTag: 'p'
  })

  const [draftMetadata, setDraftMetadata] = useState<EpubMetadata>({
    title: '',
    creator: '',
    language: '',
    publisher: '',
    description: '',
    identifier: '',
    date: '',
    rights: '',
    subjects: []
  })
  const [metadataDirty, setMetadataDirty] = useState(false)
  const [coverReplacement, setCoverReplacement] = useState<{
    bytes: Uint8Array
    mediaType: string
    fileName: string
    dataUrl: string
  } | null>(null)
  const [dirtyChapters, setDirtyChapters] = useState<Record<string, string>>({})
  const [baseChaptersCache, setBaseChaptersCache] = useState<Record<string, string>>({})
  const [addedImages, setAddedImages] = useState<EpubImageAssetInput[]>([])
  const [tocLabelUpdates, setTocLabelUpdates] = useState<
    Record<string, { href: string; fragment: string | null; label: string }>
  >({})
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveErrorText, setSaveErrorText] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{
    diskMtime: number
    diskSize: number
    baseMtime: number
  } | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)

  const readIframeRef = useRef<HTMLIFrameElement | null>(null)
  const editIframeRef = useRef<HTMLIFrameElement | null>(null)
  const selectionMenuRef = useRef<HTMLDivElement | null>(null)
  const pendingFragmentRef = useRef<string | null>(null)
  const pendingRatioRef = useRef<number | null>(null)
  const scrollRatioRef = useRef(0)
  const pendingSerializeRef = useRef<Map<string, PendingSerialize>>(new Map())
  const serializeSeqRef = useRef(0)
  const sessionTokenRef = useRef<string | null>(null)
  const openSeqRef = useRef(0)
  const leaveRequestRef = useRef<{
    promise: Promise<HtmlEditLeaveDecision>
    resolve: (decision: HtmlEditLeaveDecision) => void
  } | null>(null)

  const hasUnsavedChanges =
    metadataDirty ||
    coverReplacement !== null ||
    editVisualDirty ||
    Object.keys(dirtyChapters).length > 0 ||
    addedImages.length > 0 ||
    Object.keys(tocLabelUpdates).length > 0

  const hasUnsavedRef = useRef(hasUnsavedChanges)
  hasUnsavedRef.current = hasUnsavedChanges

  // 同步脏状态到 workbenchStore（驱动 Tab 圆点与全局离开提示）
  useEffect(() => {
    const store = wbStoreApi.getState()
    if (hasUnsavedChanges) {
      store.markActiveFileDirty()
    } else {
      store.unmarkActiveFileDirty()
    }
  }, [hasUnsavedChanges, wbStoreApi])

  const resetAllEditBuffers = useCallback((nextBook: EpubOpenResult | null) => {
    setIsEditMode(false)
    setEditSubMode('visual')
    setSourceXhtml('')
    setEditVisualDirty(false)
    setEditUndoState({ canUndo: false, canRedo: false })
    setMetadataDirty(false)
    setCoverReplacement(null)
    setDirtyChapters({})
    setBaseChaptersCache({})
    setAddedImages([])
    setTocLabelUpdates({})
    setSaveState('idle')
    setSaveErrorText(null)
    setConflict(null)
    if (nextBook) {
      setDraftMetadata(nextBook.metadata)
    }
  }, [])

  // 打开与关闭 EPUB 会话
  useEffect(() => {
    if (!workspacePath || !activeFilePath) return
    if (activeFileOversized) {
      setBook(null)
      setLoading(false)
      setLoadError(null)
      return
    }

    const seq = ++openSeqRef.current
    setLoading(true)
    setLoadError(null)
    setBook(null)
    setSelectionMenu(null)
    setSearchQuery('')
    setSearchResults([])

    void (async () => {
      try {
        const res = await window.api.workbench.openEpub(workspacePath, activeFilePath)
        if (seq !== openSeqRef.current) {
          if (res.success && res.data?.sessionToken) {
            void window.api.workbench.closeEpub(res.data.sessionToken)
          }
          return
        }
        if (!res.success || !res.data) {
          setLoadError(res.error || '无法解析 EPUB 文件')
          setLoading(false)
          return
        }
        const opened = res.data
        sessionTokenRef.current = opened.sessionToken
        setBook(opened)
        resetAllEditBuffers(opened)

        const savedProgress = loadEpubReadingProgress(workspacePath, activeFilePath)
        if (savedProgress && savedProgress.spineIndex < opened.spine.length) {
          setCurrentSpineIndex(savedProgress.spineIndex)
          pendingRatioRef.current = savedProgress.scrollRatio
          scrollRatioRef.current = savedProgress.scrollRatio
          setScrollRatio(savedProgress.scrollRatio)
        } else {
          setCurrentSpineIndex(0)
          pendingRatioRef.current = 0
          scrollRatioRef.current = 0
          setScrollRatio(0)
        }
        setLoading(false)
      } catch (err) {
        if (seq !== openSeqRef.current) return
        setLoadError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      }
    })()

    return () => {
      const token = sessionTokenRef.current
      sessionTokenRef.current = null
      if (token) {
        void window.api.workbench.closeEpub(token)
      }
    }
  }, [workspacePath, activeFilePath, activeFileOversized, resetAllEditBuffers])

  useEffect(() => {
    const pendingMap = pendingSerializeRef.current
    return () => {
      for (const item of pendingMap.values()) {
        window.clearTimeout(item.timer)
        item.reject(new Error('EPUB 视图已关闭'))
      }
      pendingMap.clear()
    }
  }, [])

  const currentChapter = book?.spine[currentSpineIndex] ?? null

  // 持久化阅读设置并同步到 iframe
  const updateReaderSettings = useCallback((patch: Partial<EpubReaderSettings>) => {
    setReaderSettings((prev) => {
      const next = { ...prev, ...patch }
      saveEpubReaderSettings(next)
      return next
    })
  }, [])

  const syncIframeStyle = useCallback(
    (iframe: HTMLIFrameElement | null, source: string) => {
      iframe?.contentWindow?.postMessage(
        {
          source,
          type: 'apply-style',
          surface: readerTheme.surface,
          fontSize: readerSettings.fontSize,
          lineHeight: readerSettings.lineHeight,
          contentWidth: readerSettings.contentWidth,
          useOriginalStyles: readerSettings.useOriginalStyles
        },
        '*'
      )
    },
    [readerTheme.surface, readerSettings]
  )

  useEffect(() => {
    if (isEditMode && editSubMode === 'visual') {
      syncIframeStyle(editIframeRef.current, WORKBENCH_EPUB_EDIT_SOURCE)
    } else if (!isEditMode) {
      syncIframeStyle(readIframeRef.current, WORKBENCH_EPUB_READ_SOURCE)
    }
  }, [isEditMode, editSubMode, syncIframeStyle])

  // 保证加载了当前章的基准 XHTML（用于编辑拼接与源码编辑）
  const ensureOriginalChapterXhtml = useCallback(
    async (href: string): Promise<string> => {
      if (!book) throw new Error('EPUB 未打开')
      if (baseChaptersCache[href] !== undefined) return baseChaptersCache[href]
      const res = await window.api.workbench.readEpubEntryText(book.sessionToken, href)
      if (!res.success || typeof res.data !== 'string') {
        throw new Error(res.error || '读取章节源码失败')
      }
      const xhtml = res.data
      setBaseChaptersCache((prev) => ({ ...prev, [href]: xhtml }))
      return xhtml
    },
    [book, baseChaptersCache]
  )

  const ensureBaseChapterXhtml = useCallback(
    async (href: string): Promise<string> => {
      if (!book) throw new Error('EPUB 未打开')
      if (dirtyChapters[href] !== undefined) return dirtyChapters[href]
      return ensureOriginalChapterXhtml(href)
    },
    [book, dirtyChapters, ensureOriginalChapterXhtml]
  )

  // 从可视化编辑 iframe 序列化并合并回完整 XHTML
  const serializeVisualEditChapter = useCallback(async (): Promise<{
    href: string
    xhtml: string
  } | null> => {
    if (!book || !currentChapter) return null
    if (!isEditMode || editSubMode !== 'visual') return null
    const win = editIframeRef.current?.contentWindow
    if (!win) return null

    const id = `meb-ser-${++serializeSeqRef.current}`
    const bodyXhtml = await new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingSerializeRef.current.delete(id)
        reject(new Error('读取章节编辑内容超时'))
      }, 10_000)
      pendingSerializeRef.current.set(id, { resolve, reject, timer })
      win.postMessage({ source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'serialize', id }, '*')
    })

    const baseXhtml = await ensureBaseChapterXhtml(currentChapter.href)
    const fullXhtml = spliceBodyIntoXhtml(baseXhtml, bodyXhtml)
    return { href: currentChapter.href, xhtml: fullXhtml }
  }, [book, currentChapter, isEditMode, editSubMode, ensureBaseChapterXhtml])

  const commitActiveChapterDraftBeforeSwitch = useCallback(async (): Promise<
    Record<string, string>
  > => {
    if (!book || !currentChapter || !isEditMode) return dirtyChapters
    if (editSubMode === 'source') {
      const baseXhtml = await ensureOriginalChapterXhtml(currentChapter.href)
      await window.api.workbench.stageEpubDraft({
        sessionToken: book.sessionToken,
        chapters: [{ href: currentChapter.href, xhtml: sourceXhtml }]
      })
      if (sourceXhtml === baseXhtml) {
        if (dirtyChapters[currentChapter.href] === undefined) return dirtyChapters
        const nextMap = { ...dirtyChapters }
        delete nextMap[currentChapter.href]
        setDirtyChapters(nextMap)
        return nextMap
      }
      if (dirtyChapters[currentChapter.href] === sourceXhtml) return dirtyChapters
      const nextMap = { ...dirtyChapters, [currentChapter.href]: sourceXhtml }
      setDirtyChapters(nextMap)
      return nextMap
    }
    if (editVisualDirty) {
      const serialized = await serializeVisualEditChapter()
      if (serialized) {
        const nextMap = { ...dirtyChapters, [serialized.href]: serialized.xhtml }
        setDirtyChapters(nextMap)
        setEditVisualDirty(false)
        await window.api.workbench.stageEpubDraft({
          sessionToken: book.sessionToken,
          chapters: [serialized]
        })
        return nextMap
      }
    }
    return dirtyChapters
  }, [
    book,
    currentChapter,
    isEditMode,
    editSubMode,
    sourceXhtml,
    editVisualDirty,
    dirtyChapters,
    ensureOriginalChapterXhtml,
    serializeVisualEditChapter
  ])

  const goToSpineIndex = useCallback(
    async (targetIndex: number, fragment: string | null = null, ratio = 0) => {
      if (!book || targetIndex < 0 || targetIndex >= book.spine.length) return
      setSelectionMenu(null)

      if (isEditMode && targetIndex !== currentSpineIndex) {
        try {
          await commitActiveChapterDraftBeforeSwitch()
        } catch (err) {
          setSaveState('error')
          setSaveErrorText(err instanceof Error ? err.message : String(err))
          return
        }
      }

      pendingFragmentRef.current = fragment
      pendingRatioRef.current = fragment ? null : ratio
      scrollRatioRef.current = fragment ? 0 : ratio
      setScrollRatio(fragment ? 0 : ratio)
      setCurrentSpineIndex(targetIndex)

      if (isEditMode && editSubMode === 'source') {
        const targetHref = book.spine[targetIndex].href
        try {
          const text = await ensureBaseChapterXhtml(targetHref)
          setSourceXhtml(text)
        } catch {
          setSourceXhtml('')
        }
      }

      if (workspacePath && activeFilePath) {
        saveEpubReadingProgress(workspacePath, activeFilePath, {
          spineIndex: targetIndex,
          scrollRatio: fragment ? 0 : ratio,
          updatedAt: Date.now()
        })
      }
    },
    [
      book,
      isEditMode,
      currentSpineIndex,
      commitActiveChapterDraftBeforeSwitch,
      editSubMode,
      ensureBaseChapterXhtml,
      workspacePath,
      activeFilePath
    ]
  )

  // 搜索防抖
  useEffect(() => {
    if (!book) return
    const q = searchQuery.trim()
    if (!q) {
      setSearchResults([])
      setSearching(false)
      setActiveSearchIndex(0)
      setPendingHighlight(null)
      readIframeRef.current?.contentWindow?.postMessage(
        { source: WORKBENCH_EPUB_READ_SOURCE, type: 'clear-search' },
        '*'
      )
      return
    }
    setSearching(true)
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const res = await window.api.workbench.searchEpub(book.sessionToken, q)
        if (cancelled) return
        setSearching(false)
        if (res.success && res.data) {
          setSearchResults(res.data)
          setActiveSearchIndex(0)
        } else {
          setSearchResults([])
        }
      })()
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [book, searchQuery])

  // 监听来自阅读 / 编辑 iframe 的 postMessage
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const msg = event.data as Record<string, unknown> | null
      if (!msg || typeof msg.source !== 'string') return

      if (
        msg.source === WORKBENCH_EPUB_READ_SOURCE &&
        event.source === readIframeRef.current?.contentWindow
      ) {
        if (msg.type === 'ready') {
          syncIframeStyle(readIframeRef.current, WORKBENCH_EPUB_READ_SOURCE)
          if (pendingFragmentRef.current || pendingRatioRef.current !== null) {
            readIframeRef.current?.contentWindow?.postMessage(
              {
                source: WORKBENCH_EPUB_READ_SOURCE,
                type: 'scroll-to',
                fragment: pendingFragmentRef.current,
                ratio: pendingRatioRef.current
              },
              '*'
            )
            pendingFragmentRef.current = null
            pendingRatioRef.current = null
          }
          if (pendingHighlight) {
            readIframeRef.current?.contentWindow?.postMessage(
              {
                source: WORKBENCH_EPUB_READ_SOURCE,
                type: 'highlight-search',
                query: pendingHighlight.query,
                activeIndex: pendingHighlight.matchIndexInChapter
              },
              '*'
            )
            setPendingHighlight(null)
          }
        } else if (msg.type === 'scroll' && typeof msg.ratio === 'number') {
          scrollRatioRef.current = msg.ratio
          setScrollRatio(msg.ratio)
          if (workspacePath && activeFilePath) {
            saveEpubReadingProgress(workspacePath, activeFilePath, {
              spineIndex: currentSpineIndex,
              scrollRatio: msg.ratio,
              updatedAt: Date.now()
            })
          }
        } else if (msg.type === 'navigate-link') {
          if (msg.isExternal && typeof msg.href === 'string') {
            if (/^(https?:|mailto:)/i.test(msg.href)) {
              void window.api.openExternal(msg.href)
            }
            return
          }
          if (typeof msg.entryPath === 'string' && book) {
            const targetPath = msg.entryPath
            const frag = typeof msg.fragment === 'string' ? msg.fragment : null
            const targetIdx = book.spine.findIndex(
              (s) => s.href === targetPath || s.href.toLowerCase() === targetPath.toLowerCase()
            )
            if (targetIdx >= 0) {
              if (targetIdx === currentSpineIndex && frag) {
                readIframeRef.current?.contentWindow?.postMessage(
                  { source: WORKBENCH_EPUB_READ_SOURCE, type: 'scroll-to', fragment: frag },
                  '*'
                )
              } else {
                void goToSpineIndex(targetIdx, frag, 0)
              }
            }
          }
        } else if (msg.type === 'selection-contextmenu' && typeof msg.text === 'string') {
          const rect = readIframeRef.current?.getBoundingClientRect()
          if (!rect) return
          const x = Math.min(rect.left + Number(msg.clientX || 0), window.innerWidth - 220)
          const y = Math.min(rect.top + Number(msg.clientY || 0), window.innerHeight - 280)
          setSelectionMenu({ x: Math.max(8, x), y: Math.max(8, y), text: msg.text })
        } else if (msg.type === 'selection-change' && msg.hasSelection === false) {
          // 保持已打开的右键菜单，直到点击外部或选择动作
        } else if (msg.type === 'image-click' && Array.isArray(msg.items) && book) {
          const rawItems = msg.items as Array<{
            entryPath: string | null
            src: string
            alt: string
          }>
          const activeIdx = typeof msg.activeIndex === 'number' ? msg.activeIndex : 0
          void (async () => {
            const resolved: LightboxImageItem[] = await Promise.all(
              rawItems.map(async (item, idx) => {
                if (item.entryPath) {
                  const res = await window.api.workbench.readEpubEntryBinary(
                    book.sessionToken,
                    item.entryPath
                  )
                  if (res.success && res.data) {
                    return {
                      nodeKey: `${item.entryPath}-${idx}`,
                      src: uint8ToDataUrl(res.data.bytes, res.data.mediaType),
                      altText: item.alt || item.entryPath.split('/').pop() || '插图',
                      hideTitle: false
                    }
                  }
                }
                return {
                  nodeKey: `epub-img-${idx}`,
                  src: item.src,
                  altText: item.alt || '插图',
                  hideTitle: true
                }
              })
            )
            setLightboxState({
              open: true,
              items: resolved,
              activeIndex: Math.min(Math.max(0, activeIdx), Math.max(0, resolved.length - 1))
            })
          })()
        } else if (msg.type === 'keydown') {
          if (msg.key === 'find') {
            setSidebarOpen(true)
            setSidebarTab('search')
          } else if (msg.key === 'ArrowLeft') {
            void goToSpineIndex(currentSpineIndex - 1, null, 0)
          } else if (msg.key === 'ArrowRight') {
            void goToSpineIndex(currentSpineIndex + 1, null, 0)
          }
        }
        return
      }

      if (
        msg.source === WORKBENCH_EPUB_EDIT_SOURCE &&
        event.source === editIframeRef.current?.contentWindow
      ) {
        if (msg.type === 'ready') {
          syncIframeStyle(editIframeRef.current, WORKBENCH_EPUB_EDIT_SOURCE)
        } else if (msg.type === 'state') {
          setEditVisualDirty(msg.dirty === true)
          setEditUndoState({
            canUndo: msg.canUndo === true,
            canRedo: msg.canRedo === true
          })
          const fmts = msg.formats as Partial<EpubVisualFormatState> | undefined
          if (fmts) {
            setEditFormats({
              bold: fmts.bold === true,
              italic: fmts.italic === true,
              underline: fmts.underline === true,
              strikeThrough: fmts.strikeThrough === true,
              blockTag:
                fmts.blockTag === 'h1' ||
                fmts.blockTag === 'h2' ||
                fmts.blockTag === 'h3' ||
                fmts.blockTag === 'blockquote'
                  ? fmts.blockTag
                  : 'p'
            })
          }
        } else if (msg.type === 'serialized' && typeof msg.id === 'string') {
          const pending = pendingSerializeRef.current.get(msg.id)
          if (pending) {
            pendingSerializeRef.current.delete(msg.id)
            window.clearTimeout(pending.timer)
            pending.resolve(typeof msg.bodyXhtml === 'string' ? msg.bodyXhtml : '<body></body>')
          }
        } else if (msg.type === 'request-save') {
          void wbStoreApi.getState().saveActiveFile()
        }
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    book,
    currentSpineIndex,
    workspacePath,
    activeFilePath,
    syncIframeStyle,
    goToSpineIndex,
    pendingHighlight,
    wbStoreApi
  ])

  // 关闭划词右键菜单（点击外部或 Esc）
  useEffect(() => {
    if (!selectionMenu) return
    const onMouseDown = (e: MouseEvent) => {
      if (selectionMenuRef.current?.contains(e.target as Node)) return
      setSelectionMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectionMenu(null)
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [selectionMenu])

  // 键盘快捷键（仅活动视图生效）：Ctrl+F 跳搜索，Ctrl+S 保存，左右翻章
  useEffect(() => {
    if (!isActive || !book) return
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSidebarOpen(true)
        setSidebarTab('search')
        return
      }
      if (mod && e.key.toLowerCase() === 's') {
        if (!isEditMode) return
        e.preventDefault()
        void wbStoreApi.getState().saveActiveFile()
        return
      }
      if (!isEditMode && !mod && !e.altKey && !e.shiftKey) {
        const activeTag = (document.activeElement?.tagName || '').toLowerCase()
        if (activeTag === 'input' || activeTag === 'textarea') return
        if (e.key === 'ArrowLeft') {
          void goToSpineIndex(currentSpineIndex - 1, null, 0)
        } else if (e.key === 'ArrowRight') {
          void goToSpineIndex(currentSpineIndex + 1, null, 0)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive, book, isEditMode, currentSpineIndex, goToSpineIndex, wbStoreApi])

  // 执行保存（供 Ctrl+S、保存按钮、离开守卫、冲突覆盖复用）
  const executeSave = useCallback(
    async (force: boolean): Promise<{ saved: boolean; reason?: 'conflict' | 'error' }> => {
      if (!book || !workspacePath || !activeFilePath) {
        return { saved: false, reason: 'error' }
      }
      if (book.encrypted || activeFileReadOnly) {
        return { saved: false, reason: 'error' }
      }

      setSaveState('saving')
      setSaveErrorText(null)
      try {
        const latestChapters = await commitActiveChapterDraftBeforeSwitch()

        // 提前校验源码/已改章节的 XML 良构性
        const chapterUpdates = Object.entries(latestChapters).map(([href, xhtml]) => ({ href, xhtml }))
        for (const ch of chapterUpdates) {
          const err = validateXhtmlSnippet(ch.xhtml)
          if (err) {
            setSaveState('error')
            setSaveErrorText(`章节 ${ch.href} XHTML 校验失败：${err}`)
            return { saved: false, reason: 'error' }
          }
        }

        const tocUpdates: EpubTocLabelUpdate[] = Object.values(tocLabelUpdates)

        const res = await window.api.workbench.saveEpub({
          workspaceRoot: workspacePath,
          relativePath: activeFilePath,
          sessionToken: book.sessionToken,
          baseMtime: book.mtime,
          force,
          metadata: metadataDirty ? draftMetadata : undefined,
          coverReplacement: coverReplacement
            ? {
                bytes: coverReplacement.bytes,
                mediaType: coverReplacement.mediaType,
                fileName: coverReplacement.fileName
              }
            : undefined,
          chapterUpdates: chapterUpdates.length > 0 ? chapterUpdates : undefined,
          addedImages: addedImages.length > 0 ? addedImages : undefined,
          tocLabelUpdates: tocUpdates.length > 0 ? tocUpdates : undefined
        })

        if (!res.success || !res.data) {
          setSaveState('error')
          setSaveErrorText(res.error || '保存 EPUB 失败')
          return { saved: false, reason: 'error' }
        }

        if (res.data.conflict && res.data.diskMtime !== undefined && res.data.diskSize !== undefined) {
          setSaveState('error')
          setConflict({
            diskMtime: res.data.diskMtime,
            diskSize: res.data.diskSize,
            baseMtime: book.mtime
          })
          return { saved: false, reason: 'conflict' }
        }

        // 保存成功：刷新会话元数据/mtime/token，重置脏状态并保持当前章节与滚动
        const nextToken = res.data.sessionToken ?? book.sessionToken
        sessionTokenRef.current = nextToken
        const nextBook: EpubOpenResult = {
          ...book,
          sessionToken: nextToken,
          mtime: res.data.mtime ?? book.mtime,
          size: res.data.size ?? book.size,
          metadata: res.data.metadata ?? (metadataDirty ? draftMetadata : book.metadata),
          coverPath: res.data.coverPath !== undefined ? res.data.coverPath : book.coverPath,
          coverUrl: res.data.coverUrl !== undefined ? res.data.coverUrl : book.coverUrl,
          toc: res.data.toc ?? book.toc,
          spine: res.data.spine ?? book.spine
        }
        setBook(nextBook)
        setDraftMetadata(nextBook.metadata)
        setMetadataDirty(false)
        setCoverReplacement(null)
        setDirtyChapters({})
        setBaseChaptersCache({})
        setAddedImages([])
        setTocLabelUpdates({})
        setEditVisualDirty(false)
        setConflict(null)
        setSaveState('saved')
        wbStoreApi.getState().unmarkActiveFileDirty()
        wbStoreApi.setState({ saveStatus: 'saved', lastSavedAt: nextBook.mtime })

        if (isEditMode && editSubMode === 'visual') {
          editIframeRef.current?.contentWindow?.postMessage(
            { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'mark-saved' },
            '*'
          )
        }
        pendingRatioRef.current = scrollRatioRef.current
        setFrameBust((n) => n + 1)
        return { saved: true }
      } catch (err) {
        setSaveState('error')
        setSaveErrorText(err instanceof Error ? err.message : String(err))
        return { saved: false, reason: 'error' }
      }
    },
    [
      book,
      workspacePath,
      activeFilePath,
      activeFileReadOnly,
      commitActiveChapterDraftBeforeSwitch,
      tocLabelUpdates,
      metadataDirty,
      draftMetadata,
      coverReplacement,
      addedImages,
      wbStoreApi,
      isEditMode,
      editSubMode
    ]
  )

  // 注册 store 保存处理器
  useEffect(() => {
    const store = wbStoreApi.getState()
    const handler = async () => executeSave(false)
    store.setOfficeEditSaveHandler(handler)
    return () => {
      const current = wbStoreApi.getState()
      if (current.officeEditSaveHandler === handler) {
        current.setOfficeEditSaveHandler(null)
      }
    }
  }, [wbStoreApi, executeSave])

  // 注册离开守卫
  const finishLeaveRequest = useCallback((decision: HtmlEditLeaveDecision) => {
    const req = leaveRequestRef.current
    leaveRequestRef.current = null
    setLeaveDialogOpen(false)
    req?.resolve(decision)
  }, [])

  const requestLeaveEdit = useCallback((): Promise<HtmlEditLeaveDecision> => {
    if (!hasUnsavedRef.current) {
      return Promise.resolve('saved')
    }
    if (leaveRequestRef.current) return leaveRequestRef.current.promise
    let resolve!: (decision: HtmlEditLeaveDecision) => void
    const promise = new Promise<HtmlEditLeaveDecision>((next) => {
      resolve = next
    })
    leaveRequestRef.current = { promise, resolve }
    setLeaveDialogOpen(true)
    return promise
  }, [])

  useEffect(() => {
    const store = wbStoreApi.getState()
    store.setHtmlEditLeaveGuard(requestLeaveEdit)
    return () => {
      const current = wbStoreApi.getState()
      if (current.htmlEditLeaveGuard === requestLeaveEdit) {
        current.setHtmlEditLeaveGuard(null)
      }
    }
  }, [wbStoreApi, requestLeaveEdit])

  useEffect(() => {
    return () => {
      const req = leaveRequestRef.current
      leaveRequestRef.current = null
      req?.resolve('cancelled')
    }
  }, [])

  const handleConfirmSaveAndLeave = useCallback(async () => {
    if (leaveBusy) return
    setLeaveBusy(true)
    const outcome = await executeSave(false)
    setLeaveBusy(false)
    finishLeaveRequest(outcome.saved ? 'saved' : 'cancelled')
  }, [leaveBusy, executeSave, finishLeaveRequest])

  const handleDiscardAllChanges = useCallback(async () => {
    if (book) {
      await window.api.workbench.clearEpubDraft(book.sessionToken)
      resetAllEditBuffers(book)
      setFrameBust((n) => n + 1)
    }
    const store = wbStoreApi.getState()
    store.unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
    finishLeaveRequest('discarded')
  }, [book, resetAllEditBuffers, wbStoreApi, finishLeaveRequest])

  // 切换阅读 / 编辑模式
  const handleToggleEditMode = useCallback(
    async (targetEdit: boolean) => {
      if (!book || book.encrypted || activeFileReadOnly) return
      if (targetEdit === isEditMode) return
      if (targetEdit) {
        setEditSubMode('visual')
        setIsEditMode(true)
        setFrameBust((n) => n + 1)
        return
      }
      if (hasUnsavedRef.current) {
        const decision = await requestLeaveEdit()
        if (decision === 'cancelled') return
      } else if (book) {
        await window.api.workbench.clearEpubDraft(book.sessionToken)
      }
      setIsEditMode(false)
      setFrameBust((n) => n + 1)
    },
    [book, activeFileReadOnly, isEditMode, requestLeaveEdit]
  )

  // 编辑子模式切换（可视化 <-> XHTML 源码）
  const handleEditSubModeChange = useCallback(
    async (next: EpubEditSubMode) => {
      if (!book || !currentChapter || next === editSubMode) return
      if (next === 'source') {
        try {
          let xhtml: string
          if (editVisualDirty) {
            const serialized = await serializeVisualEditChapter()
            if (serialized) {
              xhtml = serialized.xhtml
              setDirtyChapters((prev) => ({ ...prev, [serialized.href]: serialized.xhtml }))
              setEditVisualDirty(false)
              await window.api.workbench.stageEpubDraft({
                sessionToken: book.sessionToken,
                chapters: [serialized]
              })
            } else {
              xhtml = await ensureBaseChapterXhtml(currentChapter.href)
            }
          } else {
            xhtml = await ensureBaseChapterXhtml(currentChapter.href)
          }
          setSourceXhtml(xhtml)
          setEditSubMode('source')
        } catch (err) {
          setSaveState('error')
          setSaveErrorText(err instanceof Error ? err.message : String(err))
        }
        return
      }

      const xmlErr = validateXhtmlSnippet(sourceXhtml)
      if (xmlErr) {
        setSaveState('error')
        setSaveErrorText(`请先修复 XHTML 语法错误再切回可视化：${xmlErr}`)
        return
      }
      setSaveErrorText(null)
      let baseXhtml: string
      try {
        baseXhtml = await ensureOriginalChapterXhtml(currentChapter.href)
      } catch (err) {
        setSaveState('error')
        setSaveErrorText(err instanceof Error ? err.message : String(err))
        return
      }
      const chapterDirty = sourceXhtml !== baseXhtml
      setDirtyChapters((prev) => {
        if (chapterDirty) {
          if (prev[currentChapter.href] === sourceXhtml) return prev
          return { ...prev, [currentChapter.href]: sourceXhtml }
        }
        if (prev[currentChapter.href] === undefined) return prev
        const next = { ...prev }
        delete next[currentChapter.href]
        return next
      })
      await window.api.workbench.stageEpubDraft({
        sessionToken: book.sessionToken,
        chapters: [{ href: currentChapter.href, xhtml: sourceXhtml }]
      })
      setEditSubMode('visual')
      setFrameBust((n) => n + 1)
    },
    [
      book,
      currentChapter,
      editSubMode,
      editVisualDirty,
      serializeVisualEditChapter,
      ensureBaseChapterXhtml,
      ensureOriginalChapterXhtml,
      sourceXhtml
    ]
  )

  // 编辑插图与封面替换
  const handleInsertImage = useCallback(async () => {
    if (!book || !currentChapter) return
    const res = await window.api.workbench.pickEpubImage()
    if (!res.success || !res.data || res.data.canceled) return
    const picked = res.data
    const extMatch = picked.fileName.toLowerCase().match(/\.[a-z0-9]+$/)
    const ext = extMatch ? extMatch[0] : '.png'
    const opfDir = book.opfPath.includes('/')
      ? book.opfPath.slice(0, book.opfPath.lastIndexOf('/'))
      : ''
    const fileName = `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${ext}`
    const entryPath = opfDir ? `${opfDir}/Images/${fileName}` : `Images/${fileName}`
    const asset: EpubImageAssetInput = {
      entryPath,
      mediaType: picked.mediaType,
      bytes: picked.bytes
    }

    await window.api.workbench.stageEpubDraft({
      sessionToken: book.sessionToken,
      addedImages: [asset]
    })
    setAddedImages((prev) => [...prev, asset])
    const relSrc = computeRelativeImgSrc(currentChapter.href, entryPath)
    editIframeRef.current?.contentWindow?.postMessage(
      {
        source: WORKBENCH_EPUB_EDIT_SOURCE,
        type: 'insert-image',
        src: relSrc,
        alt: picked.fileName
      },
      '*'
    )
    setEditVisualDirty(true)
  }, [book, currentChapter])

  const handlePickCover = useCallback(async () => {
    const res = await window.api.workbench.pickEpubImage()
    if (!res.success || !res.data || res.data.canceled) return
    setCoverReplacement(res.data)
  }, [])

  // 划词动作
  const handleSelectionAction = useCallback(
    (action: WorkbenchAiAction | 'send_to_agent' | 'mindmap') => {
      if (!selectionMenu || action === 'mindmap') return
      if (filePaneId) {
        if (action === 'send_to_agent') {
          freeCompanionHost.sendToAgent(selectionMenu.text)
          setSelectionMenu(null)
          return
        }
        const mode = action === 'explain' ? 'explain' : action === 'summarize' ? 'summarize' : 'raw'
        const outcome = freeCompanionHost.runQuickAction(selectionMenu.text, mode)
        if (outcome === 'ambiguous') return
      } else {
        if (action === 'send_to_agent') sendSelectionToWorkbenchAgent(selectionMenu.text)
        else askAi(selectionMenu.text, action)
      }
      setSelectionMenu(null)
    },
    [selectionMenu, filePaneId, askAi]
  )

  const handleCopySelection = useCallback(() => {
    if (!selectionMenu) return
    void window.api.writeClipboardText(selectionMenu.text)
    setSelectionMenu(null)
  }, [selectionMenu])

  // 冲突重新加载磁盘版本
  const handleConflictTakeDisk = useCallback(async () => {
    if (!workspacePath || !activeFilePath) return
    setConflict(null)
    const oldToken = sessionTokenRef.current
    if (oldToken) {
      await window.api.workbench.closeEpub(oldToken)
      sessionTokenRef.current = null
    }
    const res = await window.api.workbench.openEpub(workspacePath, activeFilePath)
    if (res.success && res.data) {
      sessionTokenRef.current = res.data.sessionToken
      setBook(res.data)
      resetAllEditBuffers(res.data)
      setFrameBust((n) => n + 1)
    }
    wbStoreApi.getState().unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
  }, [workspacePath, activeFilePath, resetAllEditBuffers, wbStoreApi])

  const fileNode = useMemo(
    () => ({
      id: activeFilePath || 'book.epub',
      name: activeFilePath?.split('/').pop() || 'book.epub',
      path: activeFilePath || 'book.epub',
      fullPath: activeFilePath || 'book.epub',
      isDirectory: false,
      extension: '.epub',
      category: 'epub' as const
    }),
    [activeFilePath]
  )

  const iframeSrc = useMemo(() => {
    if (!book || !currentChapter) return ''
    return buildEpubResourceUrl(book.sessionToken, currentChapter.href, {
      [WORKBENCH_EPUB_MODE_QUERY]: isEditMode ? 'edit' : 'read',
      v: String(frameBust)
    })
  }, [book, currentChapter, isEditMode, frameBust])

  const tocLabelOverrideMap = useMemo(() => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(tocLabelUpdates)) {
      out[k] = v.label
    }
    return out
  }, [tocLabelUpdates])

  const coverPreviewUrl = coverReplacement?.dataUrl ?? book?.coverUrl ?? null

  if (activeFileOversized) {
    return (
      <div className="flex-1 h-full flex flex-col bg-surface-solid">
        <PreviewFallbackState
          icon={<FileTypeIcon node={fileNode} className="w-12 h-12" />}
          title="EPUB 体积超过 100MB 预览上限"
          description={`当前文件大小 ${formatBytes(activeFileSize ?? 0)}，为避免工作台内存占用过高，请在系统默认阅读器中打开。`}
          actionLabel="在系统默认程序中打开"
          onAction={() => activeFilePath && void openInSystem(activeFilePath)}
        />
      </div>
    )
  }

  if (loading) {
    return (
      <div className="flex-1 h-full flex items-center justify-center bg-surface-solid text-body text-fg-muted">
        正在解析 EPUB 电子书…
      </div>
    )
  }

  if (loadError || !book) {
    return (
      <div className="flex-1 h-full flex flex-col bg-surface-solid">
        <PreviewFallbackState
          icon={<FileTypeIcon node={fileNode} className="w-12 h-12" />}
          title="无法打开 EPUB 文件"
          description={loadError || '文件可能已损坏或格式不受支持。'}
          actionLabel="在系统默认程序中打开"
          onAction={() => activeFilePath && void openInSystem(activeFilePath)}
        />
      </div>
    )
  }

  if (book.encrypted) {
    return (
      <div className="relative flex-1 h-full flex flex-col bg-surface-solid">
        <PreviewHeader
          left={
            <>
              <FileTypeIcon node={fileNode} className="w-[19px] h-[19px]" />
              <span className="font-medium truncate">{book.metadata.title || fileNode.name}</span>
            </>
          }
        />
        <PreviewFallbackState
          icon={<AppIcon name="lock" size={24} className="text-warning" />}
          title="该 EPUB 受 DRM 加密保护"
          description="检测到加密保护策略，应用内无法解密读取或修改内容。请在系统关联的电子书阅读器中打开。"
          actionLabel="在系统默认程序中打开"
          onAction={() => activeFilePath && void openInSystem(activeFilePath)}
        />
        <div className="absolute bottom-3 right-3 z-dropdown">
          <WorkbenchSendToAiButton />
        </div>
      </div>
    )
  }

  return (
    <ReaderCanvasProvider theme={readerTheme}>
      <div
        className="relative flex-1 h-full flex flex-col overflow-hidden bg-surface"
        data-reader-scope=""
        data-reader-theme={readerTheme.mode}
        data-reader-canvas={readerTheme.surface}
      >
        <PreviewHeader
          theme={readerTheme.mode}
          left={
            <>
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className="w-8 h-8 flex items-center justify-center rounded-md text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors"
                title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
                aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
              >
                <AppIcon name="menu" size={19} />
              </button>
              <FileTypeIcon node={fileNode} className="w-[19px] h-[19px]" />
              <span className="font-medium truncate">
                {draftMetadata.title || fileNode.name}
              </span>
              {hasUnsavedChanges && (
                <span className="px-1.5 py-0.5 rounded bg-warning-tint/15 text-warning text-tiny font-medium shrink-0">
                  未保存
                </span>
              )}
              {!hasUnsavedChanges && saveState === 'saved' && (
                <span className="text-caption text-success shrink-0">已保存</span>
              )}
              {saveState === 'error' && saveErrorText && (
                <span className="text-caption text-danger truncate max-w-[260px]" title={saveErrorText}>
                  {saveErrorText}
                </span>
              )}
            </>
          }
          right={
            <>
              {isEditMode ? (
                <>
                  <button
                    type="button"
                    disabled={!hasUnsavedChanges || saveState === 'saving'}
                    onClick={() => void executeSave(false)}
                    className="h-8 px-3 rounded-lg bg-primary-fill text-on-fill text-label font-medium hover:opacity-90 disabled:opacity-40 transition-opacity flex items-center gap-1.5"
                    title="保存修改 (Ctrl+S)"
                  >
                    <AppIcon name="save" size={15} />
                    <span>{saveState === 'saving' ? '保存中…' : '保存'}</span>
                  </button>
                  {hasUnsavedChanges && (
                    <button
                      type="button"
                      onClick={() => void handleDiscardAllChanges()}
                      className="h-8 px-2.5 rounded-lg border border-border-subtle text-label text-fg-muted hover:text-danger hover:bg-danger/10 transition-colors"
                    >
                      放弃更改
                    </button>
                  )}
                </>
              ) : (
                <>
                  <WorkbenchDropDown
                    buttonAriaLabel="阅读排版设置"
                    buttonTitle="字号、行距与版心宽度"
                    buttonClassName="h-8 px-2 flex items-center gap-1 rounded-md text-body text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors"
                    buttonContent={
                      <>
                        <AppIcon name="text_fields" size={16} />
                        <span className="text-label">排版</span>
                      </>
                    }
                  >
                    <div className="w-64 p-3 space-y-3 select-none" onClick={(e) => e.stopPropagation()}>
                      <div>
                        <div className="flex items-center justify-between text-caption text-fg-muted mb-1">
                          <span>字号</span>
                          <span className="tabular-nums text-fg-primary">{readerSettings.fontSize}px</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateReaderSettings({
                                fontSize: Math.max(14, readerSettings.fontSize - 1)
                              })
                            }
                            className="flex-1 h-7 rounded-md border border-border-subtle text-label text-fg-primary hover:bg-surface-hover"
                          >
                            A-
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateReaderSettings({
                                fontSize: Math.min(26, readerSettings.fontSize + 1)
                              })
                            }
                            className="flex-1 h-7 rounded-md border border-border-subtle text-label text-fg-primary hover:bg-surface-hover"
                          >
                            A+
                          </button>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-caption text-fg-muted mb-1">
                          <span>行距</span>
                          <span className="tabular-nums text-fg-primary">
                            {readerSettings.lineHeight.toFixed(2)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {[1.5, 1.75, 2.0].map((lh) => (
                            <button
                              key={lh}
                              type="button"
                              onClick={() => updateReaderSettings({ lineHeight: lh })}
                              className={`flex-1 h-7 rounded-md text-label border transition-colors ${
                                Math.abs(readerSettings.lineHeight - lh) < 0.05
                                  ? 'border-primary bg-primary-fill/15 text-primary font-medium'
                                  : 'border-border-subtle text-fg-secondary hover:bg-surface-hover'
                              }`}
                            >
                              {lh}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-caption text-fg-muted mb-1">版心宽度</div>
                        <div className="flex items-center gap-1.5">
                          {(
                            [
                              { id: 'narrow', label: '窄' },
                              { id: 'medium', label: '适中' },
                              { id: 'wide', label: '宽' }
                            ] as const
                          ).map((w) => (
                            <button
                              key={w.id}
                              type="button"
                              onClick={() => updateReaderSettings({ contentWidth: w.id })}
                              className={`flex-1 h-7 rounded-md text-label border transition-colors ${
                                readerSettings.contentWidth === w.id
                                  ? 'border-primary bg-primary-fill/15 text-primary font-medium'
                                  : 'border-border-subtle text-fg-secondary hover:bg-surface-hover'
                              }`}
                            >
                              {w.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="flex items-center justify-between pt-1 border-t border-border-subtle cursor-pointer">
                        <span className="text-label text-fg-secondary">还原原书样式</span>
                        <input
                          type="checkbox"
                          checked={readerSettings.useOriginalStyles}
                          onChange={(e) =>
                            updateReaderSettings({ useOriginalStyles: e.target.checked })
                          }
                          className="accent-primary"
                        />
                      </label>
                    </div>
                  </WorkbenchDropDown>

                  <WorkbenchReaderThemePicker
                    value={markdownBackgroundTheme}
                    onChange={setMarkdownBackgroundTheme}
                  />
                </>
              )}

              {!activeFileReadOnly && (
                <div className="p-0.5 rounded-lg bg-surface-subtle flex items-center gap-0.5 ml-1">
                  <button
                    type="button"
                    onClick={() => void handleToggleEditMode(false)}
                    className={`h-7 px-2.5 rounded-md text-label font-medium transition-colors ${
                      !isEditMode
                        ? 'bg-surface-elevated text-fg-primary shadow-control'
                        : 'text-fg-muted hover:text-fg-primary'
                    }`}
                  >
                    阅读
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleEditMode(true)}
                    className={`h-7 px-2.5 rounded-md text-label font-medium transition-colors ${
                      isEditMode
                        ? 'bg-surface-elevated text-fg-primary shadow-control'
                        : 'text-fg-muted hover:text-fg-primary'
                    }`}
                  >
                    编辑
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => activeFilePath && void openInSystem(activeFilePath)}
                className="w-8 h-8 flex items-center justify-center rounded-md text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors"
                title="在系统默认应用中打开"
                aria-label="在系统默认应用中打开"
              >
                <AppIcon name="open_in_new" size={16} />
              </button>
            </>
          }
        />

        {/* 编辑工具栏 */}
        {isEditMode && (
          <EpubVisualEditToolbar
            subMode={editSubMode}
            canUndo={editUndoState.canUndo}
            canRedo={editUndoState.canRedo}
            formats={editFormats}
            onSubModeChange={(next) => void handleEditSubModeChange(next)}
            onUndo={() =>
              editIframeRef.current?.contentWindow?.postMessage(
                { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'undo' },
                '*'
              )
            }
            onRedo={() =>
              editIframeRef.current?.contentWindow?.postMessage(
                { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'redo' },
                '*'
              )
            }
            onExec={(command) =>
              editIframeRef.current?.contentWindow?.postMessage(
                { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'exec', command },
                '*'
              )
            }
            onFormatBlock={(tag) =>
              editIframeRef.current?.contentWindow?.postMessage(
                { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'format-block', tag },
                '*'
              )
            }
            onHighlight={(color) =>
              editIframeRef.current?.contentWindow?.postMessage(
                { source: WORKBENCH_EPUB_EDIT_SOURCE, type: 'highlight', color },
                '*'
              )
            }
            onInsertImage={() => void handleInsertImage()}
          />
        )}

        {/* 主体区域：左侧侧栏 + 右侧阅读/编辑视口 */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {sidebarOpen && (
            <EpubSidebar
              book={book}
              activeTab={sidebarTab}
              onTabChange={setSidebarTab}
              currentSpineIndex={currentSpineIndex}
              isEditMode={isEditMode}
              isReadOnly={activeFileReadOnly}
              onSelectTocItem={(item: EpubTocItem) => {
                if (item.spineIndex >= 0) {
                  void goToSpineIndex(item.spineIndex, item.fragment, 0)
                }
              }}
              tocLabelOverrides={tocLabelOverrideMap}
              onRenameTocItem={(item, nextLabel) => {
                if (!item.href) return
                const key = tocOverrideKey(item.href, item.fragment)
                setTocLabelUpdates((prev) => ({
                  ...prev,
                  [key]: { href: item.href, fragment: item.fragment, label: nextLabel }
                }))
              }}
              draftMetadata={draftMetadata}
              coverPreviewUrl={coverPreviewUrl}
              onMetadataChange={(patch) => {
                setDraftMetadata((prev) => ({ ...prev, ...patch }))
                setMetadataDirty(true)
              }}
              onPickCover={() => void handlePickCover()}
              onEnterEditMode={
                !activeFileReadOnly && !book.encrypted
                  ? () => {
                      setIsEditMode(true)
                      setEditSubMode('visual')
                      setFrameBust((n) => n + 1)
                    }
                  : undefined
              }
              searchQuery={searchQuery}
              searchResults={searchResults}
              searching={searching}
              activeSearchIndex={activeSearchIndex}
              onSearchQueryChange={setSearchQuery}
              onSelectSearchResult={(match, idx) => {
                setActiveSearchIndex(idx)
                if (match.spineIndex === currentSpineIndex && !isEditMode) {
                  readIframeRef.current?.contentWindow?.postMessage(
                    {
                      source: WORKBENCH_EPUB_READ_SOURCE,
                      type: 'highlight-search',
                      query: searchQuery.trim(),
                      activeIndex: match.matchIndexInChapter
                    },
                    '*'
                  )
                } else {
                  setPendingHighlight({
                    query: searchQuery.trim(),
                    matchIndexInChapter: match.matchIndexInChapter
                  })
                  void goToSpineIndex(match.spineIndex, null, 0)
                }
              }}
            />
          )}

          {/* 章节视口 */}
          <div className="relative flex-1 min-w-0 flex flex-col overflow-hidden bg-surface">
            {book.spine.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-body text-fg-muted">
                该 EPUB 不包含可读章节
              </div>
            ) : isEditMode && editSubMode === 'source' ? (
              <EpubSourceEditor
                key={`source-${book.sessionToken}-${currentChapter?.href}`}
                value={sourceXhtml}
                onChange={(nextValue) => {
                  setSourceXhtml(nextValue)
                  if (currentChapter) {
                    const baseXhtml = baseChaptersCache[currentChapter.href]
                    setDirtyChapters((prev) => {
                      if (baseXhtml !== undefined && nextValue === baseXhtml) {
                        if (prev[currentChapter.href] === undefined) return prev
                        const next = { ...prev }
                        delete next[currentChapter.href]
                        return next
                      }
                      if (prev[currentChapter.href] === nextValue) return prev
                      return { ...prev, [currentChapter.href]: nextValue }
                    })
                  }
                }}
                onRequestSave={() => void executeSave(false)}
                isDarkTheme={readerTheme.mode === 'dark'}
              />
            ) : isEditMode ? (
              <iframe
                key={`edit-${book.sessionToken}-${currentChapter?.href}-${frameBust}`}
                ref={editIframeRef}
                src={iframeSrc}
                title={currentChapter?.label || 'EPUB 章节编辑'}
                sandbox="allow-scripts"
                className="flex-1 w-full h-full border-0 bg-transparent"
              />
            ) : (
              <iframe
                key={`read-${book.sessionToken}-${currentChapter?.href}-${frameBust}`}
                ref={readIframeRef}
                src={iframeSrc}
                title={currentChapter?.label || 'EPUB 章节预览'}
                sandbox="allow-scripts"
                className="flex-1 w-full h-full border-0 bg-transparent"
              />
            )}

            {/* 底部章节导航栏 */}
            {book.spine.length > 0 && (
              <div className="h-9 border-t border-border-subtle bg-surface-chrome flex items-center justify-center shrink-0 select-none">
                <div
                  className="w-full px-4 flex items-center justify-between gap-2 text-label text-fg-muted"
                  style={{
                    maxWidth: readerSettings.useOriginalStyles
                      ? 960
                      : EPUB_READER_CONTENT_WIDTH_PX[readerSettings.contentWidth]
                  }}
                >
                  <button
                    type="button"
                    disabled={currentSpineIndex <= 0}
                    onClick={() => void goToSpineIndex(currentSpineIndex - 1, null, 0)}
                    className="h-7 px-2.5 shrink-0 rounded-md border border-border-subtle bg-surface-elevated flex items-center gap-1 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  >
                    <AppIcon name="chevron_left" size={15} />
                    <span>上一章</span>
                  </button>

                  <div className="min-w-0 flex-1 flex items-center justify-center gap-2">
                    <span className="tabular-nums shrink-0 text-fg-secondary">
                      第 {currentSpineIndex + 1} / {book.spine.length} 章
                    </span>
                    {currentChapter?.label && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="min-w-0 truncate max-w-[260px] text-fg-primary">
                          {currentChapter.label}
                        </span>
                      </>
                    )}
                    {!isEditMode && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="tabular-nums shrink-0">{Math.round(scrollRatio * 100)}%</span>
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={currentSpineIndex >= book.spine.length - 1}
                    onClick={() => void goToSpineIndex(currentSpineIndex + 1, null, 0)}
                    className="h-7 px-2.5 shrink-0 rounded-md border border-border-subtle bg-surface-elevated flex items-center gap-1 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  >
                    <span>下一章</span>
                    <AppIcon name="chevron_right" size={15} />
                  </button>
                </div>
              </div>
            )}

            <div className="absolute bottom-12 right-3 z-dropdown">
              <WorkbenchSendToAiButton />
            </div>
          </div>
        </div>

        {/* 划词右键菜单（常规工作台 / 自由工作台伴读分流） */}
        {selectionMenu &&
          (filePaneId ? (
            <CompanionMenu
              host={freeCompanionHost}
              x={selectionMenu.x}
              y={selectionMenu.y}
              text={selectionMenu.text}
              plainText={selectionMenu.text}
              onCopy={handleCopySelection}
              onClose={() => setSelectionMenu(null)}
            />
          ) : (
            <WorkbenchSelectionMenu
              ref={selectionMenuRef}
              x={selectionMenu.x}
              y={selectionMenu.y}
              items={WORKBENCH_SELECTION_AI_ACTIONS}
              onSelectAction={handleSelectionAction}
              onCopy={handleCopySelection}
            />
          ))}

        {/* 图片灯箱 */}
        <WorkbenchImageLightbox
          open={lightboxState.open}
          items={lightboxState.items}
          activeIndex={lightboxState.activeIndex}
          onSelectIndex={(idx) => setLightboxState((prev) => ({ ...prev, activeIndex: idx }))}
          onClose={() => setLightboxState((prev) => ({ ...prev, open: false }))}
          hideSendToAi={true}
        />

        {/* 离开编辑确认弹窗 */}
        {leaveDialogOpen && (
          <WorkbenchHtmlEditLeaveDialog
            busy={leaveBusy}
            onSave={() => void handleConfirmSaveAndLeave()}
            onDiscard={() => void handleDiscardAllChanges()}
            onCancel={() => !leaveBusy && finishLeaveRequest('cancelled')}
          />
        )}

        {/* 外部修改冲突裁决弹窗 */}
        {conflict && (
          <Modal
            open
            onClose={() => setConflict(null)}
            size="sm"
            variant="glass"
            className="p-5 text-body"
          >
            <div>
              <h3 className="text-title font-semibold text-fg-primary">文件已被外部修改</h3>
              <p className="mt-3 text-body text-fg-muted leading-relaxed">
                磁盘上的 EPUB 文件（修改于 {formatMtime(conflict.diskMtime)}，{formatBytes(conflict.diskSize)}）
                比当前打开版本（{formatMtime(conflict.baseMtime)}）更新。请选择如何处理：
              </p>
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleConflictTakeDisk()}
                  className="h-9 px-3 rounded-lg border border-border-subtle text-body font-medium text-fg-secondary hover:bg-surface-hover"
                >
                  放弃更改并重载
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConflict(null)
                    void executeSave(true)
                  }}
                  className="h-9 px-4 rounded-lg bg-primary-fill text-on-fill text-body font-medium hover:opacity-90"
                >
                  覆盖磁盘文件
                </button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    </ReaderCanvasProvider>
  )
}
