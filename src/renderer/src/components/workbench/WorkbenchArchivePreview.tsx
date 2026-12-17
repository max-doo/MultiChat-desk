import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getArchiveFormat,
  getArchiveSubdirName,
  getFileCategory,
  type WorkbenchArchiveEntry,
  type WorkbenchArchiveExtractMode,
  type WorkbenchArchiveListResult,
  type WorkbenchFileNode
} from '../../../../shared/types/workbench'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { formatFileSize } from '../../utils/formatBytes'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import {
  PreviewFallbackState,
  PreviewHeader,
  PreviewMetaPill
} from './WorkbenchPreviewChrome'

interface WorkbenchArchivePreviewProps {
  isActive: boolean
}

interface ArchiveTreeNode {
  name: string
  path: string
  dir: boolean
  compressedSize?: number
  uncompressedSize?: number
  children: ArchiveTreeNode[]
}

interface MutableArchiveTreeNode extends ArchiveTreeNode {
  childMap: Map<string, MutableArchiveTreeNode>
}

type PreviewState =
  | { kind: 'none' }
  | { kind: 'loading'; name: string }
  | { kind: 'text'; name: string; text: string }
  | { kind: 'image'; name: string; url: string }
  | { kind: 'unsupported'; name: string; message: string }
  | { kind: 'error'; name: string; message: string }

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff'
}

function buildArchiveTree(entries: WorkbenchArchiveEntry[]): ArchiveTreeNode[] {
  const roots = new Map<string, MutableArchiveTreeNode>()

  const ensureChild = (
    bucket: Map<string, MutableArchiveTreeNode>,
    segments: string[],
    entry?: WorkbenchArchiveEntry
  ): MutableArchiveTreeNode => {
    const segment = segments[0]
    const existing = bucket.get(segment)
    const node =
      existing ??
      ({
        name: segment,
        path: entry?.name ?? segment,
        dir: segments.length > 1 || entry?.dir === true,
        compressedSize: undefined,
        uncompressedSize: undefined,
        children: [],
        childMap: new Map()
      } satisfies MutableArchiveTreeNode)
    if (!existing) bucket.set(segment, node)
    if (segments.length > 1) {
      node.dir = true
      ensureChild(node.childMap, segments.slice(1), entry)
    } else if (entry) {
      node.path = entry.name
      node.dir = entry.dir
      node.compressedSize = entry.compressedSize
      node.uncompressedSize = entry.uncompressedSize
    }
    return node
  }

  for (const entry of entries) {
    const segments = entry.name.replace(/\\/g, '/').split('/').filter(Boolean)
    if (!segments.length) continue
    ensureChild(roots, segments, entry)
  }

  const freeze = (node: MutableArchiveTreeNode, parentPath = ''): ArchiveTreeNode => {
    const nodePath = parentPath ? `${parentPath}/${node.name}` : node.name
    return {
      name: node.name,
      path: nodePath,
      dir: node.dir,
      compressedSize: node.compressedSize,
      uncompressedSize: node.uncompressedSize,
      children: [...node.childMap.values()]
        .sort((left, right) => {
          if (left.dir !== right.dir) return left.dir ? -1 : 1
          return left.name.localeCompare(right.name, undefined, { numeric: true })
        })
        .map((child) => freeze(child, nodePath))
    }
  }

  return [...roots.values()]
    .sort((left, right) => {
      if (left.dir !== right.dir) return left.dir ? -1 : 1
      return left.name.localeCompare(right.name, undefined, { numeric: true })
    })
    .map((node) => freeze(node))
}

function decodeEntryText(bytes: Uint8Array): string {
  const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  } catch {
    try {
      return new TextDecoder('gbk').decode(value)
    } catch {
      return new TextDecoder('utf-8').decode(value)
    }
  }
}

function extensionOf(name: string): string {
  const baseName = name.split(/[/\\]/).pop() || name
  const dot = baseName.lastIndexOf('.')
  return dot === -1 ? '' : baseName.slice(dot).toLowerCase()
}

function fileNodeForEntry(entryName: string): WorkbenchFileNode {
  const name = entryName.split(/[/\\]/).pop() || entryName
  return {
    id: entryName,
    name,
    path: entryName,
    fullPath: entryName,
    isDirectory: false,
    extension: extensionOf(entryName),
    category: getFileCategory(entryName)
  }
}

function archiveExtractNotice(
  extractedCount: number,
  skippedCount: number,
  targetDir: string
): string {
  const base = `已解压 ${extractedCount} 个文件到 ${targetDir || '.'}`
  return skippedCount > 0 ? `${base}，跳过 ${skippedCount} 个不安全条目` : base
}

export default function WorkbenchArchivePreview({
  isActive
}: WorkbenchArchivePreviewProps): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const workspacePath = useWorkbenchStore((state) => state.workspacePath)
  const activeFilePath = useWorkbenchStore((state) => state.activeFilePath)
  const activeFileSize = useWorkbenchStore((state) => state.activeFileSize)
  const activeFileOversized = useWorkbenchStore((state) => state.activeFileOversized)
  const openInSystem = useWorkbenchStore((state) => state.openInSystem)
  const showNotice = useWorkbenchStore((state) => state.showNotice)

  const [listResult, setListResult] = useState<WorkbenchArchiveListResult | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())
  const [selectedEntry, setSelectedEntry] = useState<string | null>(null)
  const [preview, setPreview] = useState<PreviewState>({ kind: 'none' })
  const [extractingMode, setExtractingMode] = useState<WorkbenchArchiveExtractMode | null>(null)
  const previewSequence = useRef(0)
  const imageUrlRef = useRef<string | null>(null)
  const loadGeneration = useRef(0)

  const archiveFormat = useMemo(
    () => (activeFilePath ? getArchiveFormat(activeFilePath) : null),
    [activeFilePath]
  )
  const archiveName = activeFilePath?.split(/[/\\]/).pop() || ''
  const archiveSubdirName = useMemo(
    () => (activeFilePath ? getArchiveSubdirName(activeFilePath) : ''),
    [activeFilePath]
  )
  const formattedSize = useMemo(
    () => formatFileSize(activeFileSize, ''),
    [activeFileSize]
  )
  const archiveTree = useMemo(
    () => (listResult ? buildArchiveTree(listResult.entries) : []),
    [listResult]
  )

  const replaceImageUrl = useCallback((nextUrl: string | null) => {
    if (imageUrlRef.current && imageUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(imageUrlRef.current)
    }
    imageUrlRef.current = nextUrl
  }, [])

  useEffect(() => {
    return () => {
      previewSequence.current += 1
      replaceImageUrl(null)
    }
  }, [replaceImageUrl])

  useEffect(() => {
    previewSequence.current += 1
    replaceImageUrl(null)
    setSelectedEntry(null)
    setPreview({ kind: 'none' })
    setListResult(null)
    setListError(null)
    setExpandedPaths(new Set())
    if (!activeFilePath) return

    if (!isActive || !workspacePath) return
    if (activeFileOversized) return

    const generation = ++loadGeneration.current
    let cancelled = false
    setListLoading(true)
    void window.api.workbench
      .listArchive(workspacePath, activeFilePath)
      .then((result) => {
        if (cancelled || generation !== loadGeneration.current) return
        if (!result.success || !result.data) {
          setListError(result.error || '无法读取压缩包')
          return
        }
        setListResult(result.data)
        setExpandedPaths(new Set())
      })
      .catch((error: unknown) => {
        if (cancelled || generation !== loadGeneration.current) return
        setListError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (cancelled || generation !== loadGeneration.current) return
        setListLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [activeFilePath, activeFileOversized, isActive, replaceImageUrl, workspacePath])

  const toggleDirectory = useCallback((pathValue: string) => {
    setExpandedPaths((current) => {
      const next = new Set(current)
      if (next.has(pathValue)) next.delete(pathValue)
      else next.add(pathValue)
      return next
    })
  }, [])

  const selectEntry = useCallback(
    (entry: ArchiveTreeNode) => {
      if (!workspacePath || !activeFilePath || entry.dir) return
      setSelectedEntry(entry.path)
      previewSequence.current += 1
      const sequence = previewSequence.current
      replaceImageUrl(null)

      if (archiveFormat === 'tar') {
        setPreview({
          kind: 'unsupported',
          name: entry.path,
          message: 'tar 家族压缩包仅支持整包解压；解压后可在工作台中查看该文件。'
        })
        return
      }

      const category = getFileCategory(entry.path)
      if (category !== 'image' && category !== 'markdown' && category !== 'code' && category !== 'text') {
        setPreview({
          kind: 'unsupported',
          name: entry.path,
          message: '该条目需解压后查看。'
        })
        return
      }

      setPreview({ kind: 'loading', name: entry.path })
      void window.api.workbench
        .readArchiveEntry(workspacePath, activeFilePath, entry.path)
        .then((result) => {
          if (sequence !== previewSequence.current) return
          if (!result.success || !result.data) {
            setPreview({
              kind: 'error',
              name: entry.path,
              message: result.error || '无法读取压缩包条目'
            })
            return
          }
          if (category === 'image') {
            const mime = IMAGE_MIME_TYPES[extensionOf(entry.path)] || 'application/octet-stream'
            const imageBytes = new Uint8Array(result.data.bytes.byteLength)
            imageBytes.set(result.data.bytes)
            const url = URL.createObjectURL(new Blob([imageBytes], { type: mime }))
            replaceImageUrl(url)
            setPreview({ kind: 'image', name: entry.path, url })
            return
          }
          setPreview({
            kind: 'text',
            name: entry.path,
            text: decodeEntryText(result.data.bytes)
          })
        })
        .catch((error: unknown) => {
          if (sequence !== previewSequence.current) return
          setPreview({
            kind: 'error',
            name: entry.path,
            message: error instanceof Error ? error.message : String(error)
          })
        })
    },
    [activeFilePath, archiveFormat, replaceImageUrl, workspacePath]
  )

  const handleExtract = useCallback(
    async (mode: WorkbenchArchiveExtractMode) => {
      if (!workspacePath || !activeFilePath || extractingMode) return
      setExtractingMode(mode)
      try {
        const result = await window.api.workbench.extractArchive(
          workspacePath,
          activeFilePath,
          mode
        )
        if (!result.success || !result.data) {
          wbStoreApi.setState({ error: result.error || '解压失败' })
          return
        }
        showNotice(
          archiveExtractNotice(
            result.data.extractedCount,
            result.data.skippedCount,
            result.data.targetDir
          )
        )
      } catch (error) {
        wbStoreApi.setState({
          error: `解压失败：${error instanceof Error ? error.message : String(error)}`
        })
      } finally {
        setExtractingMode(null)
      }
    },
    [activeFilePath, extractingMode, showNotice, wbStoreApi, workspacePath]
  )

  const renderRows = (nodes: ArchiveTreeNode[], depth = 0): JSX.Element[] =>
    nodes.flatMap((node) => {
      const expanded = expandedPaths.has(node.path)
      const row = (
        <button
          key={node.path}
          type="button"
          aria-expanded={node.dir ? expanded : undefined}
          onClick={() => {
            if (node.dir) toggleDirectory(node.path)
            else selectEntry(node)
          }}
          className={`flex h-8 w-full items-center gap-1.5 pr-2 text-left text-label transition-colors ${
            selectedEntry === node.path
              ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300'
              : 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/5 dark:hover:text-gray-100'
          }`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={node.path}
        >
          {node.dir ? (
            <>
              <AppIcon
                name={expanded ? 'expand_more' : 'chevron_right'}
                size={14}
                className="shrink-0 text-text-tertiary"
              />
              <AppIcon
                name={expanded ? 'folder_open' : 'folder'}
                size={16}
                className="shrink-0 text-amber-500"
              />
            </>
          ) : (
            <>
              <span className="w-[14px] shrink-0" />
              <FileTypeIcon node={fileNodeForEntry(node.path)} className="w-4 h-4" />
            </>
          )}
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          {!node.dir && node.uncompressedSize !== undefined && (
            <span
              className="shrink-0 font-mono text-caption text-text-tertiary"
              title={
                node.compressedSize !== undefined
                  ? `压缩后 ${formatFileSize(node.compressedSize)} / 解压后 ${formatFileSize(node.uncompressedSize)}`
                  : `解压后 ${formatFileSize(node.uncompressedSize)}`
              }
            >
              {formatFileSize(node.uncompressedSize)}
            </span>
          )}
        </button>
      )
      if (!node.dir || !expanded || !node.children.length) return [row]
      return [row, ...renderRows(node.children, depth + 1)]
    })

  const extractButton = (
    mode: WorkbenchArchiveExtractMode,
    label: string,
    icon: string,
    primary = false
  ): JSX.Element => {
    const running = extractingMode === mode
    const disabled = extractingMode !== null
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => void handleExtract(mode)}
        className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-label font-medium transition-colors disabled:cursor-default disabled:opacity-50 ${
          primary
            ? 'bg-primary-fill text-white hover:opacity-90'
            : 'border border-black/5 bg-white/80 text-text-secondary hover:bg-white hover:text-text-primary dark:border-white/10 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700 dark:hover:text-white'
        }`}
      >
        <AppIcon
          name={running ? 'progress_activity' : icon}
          size={15}
          className={running ? 'animate-spin' : ''}
        />
        <span className="whitespace-nowrap">{running ? '解压中…' : label}</span>
      </button>
    )
  }

  const headerLeft = (
    <>
      {activeFilePath && (
        <FileTypeIcon
          node={fileNodeForEntry(activeFilePath)}
          className="w-[19px] h-[19px]"
        />
      )}
      <span className="truncate font-medium text-text-primary" title={activeFilePath || ''}>
        {archiveName}
      </span>
    </>
  )

  const headerRight = activeFileOversized ? undefined : (
    <>
      {extractButton('here', '解压到此处', 'folder', false)}
      {extractButton('subdir', `解压到 ${archiveSubdirName}/`, 'folder_output', true)}
    </>
  )

  if (activeFileOversized) {
    return (
      <div className="flex h-full flex-1 flex-col overflow-hidden bg-white dark:bg-gray-900">
        <PreviewHeader left={headerLeft} />
        <PreviewFallbackState
          icon={<AppIcon name="inventory_2" size={36} className="mb-4 text-primary" />}
          title="压缩包超过 200MB"
          description="应用内浏览与解压仅支持 200MB 以内的 zip 压缩包，请使用系统压缩工具处理。"
          actionLabel="用系统默认应用打开"
          onAction={() => {
            if (activeFilePath) void openInSystem(activeFilePath)
          }}
        />
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-1 flex-col overflow-hidden bg-slate-50 select-none dark:bg-gray-900">
      <PreviewHeader left={headerLeft} right={headerRight} />

      <div className="min-h-0 flex-1">
        {listLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-label text-text-secondary">
            <AppIcon name="progress_activity" size={18} className="animate-spin" />
            <span>正在读取压缩包…</span>
          </div>
        ) : listError ? (
          <PreviewFallbackState
            icon={<AppIcon name="file_warning" size={36} className="mb-4 text-amber-500" />}
            title="无法打开压缩包"
            description={listError}
            actionLabel="用系统默认应用打开"
            onAction={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
          />
        ) : listResult && listResult.entries.length === 0 ? (
          <PreviewFallbackState
            icon={<AppIcon name="inventory_2" size={36} className="mb-4 text-text-tertiary" />}
            title="压缩包为空"
          />
        ) : (
          <div className="grid h-full min-h-0 grid-cols-[minmax(210px,42%)_minmax(0,1fr)]">
            <div className="min-h-0 overflow-auto border-r border-black/5 bg-white/70 dark:border-white/5 dark:bg-gray-900/50">
              {renderRows(archiveTree)}
            </div>

            <div className="min-h-0 overflow-hidden bg-white dark:bg-[#1e1e1e]">
              {preview.kind === 'none' ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-label text-text-tertiary">
                  <AppIcon name="inventory_2" size={32} />
                  <span>选择左侧文件以预览</span>
                </div>
              ) : preview.kind === 'loading' ? (
                <div className="flex h-full items-center justify-center gap-2 text-label text-text-secondary">
                  <AppIcon name="progress_activity" size={18} className="animate-spin" />
                  <span>正在读取条目…</span>
                </div>
              ) : preview.kind === 'text' ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/5 px-3 text-caption text-text-secondary dark:border-white/10">
                    <FileTypeIcon node={fileNodeForEntry(preview.name)} className="h-4 w-4" />
                    <span className="truncate" title={preview.name}>{preview.name}</span>
                  </div>
                  <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-label leading-relaxed text-text-primary selection:bg-blue-200/60 dark:text-[#d4d4d4] dark:selection:bg-blue-500/30">
                    {preview.text}
                  </pre>
                </div>
              ) : preview.kind === 'image' ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/5 px-3 text-caption text-text-secondary dark:border-white/10">
                    <FileTypeIcon node={fileNodeForEntry(preview.name)} className="h-4 w-4" />
                    <span className="truncate" title={preview.name}>{preview.name}</span>
                  </div>
                  <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-100 p-6 dark:bg-[#171717]">
                    <img
                      src={preview.url}
                      alt={preview.name}
                      draggable={false}
                      className="max-h-full max-w-full object-contain shadow-sm"
                    />
                  </div>
                </div>
              ) : preview.kind === 'unsupported' || preview.kind === 'error' ? (
                <div className="flex h-full items-center justify-center p-6">
                  <PreviewFallbackState
                    framed
                    icon={
                      <AppIcon
                        name={preview.kind === 'error' ? 'history' : 'info'}
                        size={28}
                        className={preview.kind === 'error' ? 'text-amber-500' : 'text-primary'}
                      />
                    }
                    title={preview.name}
                    description={preview.message}
                  />
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {listResult && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-dropdown flex items-center gap-2">
          <PreviewMetaPill
            title={
              formattedSize
                ? `压缩包大小 ${formattedSize}`
                : `压缩包格式 ${listResult.format.toUpperCase()}`
            }
          >
            <span className="whitespace-nowrap">
              {listResult.format === 'zip' ? 'ZIP' : 'TAR'}
              {formattedSize ? ` · ${formattedSize}` : ''}
            </span>
          </PreviewMetaPill>
        </div>
      )}
    </div>
  )
}
