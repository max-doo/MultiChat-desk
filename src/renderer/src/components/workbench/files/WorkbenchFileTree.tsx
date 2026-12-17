import { memo, useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  ARCHIVE_ZIP_MAX_BYTES,
  getArchiveFormat,
  getArchiveSubdirName,
  getFileCategory,
  MARKDOWN_EXTENSIONS,
  CREATE_FILE_KIND_DEFAULTS,
  CREATE_FILE_KINDS,
  type WorkbenchCreateFileKind,
  type WorkbenchFileNode
} from '../../../../../shared/types/workbench'
import {
  GIT_BADGE_STYLES,
  mergeGitBadgeCodes,
  resolveFileGitBadge,
  type GitBadgeCode,
  type GitStatusBadgeMeta as GitBadge
} from '../../../utils/gitStatusBadge'
import WorkbenchSearch from './WorkbenchSearch'
import WorkbenchAnnotationsPanel from '../WorkbenchAnnotationsPanel'
import FileTypeIcon from '../FileTypeIcon'
import WorkbenchGitPanel from '../WorkbenchGitPanel'
import WorkbenchVaultPopover from '../WorkbenchVaultPopover'
import WorkbenchWorkspaceSettings from '../WorkbenchWorkspaceSettings'
import { AppIcon, type AppIconName } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
import { Button } from '../../ui/FormControls'
import { requestUploadNodesToAi } from '../workbenchAiEvents'
import { isRunnableScriptFile, runScriptFile } from '../../../services/scriptRunner'
import { useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { useDiffReviewBadges } from '../../../hooks/useDiffReviewBadges'
import {
  isDefaultWorkbenchFolderPath,
  isMultideckPath,
  isMultideckProtectedPath,
  MULTIDECK_INTERNAL_SUBDIRS
} from '../../../../../shared/utils/workbenchDefaultFolders'

const MULTIDECK_INTERNAL_SUBDIR_SET = new Set<string>(MULTIDECK_INTERNAL_SUBDIRS)

/** Git 变更里属于树内硬隐藏路径的条目，不参与父目录徽标汇总。 */
function isTreeHiddenGitPath(filePath: string): boolean {
  const [top, sub] = filePath.replace(/\\/g, '/').split('/')
  if (top === '.git' || top === '.trash') return true
  return top === '.multideck' && Boolean(sub) && MULTIDECK_INTERNAL_SUBDIR_SET.has(sub)
}

/**
 * 基于已加载文件树判断 Markdown 文档是否存在托管附件（`<同级>/assets/<文档名>/` 下至少有 1 个文件）。
 * 零 I/O 且同步返回，避免右键菜单异步跳动；若用户主动在 `.gitignore` 中忽略了 `assets/`，仍可通过工作区设置批量扫描兜底。
 */
function hasManagedDocumentAssets(tree: WorkbenchFileNode[], node: WorkbenchFileNode): boolean {
  if (node.isDirectory) return false
  const ext = `.${node.name.split('.').pop()?.toLowerCase() ?? ''}`
  if (!MARKDOWN_EXTENSIONS.has(ext)) return false
  if (node.path.split('/').includes('assets')) return false

  const slashIdx = node.path.lastIndexOf('/')
  let siblings = tree
  if (slashIdx !== -1) {
    const dirSegments = node.path.slice(0, slashIdx).split('/')
    for (const segment of dirSegments) {
      const dirNode = siblings.find((item) => item.isDirectory && item.name === segment)
      if (!dirNode?.children) return false
      siblings = dirNode.children
    }
  }

  const assetsDir = siblings.find((item) => item.isDirectory && item.name === 'assets')
  const docAssetsDir = assetsDir?.children?.find(
    (item) => item.isDirectory && item.name === node.name
  )
  return Boolean(docAssetsDir?.children?.some((item) => !item.isDirectory))
}

/** 新建节点输入框默认占位名（文件类按类型走 CREATE_FILE_KIND_DEFAULTS），提交时若用户未修改则使用 */
const DEFAULT_FOLDER_NAME = '新建文件夹'
/** 左侧栏窄于该宽度时底栏切换为紧凑模式（隐藏 Git 分支名并收紧留白），确保工作区名称可读 */
const COMPACT_FOOTER_WIDTH_THRESHOLD = 320

// 树加载骨架行型：对齐真实行度量（文件夹 level*14+8 缩进 + 图标位 19px，文件 +24）。
// 缩进差异复刻真实树的嵌套层次，加载完成后版面上移量最小（感知延迟优化）。
const TREE_SKELETON_ROWS: Array<{ level: number; isFile: boolean; width: string }> = [
  { level: 0, isFile: false, width: '52%' },
  { level: 1, isFile: true, width: '45%' },
  { level: 1, isFile: true, width: '58%' },
  { level: 0, isFile: false, width: '38%' },
  { level: 1, isFile: true, width: '62%' },
  { level: 1, isFile: false, width: '44%' },
  { level: 0, isFile: true, width: '55%' }
]

/**
 * 文件树顶部工具栏（搜索/标注/新建/排序/折叠/刷新）。
 * 独立导出供自由工作台文件面板外置到顶行（原型布局：树工具栏与标签页栏同行对齐），
 * 默认态（WorkbenchFileTree 内部）继续内嵌渲染，零回归。
 * compact=true 时按钮 28px/图标 15px，与自由工作台顶行 h-10 规格对齐；默认 32px/20px。
 */
export interface FileTreeToolbarProps {
  isSearchMode: boolean
  isAnnotationsMode: boolean
  searchButtonRef: { current: HTMLButtonElement | null }
  annotationsButtonRef: { current: HTMLButtonElement | null }
  sortMenuRef: { current: HTMLDivElement | null }
  onSearchToggle: () => void
  onAnnotationsToggle: () => void
  onCreateFile: (fileKind?: WorkbenchCreateFileKind) => void
  onCreateFolder: () => void
  isSortMenuOpen: boolean
  setIsSortMenuOpen: (v: boolean | ((prev: boolean) => boolean)) => void
  isRefreshing: boolean
  setIsRefreshing: (v: boolean) => void
  compact?: boolean
  /** 外置模式去掉底部边框与居中约束，由宿主容器控制行边框与对齐 */
  bare?: boolean
  /** 追加到工具栏末尾的额外操作（自由工作台注入收起侧栏按钮） */
  trailing?: React.ReactNode
}

export function FileTreeToolbar({
  isSearchMode,
  isAnnotationsMode,
  searchButtonRef,
  annotationsButtonRef,
  sortMenuRef,
  onSearchToggle,
  onAnnotationsToggle,
  onCreateFile,
  onCreateFolder,
  isSortMenuOpen,
  setIsSortMenuOpen,
  isRefreshing,
  setIsRefreshing,
  compact = false,
  bare = false,
  trailing
}: FileTreeToolbarProps): JSX.Element {
  const fileSort = useWorkbenchStore((s) => s.fileSort)
  const setFileSort = useWorkbenchStore((s) => s.setFileSort)
  const showHiddenFiles = useWorkbenchStore((s) => s.showHiddenFiles)
  const toggleShowHiddenFiles = useWorkbenchStore((s) => s.toggleShowHiddenFiles)
  const collapseAllFolders = useWorkbenchStore((s) => s.collapseAllFolders)
  const loadFileTree = useWorkbenchStore((s) => s.loadFileTree)
  const isLoadingTree = useWorkbenchStore((s) => s.isLoadingTree)
  const btnSize = compact ? 'w-7 h-7' : 'w-8 h-8'
  const iconSize = compact ? 15 : 20
  // 新建入口的弹出菜单：单按钮承载文件三种类型与文件夹，状态本地即可（选中即关闭，无需宿主参与）
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false)
  const createMenuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!isCreateMenuOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) {
        setIsCreateMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsCreateMenuOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isCreateMenuOpen])
  return (
    <div
      className={
        bare
          ? 'h-full px-2 flex items-center gap-1 shrink-0 min-w-0'
          : 'h-12 px-2 border-b border-black/5 dark:border-white/5 flex items-center justify-center gap-1 shrink-0'
      }
    >
      <div className="flex items-center gap-0.5 text-text-secondary">
        <button
          ref={searchButtonRef}
          type="button"
          onClick={onSearchToggle}
          className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 transition-colors ${
            isSearchMode ? 'text-primary bg-black/5 dark:bg-white/10' : ''
          }`}
          title="搜索笔记"
          aria-label="搜索笔记"
        >
          <AppIcon name="search" size={iconSize} />
        </button>
        <button
          ref={annotationsButtonRef}
          type="button"
          onClick={onAnnotationsToggle}
          className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 transition-colors ${
            isAnnotationsMode ? 'text-primary bg-black/5 dark:bg-white/10' : ''
          }`}
          title="全部标注"
          aria-label="全部标注"
        >
          <AppIcon name="annotation" size={iconSize} />
        </button>
        <div className="h-4 w-px mx-0.5 bg-black/10 dark:bg-white/10 shrink-0" aria-hidden="true" />
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsCreateMenuOpen((v) => !v)}
            className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary transition-colors ${
              isCreateMenuOpen ? 'text-primary bg-black/5 dark:bg-white/10' : ''
            }`}
            title="新建"
            aria-label="新建"
          >
            <AppIcon name="add" size={iconSize} />
          </button>
          {isCreateMenuOpen && (
            <div
              ref={createMenuRef}
              className="absolute top-full left-0 mt-1 z-popover min-w-[160px] py-1 liquid-glass-menu rounded-xl text-body context-menu-animate"
            >
              {CREATE_FILE_KINDS.map((kind) => {
                const meta = CREATE_FILE_KIND_DEFAULTS[kind]
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => {
                      setIsCreateMenuOpen(false)
                      onCreateFile(kind)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <CreateFileKindIcon fileKind={kind} />
                    <span>{meta.menuLabel}</span>
                  </button>
                )
              })}
              <div className="my-1 border-t border-black/5 dark:border-white/5" />
              <button
                type="button"
                onClick={() => {
                  setIsCreateMenuOpen(false)
                  onCreateFolder()
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <AppIcon name="create_new_folder" size={19} className="text-amber-500" />
                <span>新建文件夹</span>
              </button>
            </div>
          )}
        </div>
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsSortMenuOpen((v) => !v)}
            className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary transition-colors ${
              isSortMenuOpen ? 'text-primary bg-black/5 dark:bg-white/10' : ''
            }`}
            title="排序方式"
          >
            <AppIcon name="sort" size={iconSize} />
          </button>
          {isSortMenuOpen && (
            <div
              ref={sortMenuRef}
              className="absolute top-full left-0 mt-1 z-popover min-w-[150px] py-1 liquid-glass-menu rounded-xl text-body context-menu-animate"
            >
              {(Object.keys(SORT_LABELS) as SortMenuKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setFileSort({ ...fileSort, key })
                    setIsSortMenuOpen(false)
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="flex-1">{SORT_LABELS[key]}</span>
                  {fileSort.key === key && (
                    <AppIcon name="check" size={19} className="text-primary" />
                  )}
                </button>
              ))}
              <div className="my-1 border-t border-black/5 dark:border-white/5" />
              <button
                type="button"
                onClick={() => {
                  setFileSort({ ...fileSort, order: fileSort.order === 'asc' ? 'desc' : 'asc' })
                  setIsSortMenuOpen(false)
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <AppIcon name={fileSort.order === 'asc' ? 'arrow_upward' : 'arrow_downward'} size={19} className="text-text-secondary" />
                <span className="flex-1">{fileSort.order === 'asc' ? '升序' : '降序'}</span>
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void toggleShowHiddenFiles()}
          aria-pressed={showHiddenFiles}
          className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary transition-colors ${
            showHiddenFiles ? 'text-primary bg-black/5 dark:bg-white/10' : ''
          }`}
          title={showHiddenFiles ? '隐藏工程与环境文件' : '显示隐藏项（依赖、缓存、配置等）'}
          aria-label={showHiddenFiles ? '隐藏工程与环境文件' : '显示隐藏项'}
        >
          <AppIcon name={showHiddenFiles ? 'visibility' : 'visibility_off'} size={iconSize} />
        </button>
        <button
          type="button"
          onClick={collapseAllFolders}
          className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary transition-colors`}
          title="折叠全部"
        >
          <AppIcon name="unfold_less" size={iconSize} />
        </button>
        <button
          type="button"
          onClick={async () => {
            setIsRefreshing(true)
            try {
              await loadFileTree()
            } finally {
              setIsRefreshing(false)
            }
          }}
          className={`${btnSize} flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary transition-colors`}
          title="刷新目录"
        >
          <AppIcon name="refresh" size={iconSize} className={`${isRefreshing || isLoadingTree ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {trailing && <div className="flex-1" />}
      {trailing}
    </div>
  )
}

function resolveMultideckFolderVisual(
  nodePath: string
): { icon: AppIconName; colorClass: string } | null {
  const normalized = nodePath.replace(/\\/g, '/').toLowerCase()
  if (normalized === '.multideck') {
    return { icon: 'folder_managed', colorClass: 'text-slate-500 dark:text-slate-400' }
  }
  if (normalized === '.multideck/image' || normalized === '.multideck/images') {
    return { icon: 'image', colorClass: 'text-sky-500' }
  }
  if (normalized === 'mindmaps' || normalized === '.multideck/mindmap' || normalized === '.multideck/mindmaps') {
    return { icon: 'diagram_flow_horizontal', colorClass: 'text-indigo-500' }
  }
  if (normalized === '.multideck/annotation' || normalized === '.multideck/annotations') {
    return { icon: 'annotation', colorClass: 'text-emerald-500' }
  }
  if (normalized === 'conversations') {
    return { icon: 'forum', colorClass: 'text-cyan-500' }
  }
  return null
}

/**
 * 删除策略：`.multideck` 根与内部状态不可删；`.multideck` 下其余路径都是
 * 用户自己的数据，文件与文件夹一视同仁，可整体回收；其他默认目录在为空时
 * 不破坏任何内容，允许移入回收站。
 */
function isDeletableWorkbenchNode(node: WorkbenchFileNode | null | undefined): boolean {
  if (!node) return false
  if (isMultideckProtectedPath(node.path)) return false
  if (isMultideckPath(node.path)) return true
  if (!node.isDirectory || !isDefaultWorkbenchFolderPath(node.path)) return true
  return Array.isArray(node.children) && node.children.length === 0
}

interface ContextMenuState {

  x: number
  y: number
  node: WorkbenchFileNode | null
}

interface ActionModalState {
  type: 'delete' | 'deleteMulti' | 'cleanImages'
  targetNode: WorkbenchFileNode | null
  defaultValue?: string
  // cleanImages 用：待清理的未引用图片列表
  unreferencedImages?: string[]
  // 删除确认用：即将一起删除的文档标注条数
  annotationCount?: number
}

/**
 * 树内联"新建"输入框状态（VSCode 风格）
 * parentDir 为目标父目录的相对路径，'' 表示根目录
 */
interface InlineCreateState {
  type: 'file' | 'folder'
  parentDir: string
  /** 新建文件的类型（folder 时无意义）；决定占位名、图标与补后缀行为 */
  fileKind?: WorkbenchCreateFileKind
}

interface InlineRenameState {
  node: WorkbenchFileNode
}

/**
 * 计算重命名时的初始选中区间（VSCode 风格：文件选中除去后缀名的基本名，避免用户误删后缀名；文件夹/无后缀文件全选）
 */
export function getRenameSelectionRange(name: string, isDirectory: boolean): [number, number] {
  if (isDirectory) {
    return [0, name.length]
  }
  const lastDot = name.lastIndexOf('.')
  if (lastDot > 0) {
    return [0, lastDot]
  }
  return [0, name.length]
}

interface DragState {
  node: WorkbenchFileNode
  /** 参与拖拽的全部路径（多选时为整组，单选时仅自身） */
  paths: string[]
}

/** 树内剪贴板：记录待粘贴节点的相对路径与剪切/复制模式，用于失效检测 */
interface TreeClipboard {
  paths: string[]
  mode: 'copy' | 'cut'
}

/** 从拖拽/粘贴的 File 对象提取本地绝对路径（Electron：.path 或 webUtils.getPathForFile） */
export function extractLocalPath(file: File): string {
  const legacy = (file as File & { path?: string }).path
  if (legacy) return legacy
  const webUtils = (window as Window & { electron?: { webUtils?: { getPathForFile?: (f: File) => string } } }).electron?.webUtils
  try {
    return webUtils?.getPathForFile?.(file) ?? ''
  } catch {
    return ''
  }
}

/** 收集 DataTransferItemList / FileList 中所有带本地路径的条目 */
export function collectLocalPaths(files: FileList | File[] | null | undefined): string[] {
  if (!files) return []
  const out: string[] = []
  for (const f of Array.from(files)) {
    const p = extractLocalPath(f)
    if (p) out.push(p)
  }
  return out
}

type SortMenuKey = 'name' | 'mtime' | 'size'

const SORT_LABELS: Record<SortMenuKey, string> = {
  name: '名称',
  mtime: '修改时间',
  size: '大小'
}

const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif', '.tiff', '.tif'
])

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

interface TreeSortOption {
  key: SortMenuKey
  order: 'asc' | 'desc'
}

function sortNodeList(nodes: WorkbenchFileNode[], fileSort: TreeSortOption): WorkbenchFileNode[] {
  const { key, order } = fileSort
  const dir = order === 'asc' ? 1 : -1
  return [...nodes].sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1
    if (!a.isDirectory && b.isDirectory) return 1
    if (key === 'name') {
      return dir * NAME_COLLATOR.compare(a.name, b.name)
    }
    if (key === 'mtime') {
      return dir * ((a.mtime ?? 0) - (b.mtime ?? 0))
    }
    // size：目录没有 size 概念，统一按名称排序保持一致体验
    if (!a.isDirectory && !b.isDirectory) {
      const diff = (a.size ?? 0) - (b.size ?? 0)
      if (diff !== 0) return dir * diff
    }
    return NAME_COLLATOR.compare(a.name, b.name)
  })
}

function sortTreeNodes(nodes: WorkbenchFileNode[], fileSort: TreeSortOption): WorkbenchFileNode[] {
  return sortNodeList(nodes, fileSort).map((node) =>
    node.isDirectory && node.children && node.children.length > 0
      ? { ...node, children: sortTreeNodes(node.children, fileSort) }
      : node
  )
}


function getNodeIcon(node: WorkbenchFileNode): { icon: string; color: string } {
  if (node.isDirectory) {
    return { icon: 'folder', color: 'text-amber-500' }
  }

  const ext = (node.extension || '').toLowerCase()

  // .mindmap.md 优先于 markdown：后缀 ext 是 .md，但语义是导图
  if (node.category === 'mindmap' || node.name.toLowerCase().endsWith('.mindmap.md')) {
    return { icon: 'diagram_flow_horizontal', color: 'text-indigo-500 dark:text-indigo-400' }
  }

  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return { icon: 'description', color: 'text-blue-500 dark:text-blue-400' }
  }

  if (IMAGE_EXTENSIONS.has(ext)) {
    return { icon: 'image', color: 'text-purple-500 dark:text-purple-400' }
  }

  if (ext === '.svg') {
    return { icon: 'draw', color: 'text-purple-500 dark:text-purple-400' }
  }

  if (ext === '.drawio' || ext === '.dio') {
    return { icon: 'diagram_flow_vertical', color: 'text-[#F08705]' }
  }

  return { icon: 'draft', color: 'text-text-secondary/70' }
}

/** 新建菜单 / 内联新建输入框的类型图标：与文件树中的类型图标保持一致。 */
function CreateFileKindIcon({ fileKind }: { fileKind: WorkbenchCreateFileKind }): JSX.Element {
  const meta = CREATE_FILE_KIND_DEFAULTS[fileKind]
  if (fileKind === 'markdown') {
    return (
      <AppIcon
        name="description"
        size={19}
        className="shrink-0 text-blue-500 dark:text-blue-400"
      />
    )
  }
  if (fileKind === 'mindmap') {
    return (
      <AppIcon
        name="diagram_flow_horizontal"
        size={19}
        className="shrink-0 text-indigo-500 dark:text-indigo-400"
      />
    )
  }
  if (fileKind === 'drawio') {
    return <AppIcon name="diagram_flow_vertical" size={19} className="shrink-0 text-[#F08705]" />
  }
  return (
    <FileTypeIcon
      node={{
        id: meta.defaultName,
        name: meta.defaultName,
        path: meta.defaultName,
        fullPath: meta.defaultName,
        isDirectory: false,
        extension: meta.extension
      }}
      className="w-[19px] h-[19px] shrink-0"
    />
  )
}

interface InlineCreateInputProps {
  type: 'file' | 'folder'
  level: number
  isCreating: boolean
  fileKind?: WorkbenchCreateFileKind
  onCommit: (value: string) => void
  onCancel: () => void
}

/** 独立管理输入状态的新建输入框，避免键入时重渲染整棵文件树 */
const InlineCreateInput = memo(function InlineCreateInput({
  type,
  level,
  isCreating,
  fileKind = 'markdown',
  onCommit,
  onCancel
}: InlineCreateInputProps): JSX.Element {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cancelledRef = useRef(false)
  const submittedRef = useRef(false)
  const isFile = type === 'file'
  const kindMeta = CREATE_FILE_KIND_DEFAULTS[fileKind]

  useEffect(() => {
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div
      style={{ paddingLeft: `${level * 14 + (isFile ? 24 : 8)}px` }}
      className="flex items-center gap-1.5 py-1 px-2"
    >
      {!isFile && <span className="w-[19px] h-[19px] shrink-0" />}
      {isFile && <CreateFileKindIcon fileKind={fileKind} />}
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (e.nativeEvent.isComposing) return
            e.preventDefault()
            submittedRef.current = true
            onCommit(value)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            cancelledRef.current = true
            onCancel()
          }
        }}
        onBlur={() => {
          if (cancelledRef.current || submittedRef.current) return
          submittedRef.current = true
          onCommit(value)
        }}
        disabled={isCreating}
        placeholder={isFile ? kindMeta.defaultName : DEFAULT_FOLDER_NAME}
        className="flex-1 min-w-0 h-6 px-1.5 rounded-sm border border-primary/70 bg-white dark:bg-gray-900 text-text-primary text-body focus:outline-none focus:ring-1 focus:ring-primary/40"
      />
    </div>
  )
})

interface InlineRenameInputProps {
  initialName: string
  isDirectory: boolean
  isBusy: boolean
  onCommit: (value: string) => void
  onCancel: () => void
}

/** 独立管理输入状态的重命名输入框，避免键入时重渲染整棵文件树 */
const InlineRenameInput = memo(function InlineRenameInput({
  initialName,
  isDirectory,
  isBusy,
  onCommit,
  onCancel
}: InlineRenameInputProps): JSX.Element {
  const [value, setValue] = useState(initialName)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cancelledRef = useRef(false)
  const submittedRef = useRef(false)

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.scrollIntoView({ block: 'nearest' })
      input.focus()
      const [start, end] = getRenameSelectionRange(initialName, isDirectory)
      input.setSelectionRange(start, end)
    })
    return () => cancelAnimationFrame(raf)
  }, [initialName, isDirectory])

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          if (e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          submittedRef.current = true
          onCommit(value)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          cancelledRef.current = true
          onCancel()
        }
      }}
      onBlur={() => {
        if (cancelledRef.current || submittedRef.current) return
        submittedRef.current = true
        onCommit(value)
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      disabled={isBusy}
      className="flex-1 min-w-0 h-6 px-1.5 rounded-sm border border-primary/70 bg-white dark:bg-gray-900 text-text-primary text-body focus:outline-none focus:ring-1 focus:ring-primary/40"
    />
  )
})

interface FileTreeRowProps {
  node: WorkbenchFileNode
  level: number
  isExpanded: boolean
  isSelected: boolean
  isActive: boolean
  revealFlash: boolean
  isRenaming: boolean
  isRenamingBusy: boolean
  isDropTarget: boolean
  isCut: boolean
  gitBadge: GitBadge | null
  hasDiffReview: boolean
  onNodeClick: (e: React.MouseEvent, node: WorkbenchFileNode) => void
  onNodeDoubleClick: (node: WorkbenchFileNode) => void
  onContextMenu: (e: React.MouseEvent, node: WorkbenchFileNode) => void
  onDragStart: (e: React.DragEvent, node: WorkbenchFileNode) => void
  onDragEnd: () => void
  onNodeDragOver: (e: React.DragEvent, node: WorkbenchFileNode) => void
  onNodeDragLeave: (node: WorkbenchFileNode) => void
  onNodeDrop: (e: React.DragEvent, node: WorkbenchFileNode) => void
  onFileDragOver: (e: React.DragEvent, node: WorkbenchFileNode) => void
  onFileDrop: (e: React.DragEvent, node: WorkbenchFileNode) => void
  onCommitRename: (value: string) => void
  onCancelRename: () => void
}

// 仅在名称被截断时设置 title，让 hover tooltip 显示完整文件名
function handleNameMouseEnter(e: React.MouseEvent<HTMLElement>, name: string): void {
  const el = e.currentTarget
  if (el.scrollWidth > el.clientWidth) {
    el.title = name
  } else {
    el.removeAttribute('title')
  }
}

const FileTreeRow = memo(function FileTreeRow({
  node,
  level,
  isExpanded,
  isSelected,
  isActive,
  revealFlash,
  isRenaming,
  isRenamingBusy,
  isDropTarget,
  isCut,
  gitBadge,
  hasDiffReview,
  onNodeClick,
  onNodeDoubleClick,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onNodeDragOver,
  onNodeDragLeave,
  onNodeDrop,
  onFileDragOver,
  onFileDrop,
  onCommitRename,
  onCancelRename
}: FileTreeRowProps): JSX.Element {
  // 仅当前激活文件行订阅 isDirty，编辑器变脏/保存不再重渲染整棵树
  const isDirty = useWorkbenchStore((s) => (isActive && !node.isDirectory ? s.isDirty : false))
  const isHiddenItem = Boolean(node.isHiddenItem)
  const isGitIgnored = Boolean(node.gitIgnored)
  // 剪切中的条目半透明（业界惯例），选择高亮不受影响
  const cutDimClass = isCut && !isRenaming ? 'opacity-50' : ''
  const rowIconDimClass =
    isCut && !isRenaming
      ? 'opacity-50'
      : isHiddenItem && !isActive
      ? 'opacity-50'
      : isGitIgnored && !isActive
      ? 'opacity-65'
      : ''
  const visibilityNote =
    isHiddenItem && isGitIgnored
      ? '隐藏项 · 已从 Git 忽略，不参与版本同步'
      : isHiddenItem
      ? '隐藏项（依赖、缓存或配置文件）'
      : isGitIgnored
      ? '已从 Git 忽略，不参与版本同步'
      : undefined

  const gitBadgeElement = gitBadge && !isGitIgnored && !isHiddenItem ? (
    <span
      className={`ml-auto shrink-0 text-caption font-semibold leading-none ${gitBadge.colorClass}`}
      title={`Git: ${gitBadge.label}`}
    >
      {gitBadge.letter}
    </span>
  ) : null

  if (node.isDirectory) {
    // 默认目录由应用维护，拖拽与后续菜单操作都不应改变它们的位置
    const isDefaultFolder = isDefaultWorkbenchFolderPath(node.path)
    const isManagedAssetsDir = node.path.split('/').includes('assets')
    const isAssetsDirRoot = node.path.split('/').pop() === 'assets'
    const multideckVisual = resolveMultideckFolderVisual(node.path)
    const normalizedFolderPath = node.path.replace(/\\/g, '/').toLowerCase()
    const usesMutedFolderLabel =
      normalizedFolderPath === '.multideck' || normalizedFolderPath.startsWith('.multideck/')
    const baseFolderTitle = isManagedAssetsDir
      ? '附件目录：文档图片等资产由应用自动管理'
      : multideckVisual
      ? '应用数据目录：标注等数据由应用自动管理'
      : undefined
    const folderTitle = baseFolderTitle && visibilityNote
      ? `${baseFolderTitle} · ${visibilityNote}`
      : baseFolderTitle ?? visibilityNote

    return (
      <div
        draggable={!isDefaultFolder && !isRenaming}
        data-folder-node={node.path}
        onDragStart={(e) => onDragStart(e, node)}
        onDragEnd={onDragEnd}
        onDragOver={(e) => onNodeDragOver(e, node)}
        onDragLeave={() => onNodeDragLeave(node)}
        onDrop={(e) => onNodeDrop(e, node)}
        onContextMenu={(e) => {
          if (isRenaming) return
          onContextMenu(e, node)
        }}
        onClick={(e) => {
          if (isRenaming) return
          onNodeClick(e, node)
        }}
        title={folderTitle}
        style={{ paddingLeft: `${level * 14 + 8}px` }}
        className={`select-none flex items-center gap-1.5 py-1 px-2 rounded-md cursor-pointer text-body transition-colors group ${
          isDropTarget
            ? 'bg-primary-fill/15 ring-1 ring-inset ring-primary/50'
            : isSelected || isRenaming
            ? 'bg-black/10 dark:bg-white/10'
            : 'hover:bg-black/5 dark:hover:bg-white/5'
        } text-text-primary ${revealFlash ? 'mc-tree-reveal-flash' : ''}`}
      >
        <AppIcon
          name={isExpanded ? 'expand_more' : 'chevron_right'}
          size={19}
          className="text-text-secondary transition-transform duration-150 shrink-0"
        />
        {isRenaming ? (
          <InlineRenameInput
            initialName={node.name}
            isDirectory={true}
            isBusy={isRenamingBusy}
            onCommit={onCommitRename}
            onCancel={onCancelRename}
          />
        ) : (
          <>
            {multideckVisual && (
              <AppIcon
                name={multideckVisual.icon}
                size={15}
                className={`shrink-0 ${multideckVisual.colorClass} ${rowIconDimClass}`}
              />
            )}
            {isAssetsDirRoot && (
              <AppIcon name="attachment" size={15} className={`shrink-0 text-slate-400 ${rowIconDimClass}`} />
            )}
            <span
              className={`truncate min-w-0 font-medium ${cutDimClass} ${
                isHiddenItem
                  ? 'text-text-secondary/60'
                  : usesMutedFolderLabel || isGitIgnored
                  ? 'text-text-secondary/75'
                  : ''
              }`}
              onMouseEnter={(e) => handleNameMouseEnter(e, node.name)}
            >
              {node.name}
            </span>
            {gitBadgeElement}
          </>
        )}
      </div>
    )
  }

  const ext = (node.extension || '').toLowerCase()
  const useAppIcon =
    MARKDOWN_EXTENSIONS.has(ext) ||
    IMAGE_EXTENSIONS.has(ext) ||
    ext === '.svg' ||
    ext === '.drawio' ||
    ext === '.dio'
  const iconVisual = useAppIcon ? getNodeIcon(node) : null

  return (
    <div
      data-file-node={node.path}
      draggable={!isRenaming}
      onDragStart={(e) => onDragStart(e, node)}
      onDragEnd={onDragEnd}
      onDragOver={(e) => onFileDragOver(e, node)}
      onDrop={(e) => onFileDrop(e, node)}
      onContextMenu={(e) => {
        if (isRenaming) return
        onContextMenu(e, node)
      }}
      onClick={(e) => {
        if (isRenaming) return
        onNodeClick(e, node)
      }}
      onDoubleClick={(e) => {
        if (isRenaming) return
        e.stopPropagation()
        onNodeDoubleClick(node)
      }}
      title={visibilityNote}
      style={{ paddingLeft: `${level * 14 + 24}px` }}
      className={`flex items-center gap-1.5 py-1 px-2 rounded-md cursor-pointer text-body transition-colors group select-none ${
        isActive
          ? 'bg-blue-500/10 dark:bg-blue-500/20 text-primary dark:text-blue-400 font-medium'
          : isSelected || isRenaming
          ? 'bg-black/10 dark:bg-white/10 text-text-primary'
          : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/5'
      } ${revealFlash ? 'mc-tree-reveal-flash' : ''}`}
    >
      {iconVisual ? (
        <AppIcon name={iconVisual.icon} size={19} className={`shrink-0 ${iconVisual.color} ${rowIconDimClass}`} />
      ) : (
        <span className={rowIconDimClass}>
          <FileTypeIcon node={node} className="w-[19px] h-[19px] shrink-0" />
        </span>
      )}
      {isRenaming ? (
        <InlineRenameInput
          initialName={node.name}
          isDirectory={false}
          isBusy={isRenamingBusy}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
        />
      ) : (
        <>
          <span
            className={`truncate flex-1 ${cutDimClass} ${
              !isActive && isHiddenItem
                ? 'text-text-secondary/60'
                : !isActive && isGitIgnored
                ? 'text-text-secondary/75'
                : ''
            }`}
            onMouseEnter={(e) => handleNameMouseEnter(e, node.name)}
          >
            {node.name}
          </span>
          {isActive && isDirty && (
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" title="未保存的修改" />
          )}
          {hasDiffReview && (
            <span className="w-1.5 h-1.5 rounded-full bg-violet-500 shrink-0" />
          )}
          {gitBadgeElement}
        </>
      )}
    </div>
  )
})

type VisibleTreeRow =
  | { kind: 'node'; node: WorkbenchFileNode; level: number; isExpanded: boolean }
  | { kind: 'inlineCreate'; key: string; type: 'file' | 'folder'; fileKind?: WorkbenchCreateFileKind; level: number }
  | { kind: 'loading'; key: string; level: number }
  | { kind: 'truncated'; key: string; count: number; level: number }
  | { kind: 'empty'; key: string; level: number }

export type FileTreeSidebarMode = 'tree' | 'search' | 'annotations'

export interface WorkbenchFileTreeControlledProps {
  /** 隐藏内嵌顶部工具栏（自由工作台外置到顶行时使用，配合受控 props） */
  hideToolbar?: boolean
  /** 受控侧栏模式：传入后替代内部 state（搜索/标注面板锚点 refs 随之由宿主持有） */
  sidebarMode?: FileTreeSidebarMode
  setSidebarMode?: React.Dispatch<React.SetStateAction<FileTreeSidebarMode>>
  isSortMenuOpen?: boolean
  setIsSortMenuOpen?: (v: boolean | ((prev: boolean) => boolean)) => void
  searchButtonRef?: { current: HTMLButtonElement | null }
  annotationsButtonRef?: { current: HTMLButtonElement | null }
  sortMenuRef?: { current: HTMLDivElement | null }
  /** 外置工具栏模式下，宿主需要触发新建文件/文件夹：树挂载后向此 ref 注册 beginInlineCreate */
  registerBeginCreate?: (fn: ((type: 'file' | 'folder', fileKind?: WorkbenchCreateFileKind) => void) | null) => void
}

function WorkbenchFileTree(props: WorkbenchFileTreeControlledProps): JSX.Element {
  const { hideToolbar = false } = props
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const workspaceName = useWorkbenchStore((s) => s.workspaceName)
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const expandedFolderIds = useWorkbenchStore((s) => s.expandedFolderIds)
  const isLoadingTree = useWorkbenchStore((s) => s.isLoadingTree)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const leftPaneWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const isCompactFooter = leftPaneWidth < COMPACT_FOOTER_WIDTH_THRESHOLD
  const gitChanges = useWorkbenchStore((s) => (s.gitStatus?.isRepository ? s.gitStatus.changes : null))
  const diffReviewBadges = useDiffReviewBadges(workspacePath)

  const toggleFolder = useWorkbenchStore((s) => s.toggleFolder)
  const openFile = useWorkbenchStore((s) => s.openFile)
  const createFile = useWorkbenchStore((s) => s.createFile)
  const createFolder = useWorkbenchStore((s) => s.createFolder)
  const renameNode = useWorkbenchStore((s) => s.renameNode)
  const deleteNode = useWorkbenchStore((s) => s.deleteNode)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const showNotice = useWorkbenchStore((s) => s.showNotice)
  const fileSort = useWorkbenchStore((s) => s.fileSort)
  const moveNodes = useWorkbenchStore((s) => s.moveNodes)
  const findUnreferencedImages = useWorkbenchStore((s) => s.findUnreferencedImages)
  const deleteNodes = useWorkbenchStore((s) => s.deleteNodes)
  const importExternalItems = useWorkbenchStore((s) => s.importExternalItems)
  const moveExternalItems = useWorkbenchStore((s) => s.moveExternalItems)
  const moveToWorkspace = useWorkbenchStore((s) => s.moveToWorkspace)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const defaultWorkspacePath = useWorkbenchStore((s) => s.defaultWorkspacePath)
  const setDraggingNodes = useWorkbenchStore((s) => s.setDraggingNodes)
  // 脚本运行仅文档工作台开放（依赖侧边终端面板）；自由工作台文件面板不显示该菜单项
  const supportsScriptRun = useWorkbenchStore((s) => s.supportsWebTabs)

  // 受控/非受控双模式：宿主（自由工作台文件面板）需把工具栏外置到顶行时接管这些状态，
  // legacy 工作台不传 props 则继续走内部 state，行为零变化。
  const [internalSidebarMode, internalSetSidebarMode] = useState<'tree' | 'search' | 'annotations'>('tree')
  const sidebarMode = props.sidebarMode ?? internalSidebarMode
  const setSidebarMode = props.setSidebarMode ?? internalSetSidebarMode
  const isSearchMode = sidebarMode === 'search'
  const isAnnotationsMode = sidebarMode === 'annotations'
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [actionModal, setActionModal] = useState<ActionModalState | null>(null)
  const [inlineCreate, setInlineCreate] = useState<InlineCreateState | null>(null)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null)
  const [isRootDropActive, setIsRootDropActive] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [anchorPath, setAnchorPath] = useState<string | null>(null)
  const [treeClipboard, setTreeClipboard] = useState<TreeClipboard | null>(null)
  const [isVaultMenuOpen, setIsVaultMenuOpen] = useState(false)
  const [isMoveMenuOpen, setIsMoveMenuOpen] = useState(false)
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; maxHeight?: number; flippedY?: boolean } | null>(null)
  const [moveMenuPos, setMoveMenuPos] = useState<{ left: number; top: number; maxHeight: number; flippedX?: boolean } | null>(null)
  const [createMenuPos, setCreateMenuPos] = useState<{ left: number; top: number; maxHeight: number; flippedX?: boolean } | null>(null)

  const [isWorkspaceSettingsOpen, setIsWorkspaceSettingsOpen] = useState(false)
  const [internalIsSortMenuOpen, internalSetIsSortMenuOpen] = useState(false)
  const isSortMenuOpen = props.isSortMenuOpen ?? internalIsSortMenuOpen
  const setIsSortMenuOpen = props.setIsSortMenuOpen ?? internalSetIsSortMenuOpen
  const [isCreating, setIsCreating] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null)
  const [isRenamingBusy, setIsRenamingBusy] = useState(false)
  const [isCleaningImages, setIsCleaningImages] = useState(false)
  const [extractingArchivePath, setExtractingArchivePath] = useState<string | null>(null)
  const internalSearchButtonRef = useRef<HTMLButtonElement | null>(null)
  const internalAnnotationsButtonRef = useRef<HTMLButtonElement | null>(null)
  const searchButtonRef = props.searchButtonRef ?? internalSearchButtonRef
  const annotationsButtonRef = props.annotationsButtonRef ?? internalAnnotationsButtonRef
  const isRenamingBusyRef = useRef(false)
  const isCreatingRef = useRef(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const moveTriggerRef = useRef<HTMLDivElement | null>(null)
  const moveMenuRef = useRef<HTMLDivElement | null>(null)
  const createTriggerRef = useRef<HTMLDivElement | null>(null)
  const createMenuRef = useRef<HTMLDivElement | null>(null)
  // 子菜单 portal 到 body 后与触发项不再是 DOM 父子，移出触发项用短延迟关闭；
  // 指针斜向进入子菜单或穿过间隙时，由子菜单/触发项的 mouseenter 取消这次关闭
  const moveCloseTimerRef = useRef<number | null>(null)
  const workspaceButtonRef = useRef<HTMLButtonElement | null>(null)
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null)
  const internalSortMenuRef = useRef<HTMLDivElement | null>(null)
  const sortMenuRef = props.sortMenuRef ?? internalSortMenuRef

  const cancelMoveMenuClose = useCallback(() => {
    if (moveCloseTimerRef.current !== null) {
      window.clearTimeout(moveCloseTimerRef.current)
      moveCloseTimerRef.current = null
    }
  }, [])

  const closeMoveMenuNow = useCallback(() => {
    cancelMoveMenuClose()
    setIsMoveMenuOpen(false)
  }, [cancelMoveMenuClose])

  const scheduleMoveMenuClose = useCallback(() => {
    cancelMoveMenuClose()
    moveCloseTimerRef.current = window.setTimeout(() => {
      moveCloseTimerRef.current = null
      setIsMoveMenuOpen(false)
    }, 250)
  }, [cancelMoveMenuClose])

  // 「新建」级联与「移动到其他工作区」级联互斥（触发条件不重叠），共用同一个延迟关闭计时器
  const closeCreateMenuNow = useCallback(() => {
    cancelMoveMenuClose()
    setIsCreateMenuOpen(false)
  }, [cancelMoveMenuClose])

  const scheduleCreateMenuClose = useCallback(() => {
    cancelMoveMenuClose()
    moveCloseTimerRef.current = window.setTimeout(() => {
      moveCloseTimerRef.current = null
      setIsCreateMenuOpen(false)
    }, 250)
  }, [cancelMoveMenuClose])

  const fileTreeRef = useRef(fileTree)
  fileTreeRef.current = fileTree
  const selectedPathsRef = useRef(selectedPaths)
  selectedPathsRef.current = selectedPaths
  const anchorPathRef = useRef(anchorPath)
  anchorPathRef.current = anchorPath
  const dragStateRef = useRef(dragState)
  dragStateRef.current = dragState
  const inlineCreateRef = useRef(inlineCreate)
  inlineCreateRef.current = inlineCreate
  const inlineRenameRef = useRef(inlineRename)
  inlineRenameRef.current = inlineRename

  // 切换工作区/文件树刷新时清理失效选中与内联命名态
  useEffect(() => {
    setSelectedPaths(new Set())
    setAnchorPath(null)
    setTreeClipboard(null)
    setInlineCreate(null)
    setInlineRename(null)
  }, [workspacePath])

  // ── 「在文件树中显示」（Markdown 图片等外部发起）──
  // 消费 store 的一次性 pendingTreeReveal：展开祖先目录、切出搜索/标注模式、
  // 滚动到目标行并短暂闪烁。侧栏收起时树未挂载，pending 留在 store 中，
  // 由展开后的重新挂载消费——这正是不用一次性事件而用 store 态的原因。
  // 侧栏收起态的展开由常驻 pane 宿主负责（WorkbenchPage / FreeFilePaneContent），
  // 树卸载期间自己看不到 pending 态。
  const revealFlashTimeoutRef = useRef<number | null>(null)
  const revealScrollTimeoutRef = useRef<number | null>(null)
  const [revealFlash, setRevealFlash] = useState<string | null>(null)
  const treeBodyRef = useRef<HTMLDivElement | null>(null)
  const clearRevealTimers = useCallback(() => {
    if (revealFlashTimeoutRef.current !== null) {
      window.clearTimeout(revealFlashTimeoutRef.current)
      revealFlashTimeoutRef.current = null
    }
    if (revealScrollTimeoutRef.current !== null) {
      window.clearTimeout(revealScrollTimeoutRef.current)
      revealScrollTimeoutRef.current = null
    }
  }, [])
  useEffect(() => clearRevealTimers, [clearRevealTimers])

  const pendingTreeReveal = useWorkbenchStore((s) => s.pendingTreeReveal)
  useEffect(() => {
    if (!pendingTreeReveal) return
    // 消费语义：立即清空，后续失败也不重放（用户可再次触发）
    wbStoreApi.setState({ pendingTreeReveal: null })
    if (Date.now() - pendingTreeReveal.requestedAt > 10_000) return
    clearRevealTimers()

    const targetPath = pendingTreeReveal.path
    const api = wbStoreApi
    const treeHasNode = (nodes: WorkbenchFileNode[], path: string): boolean =>
      nodes.some((n) => n.path === path || (n.children ? treeHasNode(n.children, path) : false))

    // 目标不在当前树快照（可能是刚落盘的图片，watcher 尚未刷新）时先补一次 loadFileTree；
    // 文件树过滤掉的隐藏路径（如 .multideck 内部）刷完仍找不到，给出明确的失败反馈。
    void (async () => {
      if (!treeHasNode(api.getState().fileTree, targetPath)) {
        await api.getState().loadFileTree()
      }
      if (!treeHasNode(api.getState().fileTree, targetPath)) {
        api.setState({ error: '该文件不在当前工作区文件树中，无法定位' })
        return
      }

      if (sidebarMode !== 'tree') setSidebarMode('tree')
      api.getState().expandAncestorsOf(targetPath)
      setRevealFlash(targetPath)

      const scrollToTarget = (attempt: number): void => {
        // 限定本树容器内查找：自由工作台同 vault 双开时，document 裸查会命中另一棵树的行
        const el = treeBodyRef.current?.querySelector(`[data-file-node="${CSS.escape(targetPath)}"]`)
        if (el) {
          el.scrollIntoView({ block: 'center' })
          return
        }
        // 展开/切模式/（可能的）侧栏展开需要一到数帧落 DOM，重试窗口给足余量
        if (attempt < 10) {
          revealScrollTimeoutRef.current = window.setTimeout(() => scrollToTarget(attempt + 1), 60)
        }
      }
      revealScrollTimeoutRef.current = window.setTimeout(() => scrollToTarget(0), 50)
      revealFlashTimeoutRef.current = window.setTimeout(() => {
        revealFlashTimeoutRef.current = null
        setRevealFlash(null)
      }, 1800)
    })()
  }, [pendingTreeReveal, wbStoreApi, sidebarMode, setSidebarMode, clearRevealTimers])

  const handleSearchToggle = useCallback(() => {
    if (!isSearchMode) {
      setSidebarMode('search')
      return
    }

    const searchInput = document.querySelector<HTMLInputElement>('[data-workbench-search-input]')
    searchInput?.focus()
  }, [isSearchMode])

  const closeSearch = useCallback(() => {
    setSidebarMode('tree')
    requestAnimationFrame(() => searchButtonRef.current?.focus())
  }, [])

  const handleAnnotationsToggle = useCallback(() => {
    setSidebarMode((prev) => (prev === 'annotations' ? 'tree' : 'annotations'))
  }, [])

  const closeAnnotations = useCallback(() => {
    setSidebarMode('tree')
    requestAnimationFrame(() => annotationsButtonRef.current?.focus())
  }, [])

  // 外部动作（修改摘要卡片 / 工具调用文件名）打开文件后，让树跟随定位：
  // openFile 已展开祖先目录，这里等 DOM 更新后把节点滚进视野。
  useEffect(() => {
    if (!activeFilePath || sidebarMode !== 'tree') return
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector(`[data-file-node="${CSS.escape(activeFilePath)}"]`)
      el?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(raf)
  }, [activeFilePath, sidebarMode, fileTree])

  // 文件树重扫后校验剪贴板快照：复制过的节点可能已被删除/移动，逐条剔除失效项
  useEffect(() => {
    setTreeClipboard((prev) => {
      if (!prev) return prev
      const alive = new Set<string>()
      const walk = (nodes: WorkbenchFileNode[]): void => {
        for (const n of nodes) {
          alive.add(n.path)
          if (n.children) walk(n.children)
        }
      }
      walk(fileTree)
      const paths = prev.paths.filter((p) => alive.has(p))
      if (!paths.length) return null
      if (paths.length === prev.paths.length) return prev
      return { ...prev, paths }
    })
  }, [fileTree])

  // 右键菜单定位：绘制前按真实尺寸裁剪到窗口安全边距内，靠底部时优先向上展开
  useLayoutEffect(() => {
    if (!contextMenu || !menuRef.current) {
      setMenuPos(null)
      return
    }
    const EDGE = 8
    const rect = menuRef.current.getBoundingClientRect()
    const maxH = Math.max(120, window.innerHeight - EDGE * 2)
    const effectiveHeight = Math.min(rect.height, maxH)
    const left = Math.max(EDGE, Math.min(contextMenu.x, window.innerWidth - rect.width - EDGE))
    let top = contextMenu.y
    if (top + effectiveHeight + EDGE > window.innerHeight) {
      const flippedTop = contextMenu.y - effectiveHeight
      top =
        flippedTop >= EDGE
          ? flippedTop
          : Math.max(EDGE, window.innerHeight - effectiveHeight - EDGE)
    }
    setMenuPos({
      left,
      top,
      maxHeight: rect.height > maxH ? maxH : undefined,
      flippedY: top < contextMenu.y - 8
    })
  }, [contextMenu])

  // "移动到其他工作区"子菜单定位：同样按真实尺寸贴合触发项并防溢出视口
  useLayoutEffect(() => {
    if (!contextMenu || !isMoveMenuOpen || !moveTriggerRef.current || !moveMenuRef.current) {
      setMoveMenuPos(null)
      return
    }
    const EDGE = 8
    const triggerRect = moveTriggerRef.current.getBoundingClientRect()
    const subRect = moveMenuRef.current.getBoundingClientRect()
    const maxHeight = Math.min(280, Math.max(120, window.innerHeight - EDGE * 2))
    const effectiveHeight = Math.min(subRect.height, maxHeight)
    const flippedX = triggerRect.right + subRect.width + EDGE > window.innerWidth
    const left = !flippedX
      ? triggerRect.right
      : Math.max(EDGE, triggerRect.left - subRect.width)
    const top = Math.max(
      EDGE,
      Math.min(triggerRect.top - 4, window.innerHeight - effectiveHeight - EDGE)
    )
    setMoveMenuPos({ left, top, maxHeight, flippedX })
  }, [contextMenu, isMoveMenuOpen, menuPos])

  // 右键菜单关闭或组件卸载时，清掉子菜单挂起的延迟关闭
  useEffect(() => {
    if (!contextMenu) cancelMoveMenuClose()
    return cancelMoveMenuClose
  }, [contextMenu, cancelMoveMenuClose])

  // 「新建」子菜单定位：与「移动到其他工作区」同一套贴合触发项的测量逻辑
  useLayoutEffect(() => {
    if (!contextMenu || !isCreateMenuOpen || !createTriggerRef.current || !createMenuRef.current) {
      setCreateMenuPos(null)
      return
    }
    const EDGE = 8
    const triggerRect = createTriggerRef.current.getBoundingClientRect()
    const subRect = createMenuRef.current.getBoundingClientRect()
    const maxHeight = Math.min(280, Math.max(120, window.innerHeight - EDGE * 2))
    const effectiveHeight = Math.min(subRect.height, maxHeight)
    const flippedX = triggerRect.right + subRect.width + EDGE > window.innerWidth
    const left = !flippedX
      ? triggerRect.right
      : Math.max(EDGE, triggerRect.left - subRect.width)
    const top = Math.max(
      EDGE,
      Math.min(triggerRect.top - 4, window.innerHeight - effectiveHeight - EDGE)
    )
    setCreateMenuPos({ left, top, maxHeight, flippedX })
  }, [contextMenu, isCreateMenuOpen, menuPos])

  useEffect(() => {
    if (!contextMenu) return
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node
      const inMenu = menuRef.current?.contains(target)
      const inSubmenu = moveMenuRef.current?.contains(target)
      const inCreateSubmenu = createMenuRef.current?.contains(target)
      if (!inMenu && !inSubmenu && !inCreateSubmenu) setContextMenu(null)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [contextMenu])

  useEffect(() => {
    if (!isSortMenuOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setIsSortMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSortMenuOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isSortMenuOpen])

  const sortedFileTree = useMemo(() => sortTreeNodes(fileTree, fileSort), [fileTree, fileSort])

  const gitFileBadges = useMemo(() => {
    const map = new Map<string, GitBadge>()
    if (!gitChanges) return map
    for (const change of gitChanges) {
      if (!isTreeHiddenGitPath(change.path)) {
        map.set(change.path, resolveFileGitBadge(change))
      }
      if (change.oldPath && !isTreeHiddenGitPath(change.oldPath) && !map.has(change.oldPath)) {
        map.set(change.oldPath, resolveFileGitBadge(change))
      }
    }
    return map
  }, [gitChanges])

  const gitDirBadges = useMemo(() => {
    const dirCodes = new Map<string, Set<GitBadgeCode>>()
    for (const [filePath, badge] of gitFileBadges) {
      const lastSlash = filePath.lastIndexOf('/')
      let dir = lastSlash === -1 ? '' : filePath.slice(0, lastSlash)
      while (dir) {
        let codes = dirCodes.get(dir)
        if (!codes) {
          codes = new Set()
          dirCodes.set(dir, codes)
        }
        codes.add(badge.letter)
        const idx = dir.lastIndexOf('/')
        dir = idx === -1 ? '' : dir.slice(0, idx)
      }
    }
    const map = new Map<string, GitBadge>()
    for (const [dir, codes] of dirCodes) {
      const code = mergeGitBadgeCodes(codes)
      if (!code) continue
      map.set(dir, GIT_BADGE_STYLES[code])
    }
    return map
  }, [gitFileBadges])

  const moveTargets = useMemo(() => {
    const seen = new Set<string>()
    const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const current = workspacePath ? normalize(workspacePath) : ''
    const out: Array<{ path: string; name: string }> = []
    for (const candidate of [defaultWorkspacePath, ...recentWorkspaces]) {
      if (!candidate || !candidate.trim()) continue
      const key = normalize(candidate)
      if (key === current || seen.has(key)) continue
      seen.add(key)
      out.push({ path: candidate, name: candidate.split(/[/\\]/).filter(Boolean).pop() || candidate })
    }
    return out
  }, [defaultWorkspacePath, recentWorkspaces, workspacePath])

  const flatVisibleNodes = useMemo(() => {
    const out: WorkbenchFileNode[] = []
    const walk = (nodes: WorkbenchFileNode[]) => {
      for (const n of nodes) {
        out.push(n)
        if (n.isDirectory && expandedFolderIds.has(n.id) && !n.lazyChildren && n.children) {
          walk(n.children)
        }
      }
    }
    walk(sortedFileTree)
    return out
  }, [sortedFileTree, expandedFolderIds])

  const flatVisibleNodesRef = useRef(flatVisibleNodes)
  flatVisibleNodesRef.current = flatVisibleNodes

  const visibleRows = useMemo<VisibleTreeRow[]>(() => {
    const rows: VisibleTreeRow[] = []
    // 内联新建输入框插入到同级列表的排序边界（VSCode 语义）：
    // 文件 → 目录区之后、第一个文件之前；文件夹 → 目录区开头（dirs-first 排序下即其最终位置附近），
    // 避免输入框孤零零钉在整段兄弟节点最顶上。
    const inlineInsertIndex = (siblings: WorkbenchFileNode[]): number => {
      if (!inlineCreate) return -1
      if (inlineCreate.type === 'folder') return 0
      const firstFileIdx = siblings.findIndex((s) => !s.isDirectory)
      return firstFileIdx === -1 ? siblings.length : firstFileIdx
    }
    const inlineRowFor = (level: number, parentKey: string): VisibleTreeRow => ({
      kind: 'inlineCreate',
      key: `__create_${parentKey}__`,
      type: inlineCreate!.type,
      fileKind: inlineCreate!.fileKind,
      level
    })
    const walk = (nodes: WorkbenchFileNode[], level: number): void => {
      const showInlineHere = inlineCreate !== null && (
        (level === 0 && inlineCreate.parentDir === '') ||
        (nodes.length > 0 && inlineCreate.parentDir === nodes[0].path.split('/').slice(0, -1).join('/'))
      )
      const insertAt = showInlineHere ? inlineInsertIndex(nodes) : -1
      for (let i = 0; i < nodes.length; i += 1) {
        if (i === insertAt) rows.push(inlineRowFor(level, level === 0 ? 'root' : nodes[0].path.split('/').slice(0, -1).join('/')))
        const n = nodes[i]
        const isExpanded = n.isDirectory && expandedFolderIds.has(n.id)
        rows.push({ kind: 'node', node: n, level, isExpanded })
        if (isExpanded) {
          const childHasInline = inlineCreate !== null && inlineCreate.parentDir === n.path
          if (n.lazyChildren) {
            rows.push({ kind: 'loading', key: `__loading_${n.path}__`, level: level + 1 })
          } else if (n.children && n.children.length > 0) {
            walk(n.children, level + 1)
            if (n.truncatedCount && n.truncatedCount > 0) {
              rows.push({
                kind: 'truncated',
                key: `__truncated_${n.path}__`,
                count: n.truncatedCount,
                level: level + 1
              })
            }
          } else if (childHasInline) {
            rows.push(inlineRowFor(level + 1, n.path))
          } else {
            rows.push({ kind: 'empty', key: `__empty_${n.path}__`, level: level + 1 })
          }
        }
      }
      if (insertAt >= nodes.length) rows.push(inlineRowFor(level, level === 0 ? 'root' : nodes[0].path.split('/').slice(0, -1).join('/')))
    }
    walk(sortedFileTree, 0)
    return rows
  }, [sortedFileTree, expandedFolderIds, inlineCreate])

  const handleNodeClick = useCallback(
    (e: React.MouseEvent, node: WorkbenchFileNode) => {
      const isCtrl = e.ctrlKey || e.metaKey
      const isShift = e.shiftKey
      const currentAnchor = anchorPathRef.current
      const visible = flatVisibleNodesRef.current

      if (isShift && currentAnchor) {
        const ai = visible.findIndex((n) => n.path === currentAnchor)
        const bi = visible.findIndex((n) => n.path === node.path)
        if (ai !== -1 && bi !== -1) {
          const [lo, hi] = ai < bi ? [ai, bi] : [bi, ai]
          const range = visible.slice(lo, hi + 1).map((n) => n.path)
          setSelectedPaths(new Set(range))
        } else {
          setSelectedPaths(new Set([node.path]))
          setAnchorPath(node.path)
        }
      } else if (isCtrl) {
        setSelectedPaths((prev) => {
          const next = new Set(prev)
          if (next.has(node.path)) next.delete(node.path)
          else next.add(node.path)
          return next
        })
        setAnchorPath(node.path)
      } else {
        setSelectedPaths(new Set([node.path]))
        setAnchorPath(node.path)
      }

      if (node.isDirectory) {
        if (!isCtrl && !isShift) toggleFolder(node.id)
      } else {
        if (!isCtrl && !isShift) void openFile(node.path, { preview: true })
      }
    },
    [toggleFolder, openFile]
  )

  const handleNodeDoubleClick = useCallback(
    (node: WorkbenchFileNode) => {
      if (!node.isDirectory) {
        void openFile(node.path, { forcePermanent: true })
      }
    },
    [openFile]
  )

  const expandAncestors = useCallback((dirPaths: Iterable<string>) => {
    const state = wbStoreApi.getState()
    const next = new Set(state.expandedFolderIds)
    const toExpand: string[] = []
    for (const dirPath of Array.from(dirPaths)) {
      let p: string | null = dirPath
      while (p) {
        next.add(p)
        toExpand.push(p)
        const idx = p.lastIndexOf('/')
        p = idx === -1 ? null : p.slice(0, idx)
      }
    }
    wbStoreApi.setState({ expandedFolderIds: next })
    if (toExpand.length > 0) {
      const checkLazy = (nodes: WorkbenchFileNode[], target: string): WorkbenchFileNode | null => {
        for (const n of nodes) {
          if (n.path === target) return n
          if (n.isDirectory && n.children && target.startsWith(`${n.path}/`)) {
            const hit = checkLazy(n.children, target)
            if (hit) return hit
          }
        }
        return null
      }
      for (const dir of new Set(toExpand)) {
        const hit = checkLazy(state.fileTree, dir)
        if (hit?.isDirectory && hit.lazyChildren) {
          void state.loadDirectoryChildren(hit.path)
        }
      }
    }
  }, [wbStoreApi])

  const resolveParentDir = useCallback(
    (node: WorkbenchFileNode | null): string => {
      if (node) {
        if (node.isDirectory) return node.path
        const idx = node.path.lastIndexOf('/')
        return idx === -1 ? '' : node.path.slice(0, idx)
      }
      // 无右键上下文时：跟随最后一个选中项（VSCode 语义）
      const currentAnchor = anchorPathRef.current
      const visible = flatVisibleNodesRef.current
      const activePath = wbStoreApi.getState().activeFilePath
      const anchor =
        currentAnchor && visible.find((n) => n.path === currentAnchor)
          ? visible.find((n) => n.path === currentAnchor)!
          : activePath
          ? visible.find((n) => n.path === activePath) ?? null
          : null
      if (anchor) {
        if (anchor.isDirectory) return anchor.path
        const idx = anchor.path.lastIndexOf('/')
        return idx === -1 ? '' : anchor.path.slice(0, idx)
      }
      return ''
    },
    []
  )

  const beginInlineCreate = useCallback(
    (type: 'file' | 'folder', contextNode: WorkbenchFileNode | null, fileKind?: WorkbenchCreateFileKind, forceRoot?: boolean) => {
      setSidebarMode('tree')
      setInlineRename(null)
      // forceRoot：树空白区属于根容器本身（VSCode 语义），新建/粘贴直接落根目录，
      // 不走"跟随最后选中项/当前打开文件"的兜底——该兜底只服务顶部工具栏与键盘操作
      const parentDir = forceRoot ? '' : resolveParentDir(contextNode)
      if (parentDir) {
        expandAncestors([parentDir])
      }
      setInlineCreate({ type, parentDir, fileKind })
    },
    [resolveParentDir, expandAncestors]
  )

  const cancelInlineCreate = useCallback(() => {
    setInlineCreate(null)
  }, [])

  // 外置工具栏桥接：宿主（自由工作台文件面板）经 registerBeginCreate 拿到触发器，
  // 卸载时归位 null，避免悬挂引用。
  useEffect(() => {
    if (!props.registerBeginCreate) return
    props.registerBeginCreate((type, fileKind) => beginInlineCreate(type, null, fileKind))
    return () => props.registerBeginCreate?.(null)
    // beginInlineCreate 依赖的 resolveParentDir/expandAncestors 均为稳定 useCallback
  }, [props.registerBeginCreate, beginInlineCreate])

  const commitInlineCreate = useCallback(async (rawValue: string) => {
    const targetCreate = inlineCreateRef.current
    if (!targetCreate || isCreatingRef.current) return
    const fallback =
      targetCreate.type === 'file'
        ? CREATE_FILE_KIND_DEFAULTS[targetCreate.fileKind ?? 'markdown'].defaultName
        : DEFAULT_FOLDER_NAME
    const name = rawValue.trim() || fallback
    isCreatingRef.current = true
    setIsCreating(true)
    try {
      if (targetCreate.type === 'file') {
        await createFile(targetCreate.parentDir, name, targetCreate.fileKind)
      } else {
        await createFolder(targetCreate.parentDir, name)
      }
    } finally {
      isCreatingRef.current = false
      setIsCreating(false)
      setInlineCreate(null)
    }
  }, [createFile, createFolder])

  const beginInlineRename = useCallback((node: WorkbenchFileNode) => {
    if (isDefaultWorkbenchFolderPath(node.path)) return
    setInlineCreate(null)
    setInlineRename({ node })
    setSelectedPaths(new Set([node.path]))
    setAnchorPath(node.path)
  }, [])

  /**
   * 删除确认入口（右键菜单与 Delete 快捷键共用）：批量语义、标注条数查询与确认弹窗保持一致。
   * paths 为待删集合；anchorNode 是确认弹窗里展示名称的那个节点（菜单右键项 / 键盘锚点项）。
   */
  const beginDeleteConfirmation = useCallback(
    async (paths: string[], anchorNode: WorkbenchFileNode | null) => {
      if (!paths.length) return
      const findNode = (path: string): WorkbenchFileNode | null =>
        anchorNode?.path === path
          ? anchorNode
          : flatVisibleNodes.find((node) => node.path === path) ?? null
      const deletable = paths.filter((path) => isDeletableWorkbenchNode(findNode(path)))
      if (!deletable.length) return
      // 与右键菜单一致：多个可删项、或锚点本身不可删但集合里有可删项时，走批量确认
      const multi = deletable.length > 1 || Boolean(anchorNode && !deletable.includes(anchorNode.path))
      const singleNode = multi ? null : findNode(deletable[0])
      // 删除文档会一并删除 documents/ 旁路；确认框要写明影响范围（二进制/媒体文件无文本标注，跳过查询）。
      let annotationCount = 0
      if (workspacePath && singleNode && !singleNode.isDirectory) {
        const category = singleNode.category ?? getFileCategory(singleNode.name)
        if (category === 'markdown' || category === 'text' || category === 'code') {
          const result = await window.api.annotations.listDocument(workspacePath, singleNode.path)
          if (result.success && result.data) annotationCount = result.data.length
        }
      }
      setActionModal(
        multi
          ? { type: 'deleteMulti', targetNode: anchorNode }
          : { type: 'delete', targetNode: singleNode, annotationCount }
      )
    },
    [flatVisibleNodes, workspacePath]
  )

  const cancelInlineRename = useCallback(() => {
    setInlineRename(null)
  }, [])

  const commitInlineRename = useCallback(async (rawValue: string) => {
    const currentRename = inlineRenameRef.current
    if (!currentRename || isRenamingBusyRef.current) return

    const targetNode = currentRename.node
    if (isDefaultWorkbenchFolderPath(targetNode.path)) {
      setInlineRename(null)
      return
    }
    const trimmed = rawValue.trim()

    if (!trimmed || trimmed === targetNode.name) {
      setInlineRename(null)
      return
    }

    if (/[\\/:*?"<>|]/.test(trimmed)) {
      setInlineRename(null)
      wbStoreApi.setState({ error: '名称不能包含 \\ / : * ?" < > |' })
      return
    }

    isRenamingBusyRef.current = true
    setIsRenamingBusy(true)
    try {
      const parts = targetNode.path.split('/')
      parts[parts.length - 1] = trimmed
      const newPath = parts.join('/')
      const ok = await renameNode(targetNode.path, newPath)
      if (ok) {
        setSelectedPaths((prev) => {
          if (!prev.has(targetNode.path)) return prev
          const next = new Set(prev)
          next.delete(targetNode.path)
          next.add(newPath)
          return next
        })
        setAnchorPath((prev) => (prev === targetNode.path ? newPath : prev))
      }
    } finally {
      isRenamingBusyRef.current = false
      setIsRenamingBusy(false)
      setInlineRename(null)
    }
  }, [renameNode])

  const handleDragStart = useCallback(
    (e: React.DragEvent, node: WorkbenchFileNode) => {
      e.dataTransfer.effectAllowed = 'copyMove'
      e.dataTransfer.setData('text/plain', node.fullPath || node.path)
      const currentSelected = selectedPathsRef.current
      // 拖已选中集合中的一项 → 整组移动；拖未选中项 → 改为单选并只拖它
      const paths =
        currentSelected.has(node.path) && currentSelected.size > 1
          ? Array.from(currentSelected)
          : [node.path]
      const mutablePaths = paths.filter((path) => !isDefaultWorkbenchFolderPath(path))
      if (!mutablePaths.length) return
      if (!currentSelected.has(node.path)) {
        setSelectedPaths(new Set([node.path]))
        setAnchorPath(node.path)
      }
      setDragState({ node, paths: mutablePaths })

      // 提取被选中的完整节点对象，供工作区跨栏拖拽（如上传至 AI 侧边栏）使用
      const pathSet = new Set(mutablePaths)
      const nodesToDrag: WorkbenchFileNode[] = []
      const walk = (items: WorkbenchFileNode[]) => {
        for (const item of items) {
          if (pathSet.has(item.path)) {
            nodesToDrag.push(item)
          }
          if (item.children?.length) {
            walk(item.children)
          }
        }
      }
      walk(fileTreeRef.current)
      if (nodesToDrag.length === 0) {
        nodesToDrag.push(node)
      }
      setDraggingNodes(nodesToDrag)

      try {
        e.dataTransfer.setData(
          'application/x-multichat-workspace-files',
          JSON.stringify(
            nodesToDrag.map((n) => ({
              path: n.path,
              fullPath: n.fullPath || n.path,
              name: n.name,
              isDirectory: n.isDirectory,
              size: n.size,
              extension: n.extension
            }))
          )
        )
      } catch {
        // ignore
      }
    },
    [setDraggingNodes]
  )

  const handleDragEnd = useCallback(() => {
    setDragState(null)
    setDropTargetDir(null)
    setIsRootDropActive(false)
    setDraggingNodes(null)
  }, [setDraggingNodes])

  const isValidDropDir = useCallback(
    (node: WorkbenchFileNode): boolean => {
      const currentDrag = dragStateRef.current
      if (!currentDrag || !node.isDirectory || isDefaultWorkbenchFolderPath(node.path)) return false
      // 不允许拖到任一被拖目录自身或其后代
      return !currentDrag.paths.some(
        (p) => node.path === p || node.path.startsWith(`${p}/`)
      )
    },
    []
  )

  const isExternalFileDrag = useCallback((e: React.DragEvent): boolean => {
    return !dragStateRef.current && e.dataTransfer.types.includes('Files')
  }, [])

  /** 拖到文件上 = 放入其父目录（VSCode 行为），返回父目录路径，无效则 null */
  const resolveFileDropParent = useCallback(
    (node: WorkbenchFileNode): string | null => {
      const currentDrag = dragStateRef.current
      if (!currentDrag || node.isDirectory) return null
      if (currentDrag.paths.includes(node.path)) return null // 拖到被拖文件自身
      const idx = node.path.lastIndexOf('/')
      return idx === -1 ? '' : node.path.slice(0, idx)
    },
    []
  )

  const handleNodeDragOver = useCallback(
    (e: React.DragEvent, node: WorkbenchFileNode) => {
      if (isDefaultWorkbenchFolderPath(node.path)) {
        e.stopPropagation()
        return
      }
      if (isExternalFileDrag(e)) {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
        setDropTargetDir(node.path)
        setIsRootDropActive(false)
        return
      }
      if (!isValidDropDir(node)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      setDropTargetDir(node.path)
      setIsRootDropActive(false)
    },
    [isValidDropDir, isExternalFileDrag]
  )

  const handleNodeDragLeave = useCallback((node: WorkbenchFileNode) => {
    setDropTargetDir((v) => (v === node.path ? null : v))
  }, [])

  const handleNodeDrop = useCallback(
    (e: React.DragEvent, node: WorkbenchFileNode) => {
      e.preventDefault()
      e.stopPropagation()
      if (isDefaultWorkbenchFolderPath(node.path)) {
        handleDragEnd()
        return
      }
      if (isExternalFileDrag(e)) {
        const paths = collectLocalPaths(e.dataTransfer.files)
        if (paths.length) {
          expandAncestors([node.path])
          void importExternalItems(node.path, paths)
        }
        setDropTargetDir(null)
        return
      }
      const currentDrag = dragStateRef.current
      if (isValidDropDir(node) && currentDrag) {
        expandAncestors([node.path])
        void moveNodes(currentDrag.paths, node.path)
      }
      handleDragEnd()
    },
    [isValidDropDir, expandAncestors, moveNodes, handleDragEnd, isExternalFileDrag, importExternalItems]
  )

  const handleFileDragOver = useCallback(
    (e: React.DragEvent, node: WorkbenchFileNode) => {
      const idx = node.path.lastIndexOf('/')
      const parent = idx === -1 ? '' : node.path.slice(0, idx)
      if (parent && isDefaultWorkbenchFolderPath(parent)) {
        e.stopPropagation()
        return
      }
      if (isExternalFileDrag(e)) {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
        if (parent) {
          setDropTargetDir(parent)
          setIsRootDropActive(false)
        } else {
          setDropTargetDir(null)
          setIsRootDropActive(true)
        }
        return
      }
      const dropParent = resolveFileDropParent(node)
      if (dropParent === null) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      // 文件本身不高亮，高亮其父目录（根目录则高亮容器）
      if (dropParent) {
        setDropTargetDir(dropParent)
        setIsRootDropActive(false)
      } else {
        setDropTargetDir(null)
        setIsRootDropActive(true)
      }
    },
    [resolveFileDropParent, isExternalFileDrag]
  )

  const handleFileDrop = useCallback(
    (e: React.DragEvent, node: WorkbenchFileNode) => {
      e.preventDefault()
      e.stopPropagation()
      const idx = node.path.lastIndexOf('/')
      const parent = idx === -1 ? '' : node.path.slice(0, idx)
      if (parent && isDefaultWorkbenchFolderPath(parent)) {
        handleDragEnd()
        return
      }
      if (isExternalFileDrag(e)) {
        const paths = collectLocalPaths(e.dataTransfer.files)
        if (paths.length) void importExternalItems(parent, paths)
        setDropTargetDir(null)
        setIsRootDropActive(false)
        return
      }
      const dropParent = resolveFileDropParent(node)
      const currentDrag = dragStateRef.current
      if (dropParent !== null && currentDrag) {
        void moveNodes(currentDrag.paths, dropParent)
      }
      handleDragEnd()
    },
    [resolveFileDropParent, moveNodes, handleDragEnd, isExternalFileDrag, importExternalItems]
  )

  // 根目录空白区：拖到文件上时冒泡不触发（子节点已 stopPropagation），仅空白生效
  const handleRootDragOver = useCallback(
    (e: React.DragEvent) => {
      if (isExternalFileDrag(e)) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setIsRootDropActive(true)
        setDropTargetDir(null)
        return
      }
      if (!dragStateRef.current) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setIsRootDropActive(true)
      setDropTargetDir(null)
    },
    [isExternalFileDrag]
  )

  const handleRootDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      if (isExternalFileDrag(e)) {
        const paths = collectLocalPaths(e.dataTransfer.files)
        if (paths.length) void importExternalItems('', paths)
        setIsRootDropActive(false)
        setDropTargetDir(null)
        return
      }
      const currentDrag = dragStateRef.current
      if (currentDrag) {
        void moveNodes(currentDrag.paths, '')
      }
      handleDragEnd()
    },
    [moveNodes, handleDragEnd, isExternalFileDrag, importExternalItems]
  )

  const handleContextMenu = useCallback((e: React.MouseEvent, node: WorkbenchFileNode | null) => {
    e.preventDefault()
    e.stopPropagation()
    // VSCode：右键未选中节点时，先将其变为单选；已选中则保留多选作用于菜单
    if (node && !selectedPathsRef.current.has(node.path)) {
      setSelectedPaths(new Set([node.path]))
      setAnchorPath(node.path)
    }
    setIsMoveMenuOpen(false)
    setIsCreateMenuOpen(false)
    setMenuPos(null)
    setMoveMenuPos(null)
    setCreateMenuPos(null)
    setContextMenu({ x: e.clientX, y: e.clientY, node })
  }, [])

  const handleExtractArchive = useCallback(
    async (node: WorkbenchFileNode, mode: 'here' | 'subdir') => {
      if (!workspacePath || extractingArchivePath) return
      setExtractingArchivePath(node.path)
      try {
        const result = await window.api.workbench.extractArchive(workspacePath, node.path, mode)
        if (!result.success || !result.data) {
          wbStoreApi.setState({ error: result.error || '解压失败' })
          return
        }
        const base = `已解压 ${result.data.extractedCount} 个文件到 ${result.data.targetDir || '.'}`
        showNotice(
          result.data.skippedCount > 0
            ? `${base}，跳过 ${result.data.skippedCount} 个不安全条目`
            : base
        )
      } catch (error) {
        wbStoreApi.setState({
          error: `解压失败：${error instanceof Error ? error.message : String(error)}`
        })
      } finally {
        setExtractingArchivePath(null)
      }
    },
    [extractingArchivePath, showNotice, wbStoreApi, workspacePath]
  )

  const getUploadNodes = useCallback((): WorkbenchFileNode[] => {
    const node = contextMenu?.node
    if (!node) return []
    const paths =
      selectedPaths.size > 1 && selectedPaths.has(node.path)
        ? Array.from(selectedPaths)
        : [node.path]
    const pathSet = new Set(paths)
    const nodes: WorkbenchFileNode[] = []
    const walk = (items: WorkbenchFileNode[]): void => {
      for (const item of items) {
        if (pathSet.has(item.path) && !item.isDirectory) nodes.push(item)
        if (item.children?.length) walk(item.children)
      }
    }
    walk(fileTree)
    return nodes.length > 0 ? nodes : node.isDirectory ? [] : [node]
  }, [contextMenu, fileTree, selectedPaths])

  /**
   * 粘贴（Ctrl+V / 系统粘贴）：把剪贴板中的本地文件放进上下文目录（VSCode 语义）。
   * 剪贴板带"剪切"标记时按移动处理（Windows 资源管理器 Ctrl+X 或应用内剪切）。
   */
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      // 重命名/内联新建输入框内粘贴不接管：移动语义不可撤销，必须避免误触发
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      const files = e.clipboardData?.files
      if (!files || files.length === 0) return // 文本/图片粘贴不接管（图片走编辑器插件）
      const collected = collectLocalPaths(files)
      if (!collected.length) return
      e.preventDefault()
      const parentDir = resolveParentDir(null)
      expandAncestors(parentDir ? [parentDir] : [])
      if (!workspacePath) return
      void (async () => {
        // 系统剪贴板是权威来源：优先用它判定剪切态，没有文件列表时退回事件里的文件
        let paths = collected
        let isMove = false
        try {
          const res = await window.api.workbench.readClipboardFileDrop()
          if (res.success && res.data) {
            if (res.data.paths.length) paths = res.data.paths
            isMove = res.data.move === true
          }
        } catch {
          // 读取失败按复制兜底
        }
        if (isMove) {
          await moveExternalItems(parentDir, paths, paths)
        } else {
          await importExternalItems(parentDir, paths)
        }
      })()
    },
    [resolveParentDir, expandAncestors, importExternalItems, moveExternalItems, workspacePath]
  )

  const handleCopy = useCallback(
    (e: React.ClipboardEvent) => {
      // 正在输入（重命名/内联新建）或选中了文字时，保留原生文字复制行为
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.toString()) return
      if (!selectedPaths.size) return
      e.preventDefault()
      const paths = Array.from(selectedPaths).filter((path) => !isDefaultWorkbenchFolderPath(path))
      if (!paths.length) return
      setTreeClipboard({ paths, mode: 'copy' })
      if (workspacePath) {
        void window.api.workbench.copyToClipboard(workspacePath, paths)
      }
    },
    [selectedPaths, workspacePath]
  )

  const handleCut = useCallback(
    (e: React.ClipboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.toString()) return
      if (!selectedPaths.size) return
      e.preventDefault()
      const paths = Array.from(selectedPaths).filter((path) => !isDefaultWorkbenchFolderPath(path))
      if (!paths.length) return
      setTreeClipboard({ paths, mode: 'cut' })
      if (workspacePath) {
        void window.api.workbench.copyToClipboard(workspacePath, paths, { move: true })
      }
    },
    [selectedPaths, workspacePath]
  )

  /**
   * 应用内粘贴：
   * - 复制模式：节点复制到目标目录，生成 `-n` 副本
   * - 剪切模式：移动节点到目标目录（原地粘贴为无操作），成功后清空剪贴板
   */
  const pasteTreeClipboard = useCallback(
    (targetDir: string) => {
      if (!treeClipboard || !workspacePath || !treeClipboard.paths.length) return
      if (targetDir && isDefaultWorkbenchFolderPath(targetDir)) return
      const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '')
      const paths = treeClipboard.paths.filter((p) => {
        if (isDefaultWorkbenchFolderPath(p)) return false
        if (p === targetDir) return false
        // 剪切：原地粘贴为无操作（与资源管理器一致）；复制：允许生成 `-n` 副本
        if (treeClipboard.mode === 'cut') {
          const idx = p.lastIndexOf('/')
          const parent = idx === -1 ? '' : p.slice(0, idx)
          if (parent === targetDir) return false
        }
        // 过滤会把目录放进自身内部的源（target 位于源之下），与后端校验一致
        return targetDir === '' || !targetDir.startsWith(`${p}/`)
      })
      if (!paths.length) return
      expandAncestors(targetDir ? [targetDir] : [])
      if (treeClipboard.mode === 'cut') {
        void moveNodes(paths, targetDir).then((ok) => {
          if (!ok) return
          setTreeClipboard(null)
          // 剪贴板里的绝对路径已失效，阻止之后在资源管理器里误粘贴。
          // 注意传过滤前的全量路径：部分项原地无操作仍在剪贴板里，数量不一致会导致清空被跳过
          void window.api.workbench.clearClipboardFileDrop(treeClipboard.paths.map((p) => `${root}/${p}`))
        })
        return
      }
      const absPaths = paths.map((p) => `${root}/${p}`)
      void importExternalItems(targetDir, absPaths)
    },
    [treeClipboard, workspacePath, expandAncestors, importExternalItems, moveNodes]
  )

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return

      if (e.key === 'Escape') {
        if (isSearchMode) {
          e.preventDefault()
          closeSearch()
          return
        }
        if (isAnnotationsMode) {
          e.preventDefault()
          closeAnnotations()
          return
        }
        // 与资源管理器一致：Esc 取消剪切态
        if (treeClipboard?.mode === 'cut') {
          e.preventDefault()
          setTreeClipboard(null)
        }
        return
      }

      // F2: 重命名选中的节点（VSCode 风格快捷键）
      if (e.key === 'F2') {
        const targetPath =
          anchorPath && flatVisibleNodes.some((n) => n.path === anchorPath)
            ? anchorPath
            : selectedPaths.size === 1
            ? Array.from(selectedPaths)[0]
            : activeFilePath
        if (targetPath) {
          const node = flatVisibleNodes.find((n) => n.path === targetPath)
          if (node) {
            e.preventDefault()
            beginInlineRename(node)
            return
          }
        }
      }

      // Delete: 删除选中项（VSCode/资源管理器一致），与右键菜单走同一个确认弹窗
      if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!selectedPaths.size) return
        const paths = Array.from(selectedPaths).filter((path) =>
          isDeletableWorkbenchNode(flatVisibleNodes.find((node) => node.path === path))
        )
        if (!paths.length) return
        const anchorNode = flatVisibleNodes.find((node) => node.path === anchorPath) ?? null
        e.preventDefault()
        void beginDeleteConfirmation(paths, anchorNode)
        return
      }

      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k !== 'c' && k !== 'x' && k !== 'v') return
      if (k === 'c') {
        if (!selectedPaths.size) return
        e.preventDefault()
        const paths = Array.from(selectedPaths).filter((path) => !isDefaultWorkbenchFolderPath(path))
        if (!paths.length) return
        setTreeClipboard({ paths, mode: 'copy' })
        if (workspacePath) {
          void window.api.workbench.copyToClipboard(workspacePath, paths)
        }
      } else if (k === 'x') {
        if (!selectedPaths.size) return
        e.preventDefault()
        const paths = Array.from(selectedPaths).filter((path) => !isDefaultWorkbenchFolderPath(path))
        if (!paths.length) return
        setTreeClipboard({ paths, mode: 'cut' })
        if (workspacePath) {
          void window.api.workbench.copyToClipboard(workspacePath, paths, { move: true })
        }
      } else {
        if (!treeClipboard) return
        e.preventDefault()
        pasteTreeClipboard(resolveParentDir(null))
      }
    },
    [selectedPaths, treeClipboard, pasteTreeClipboard, resolveParentDir, anchorPath, flatVisibleNodes, activeFilePath, beginInlineRename, beginDeleteConfirmation, workspacePath, isSearchMode, closeSearch, isAnnotationsMode, closeAnnotations]
  )

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!actionModal) return

    const { type, targetNode } = actionModal

    // 确认即关闭弹窗：删除在后台进行，进度不阻塞界面（与 VSCode 一致）。
    // 命中当前文档的切换逻辑已收敛到 store，多选统一走一次批量 IPC。
    const targets = type === 'deleteMulti'
      ? Array.from(selectedPaths).filter((path) =>
          isDeletableWorkbenchNode(flatVisibleNodes.find((node) => node.path === path))
        )
      : type === 'cleanImages'
      ? actionModal.unreferencedImages ?? []
      : targetNode
      ? [targetNode.path]
      : []

    setActionModal(null)
    if (!targets.length) return

    if (type === 'deleteMulti' || type === 'cleanImages') {
      setSelectedPaths(new Set())
      void deleteNodes(targets)
    } else {
      void deleteNode(targets[0])
    }
  }

  const contextPathEntries = contextMenu?.node
    ? selectedPaths.size > 1 && selectedPaths.has(contextMenu.node.path)
      ? Array.from(selectedPaths)
      : [contextMenu.node.path]
    : []
  const contextMenuPaths = contextPathEntries.filter(
    (path) => !isDefaultWorkbenchFolderPath(path)
  )
  const findContextNode = (path: string): WorkbenchFileNode | null =>
    contextMenu?.node?.path === path
      ? contextMenu.node
      : flatVisibleNodes.find((node) => node.path === path) ?? null
  const deletableContextPaths = contextPathEntries.filter((path) =>
    isDeletableWorkbenchNode(findContextNode(path))
  )
  const multiDeleteCount = Array.from(selectedPaths).filter((path) =>
    isDeletableWorkbenchNode(flatVisibleNodes.find((node) => node.path === path))
  ).length
  const isDefaultFolderContext = Boolean(
    contextMenu?.node?.isDirectory && isDefaultWorkbenchFolderPath(contextMenu.node.path)
  )
  const canPaste = Boolean(treeClipboard) && !isDefaultWorkbenchFolderPath(
    resolveParentDir(contextMenu?.node ?? null)
  )
  const contextArchiveFormat =
    contextMenu?.node && !contextMenu.node.isDirectory
      ? getArchiveFormat(contextMenu.node.name)
      : null
  const canExtractContextArchive = Boolean(
    contextArchiveFormat &&
      contextMenu?.node &&
      !(
        contextArchiveFormat === 'zip' &&
        (contextMenu.node.size ?? 0) > ARCHIVE_ZIP_MAX_BYTES
      )
  )

  return (
    <div
      tabIndex={-1}
      className="flex flex-col h-full overflow-hidden text-body select-none outline-none"
      onMouseDown={(e) => {
        // 点击任意处让容器获得焦点，从而能接收 paste 事件；不打断子元素交互
        if (e.target instanceof HTMLInputElement) return
        e.currentTarget.focus()
      }}
      onKeyDown={handleTreeKeyDown}
      onCopy={handleCopy}
      onCut={handleCut}
      onPaste={handlePaste}
    >
      {!hideToolbar && (
        <FileTreeToolbar
          isSearchMode={isSearchMode}
          isAnnotationsMode={isAnnotationsMode}
          searchButtonRef={searchButtonRef}
          annotationsButtonRef={annotationsButtonRef}
          sortMenuRef={sortMenuRef}
          onSearchToggle={handleSearchToggle}
          onAnnotationsToggle={handleAnnotationsToggle}
          onCreateFile={(kind) => beginInlineCreate('file', null, kind)}
          onCreateFolder={() => beginInlineCreate('folder', null)}
          isSortMenuOpen={isSortMenuOpen}
          setIsSortMenuOpen={setIsSortMenuOpen}
          isRefreshing={isRefreshing}
          setIsRefreshing={setIsRefreshing}
        />
      )}

      <div
        ref={treeBodyRef}
        className={
          isSearchMode || isAnnotationsMode
            ? 'flex-1 overflow-hidden'
            : `flex-1 overflow-y-auto p-1.5 ${isRootDropActive ? 'bg-primary-fill/5' : ''}`
        }
        onContextMenu={(e) => {
          if (isAnnotationsMode || isSearchMode) return
          handleContextMenu(e, null)
        }}
        onClick={(e) => {
          // VSCode 语义：点树空白区清除选中，后续顶部/右键新建落回工作区根目录
          if (e.target !== e.currentTarget) return
          if (isAnnotationsMode || isSearchMode) return
          setSelectedPaths(new Set())
          setAnchorPath(null)
        }}
        onDragOver={handleRootDragOver}
        onDrop={handleRootDrop}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsRootDropActive(false)
          }
        }}
      >
        {isSearchMode ? (
          <WorkbenchSearch onClose={closeSearch} />
        ) : isAnnotationsMode ? (
          <WorkbenchAnnotationsPanel onClose={closeAnnotations} />
        ) : (
          <>
            {fileTree.length === 0 && isLoadingTree && (
              <div className="animate-pulse-slow" aria-hidden="true">
                {TREE_SKELETON_ROWS.map((row, index) => (
                  <div
                    key={index}
                    style={{ paddingLeft: `${row.level * 14 + (row.isFile ? 24 : 8)}px` }}
                    className="flex items-center gap-1.5 py-1 px-2"
                  >
                    {!row.isFile && <span className="w-[19px] shrink-0" />}
                    <span className="w-[19px] h-[19px] shrink-0 rounded bg-black/[0.07] dark:bg-white/[0.09]" />
                    <span
                      style={{ width: row.width }}
                      className="h-3 rounded-full bg-black/[0.07] dark:bg-white/[0.09]"
                    />
                  </div>
                ))}
              </div>
            )}
            {fileTree.length === 0 && !isLoadingTree && (
              <div className="py-10 px-4 flex flex-col items-center justify-center text-center text-text-secondary/70">
                <AppIcon name="folder_off" size={24} className="mx-auto mb-2 opacity-40 block" />
                <span>当前工作区为空，点击上方图标新建笔记</span>
              </div>
            )}
            {visibleRows.map((row) => {
              if (row.kind === 'inlineCreate') {
                return (
                  <InlineCreateInput
                    key={row.key}
                    type={row.type}
                    level={row.level}
                    isCreating={isCreating}
                    fileKind={row.fileKind}
                    onCommit={commitInlineCreate}
                    onCancel={cancelInlineCreate}
                  />
                )
              }
              if (row.kind === 'loading') {
                return (
                  <div
                    key={row.key}
                    style={{ paddingLeft: `${row.level * 14 + 24}px` }}
                    className="py-1 text-body text-text-secondary/60 italic"
                  >
                    加载中...
                  </div>
                )
              }
              if (row.kind === 'truncated') {
                return (
                  <div
                    key={row.key}
                    style={{ paddingLeft: `${row.level * 14 + 24}px` }}
                    className="py-1 text-caption text-text-secondary/60 italic"
                  >
                    已省略其余 {row.count} 项
                  </div>
                )
              }
              if (row.kind === 'empty') {
                return (
                  <div
                    key={row.key}
                    style={{ paddingLeft: `${row.level * 14 + 24}px` }}
                    className="py-1 text-body text-text-secondary/60 italic"
                  >
                    (空目录)
                  </div>
                )
              }
              const { node, level, isExpanded } = row
              const isRenaming = inlineRename?.node.id === node.id
              const gitBadge = node.isDirectory
                ? gitDirBadges.get(node.path) ?? null
                : gitFileBadges.get(node.path) ?? null
              const nodeExt = `.${node.name.split('.').pop()?.toLowerCase() ?? ''}`
              const hasDiffReview =
                !node.isDirectory &&
                MARKDOWN_EXTENSIONS.has(nodeExt) &&
                diffReviewBadges.has(node.path)
              return (
                <FileTreeRow
                  key={node.id}
                  node={node}
                  level={level}
                  isExpanded={isExpanded}
                  isSelected={selectedPaths.has(node.path)}
                  isActive={activeFilePath === node.path}
                  revealFlash={revealFlash === node.path}
                  isRenaming={isRenaming}
                  isRenamingBusy={isRenaming && isRenamingBusy}
                  isDropTarget={node.isDirectory && dropTargetDir === node.path}
                  isCut={treeClipboard?.mode === 'cut' && treeClipboard.paths.includes(node.path)}
                  gitBadge={gitBadge}
                  hasDiffReview={hasDiffReview}
                  onNodeClick={handleNodeClick}
                  onNodeDoubleClick={handleNodeDoubleClick}
                  onContextMenu={handleContextMenu}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onNodeDragOver={handleNodeDragOver}
                  onNodeDragLeave={handleNodeDragLeave}
                  onNodeDrop={handleNodeDrop}
                  onFileDragOver={handleFileDragOver}
                  onFileDrop={handleFileDrop}
                  onCommitRename={commitInlineRename}
                  onCancelRename={cancelInlineRename}
                />
              )
            })}
          </>
        )}
      </div>

      <div data-filetree-footer className="relative shrink-0 border-t border-black/5 dark:border-white/5">
        <div className={`flex h-10 items-center ${isCompactFooter ? 'gap-1 px-1.5' : 'gap-1.5 px-2'}`}>
          <button
            ref={workspaceButtonRef}
            type="button"
            onClick={() => {
              setIsWorkspaceSettingsOpen(false)
              setIsVaultMenuOpen((v) => !v)
            }}
            className={`flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg text-body font-medium text-text-primary transition-colors ${
              isCompactFooter ? 'px-1.5' : 'px-2'
            } ${
              isVaultMenuOpen ? 'bg-black/5 dark:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/5'
            }`}
            title={workspacePath || ''}
          >
            <AppIcon name="folder_open" size={19} className="shrink-0 text-amber-500" />
            <span className="min-w-0 truncate text-left">{workspaceName || '未选工作区'}</span>
            <AppIcon name="unfold_more" size={16} className="shrink-0 text-text-secondary/70" />
          </button>
          <div className="h-4 w-px shrink-0 bg-black/10 dark:bg-white/10" aria-hidden="true" />
          <div className={`flex shrink-0 items-center ${isCompactFooter ? 'gap-1.5' : 'gap-2.5'}`}>
            <WorkbenchGitPanel
              compact={isCompactFooter}
              onOpenWorkspaceSettings={() => setIsWorkspaceSettingsOpen(true)}
            />
            <button
              ref={settingsButtonRef}
              type="button"
              onClick={() => {
                setIsVaultMenuOpen(false)
                setIsWorkspaceSettingsOpen((v) => !v)
              }}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                isWorkspaceSettingsOpen
                  ? 'bg-black/5 text-text-primary dark:bg-white/10'
                  : 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/5'
              }`}
              title="工作区设置"
            >
              <AppIcon name="settings_2" size={16} />
            </button>
          </div>
        </div>

        {isVaultMenuOpen && (
          <WorkbenchVaultPopover
            anchorRef={workspaceButtonRef}
            onClose={() => setIsVaultMenuOpen(false)}
          />
        )}
      </div>

      {contextMenu && createPortal(
        <div
          ref={menuRef}
          key={`${contextMenu.x}-${contextMenu.y}`}
          className={`fixed z-popover min-w-[170px] py-1 liquid-glass-menu rounded-xl text-body ${
            menuPos
              ? menuPos.flippedY
                ? 'context-menu-animate context-menu-animate-up'
                : 'context-menu-animate'
              : ''
          }`}
          style={{
            left: menuPos?.left ?? contextMenu.x,
            top: menuPos?.top ?? contextMenu.y,
            ...(menuPos?.maxHeight ? { maxHeight: menuPos.maxHeight, overflowY: 'auto' } : {})
          }}
        >
          {contextMenu.node && !isDefaultWorkbenchFolderPath(contextMenu.node.path) && (
            <button
              type="button"
              onClick={() => {
                if (contextMenu.node) {
                  beginInlineRename(contextMenu.node)
                }
                setContextMenu(null)
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
            >
              <AppIcon name="edit" size={19} />
              <span>重命名</span>
            </button>
          )}
          {(!contextMenu.node || (contextMenu.node.isDirectory && !isDefaultFolderContext)) && (
            <>
              {contextMenu.node ? (
                /* 文件夹上右键：单入口级联，hover 展开类型二级菜单 */
                <div
                  ref={createTriggerRef}
                  className="relative"
                  onMouseEnter={() => {
                    cancelMoveMenuClose()
                    setIsCreateMenuOpen(true)
                  }}
                  onMouseLeave={scheduleCreateMenuClose}
                >
                  <button
                    type="button"
                    onClick={() => {
                      cancelMoveMenuClose()
                      setIsCreateMenuOpen((v) => !v)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <AppIcon name="add" size={19} />
                    <span className="flex-1">新建</span>
                    <AppIcon name="chevron_right" size={16} />
                  </button>
                </div>
              ) : (
                /* 空白处右键：菜单只有新建相关操作，直接平铺类型，不再多一层级联 */
                <>
                  {CREATE_FILE_KINDS.map((kind) => {
                    const meta = CREATE_FILE_KIND_DEFAULTS[kind]
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => {
                          beginInlineCreate('file', null, kind, true)
                          setContextMenu(null)
                        }}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                      >
                        <CreateFileKindIcon fileKind={kind} />
                        <span>{meta.menuLabel}</span>
                      </button>
                    )
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      beginInlineCreate('folder', null, undefined, true)
                      setContextMenu(null)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <AppIcon name="create_new_folder" size={19} className="text-amber-500" />
                    <span>新建文件夹</span>
                  </button>
                </>
              )}
              <div className="my-1 border-t border-black/5 dark:border-white/5" />
            </>
          )}

          {/* 复制/粘贴：无上下文节点时仅"粘贴"可用；有节点时提供复制与单节点创建副本 */}
          {contextMenu.node && contextMenuPaths.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const paths = contextMenuPaths
                  if (!paths.length) {
                    setContextMenu(null)
                    return
                  }
                  setTreeClipboard({ paths, mode: 'cut' })
                  if (workspacePath) {
                    void window.api.workbench.copyToClipboard(workspacePath, paths, { move: true })
                  }
                  setContextMenu(null)
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <AppIcon name="content_cut" size={19} />
                <span>
                  {contextMenuPaths.length > 1
                    ? `剪切 ${contextMenuPaths.length} 项`
                    : '剪切'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const paths = contextMenuPaths
                  if (!paths.length) {
                    setContextMenu(null)
                    return
                  }
                  setTreeClipboard({ paths, mode: 'copy' })
                  if (workspacePath) {
                    void window.api.workbench.copyToClipboard(workspacePath, paths)
                  }
                  setContextMenu(null)
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <AppIcon name="content_copy" size={19} />
                <span>
                  {contextMenuPaths.length > 1
                    ? `复制 ${contextMenuPaths.length} 项`
                    : '复制'}
                </span>
              </button>
            </>
          ) : null}
          {treeClipboard && canPaste && (
            <button
              type="button"
              onClick={() => {
                // 空白区右键的粘贴同属根容器操作，不跟随选中项/打开文件
                const targetDir = contextMenu.node ? resolveParentDir(contextMenu.node) : ''
                pasteTreeClipboard(targetDir)
                setContextMenu(null)
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
            >
              <AppIcon name="content_paste" size={19} />
              <span>粘贴{treeClipboard.paths.length > 1 ? ` ${treeClipboard.paths.length} 项` : ''}</span>
            </button>
          )}
          {contextMenu.node && !isDefaultWorkbenchFolderPath(contextMenu.node.path) && (
            <button
              type="button"
              onClick={() => {
                const node = contextMenu.node!
                const root = (workspacePath ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
                const idx = node.path.lastIndexOf('/')
                const parentDir = idx === -1 ? '' : node.path.slice(0, idx)
                expandAncestors(parentDir ? [parentDir] : [])
                void importExternalItems(parentDir, [`${root}/${node.path}`])
                setContextMenu(null)
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
            >
              <AppIcon name="file_copy" size={19} />
              <span>创建副本</span>
            </button>
          )}
          {contextMenu.node && (
            <button
              type="button"
              onClick={() => {
                const root = (workspacePath ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
                // 多选时复制整组路径，与 Windows 资源管理器一致：每个路径独立一行
                const relativePaths = contextPathEntries
                if (!relativePaths.length) {
                  setContextMenu(null)
                  return
                }
                const text = relativePaths
                  .map((p) => (root ? `${root}/${p}` : p))
                  .join('\n')
                void navigator.clipboard.writeText(text)
                setContextMenu(null)
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
            >
              <AppIcon name="link" size={19} />
              <span>
                {contextPathEntries.length > 1
                  ? `复制 ${contextPathEntries.length} 项路径`
                  : contextMenu.node.isDirectory
                  ? '复制文件夹路径'
                  : '复制文件路径'}
              </span>
            </button>
          )}
          {(contextMenu.node || treeClipboard) && (
            <div className="my-1 border-t border-black/5 dark:border-white/5" />
          )}

          {contextMenu.node && (
            <>
              {!contextMenu.node.isDirectory && (
                <button
                  type="button"
                  onClick={() => {
                    const nodes = getUploadNodes()
                    setContextMenu(null)
                    if (nodes.length > 0) requestUploadNodesToAi({ nodes })
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <AppIcon name="send" size={19} className="text-blue-500" />
                  <span>上传到 AI</span>
                </button>
              )}
              {!contextMenu.node.isDirectory && moveTargets.length > 0 && (
                <div
                  ref={moveTriggerRef}
                  className="relative"
                  onMouseEnter={() => {
                    cancelMoveMenuClose()
                    setIsMoveMenuOpen(true)
                  }}
                  onMouseLeave={scheduleMoveMenuClose}
                >
                  <button
                    type="button"
                    onClick={() => {
                      cancelMoveMenuClose()
                      setIsMoveMenuOpen((v) => !v)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <AppIcon name="folder_output" size={19} />
                    <span className="flex-1">移动到其他工作区</span>
                    <AppIcon name="chevron_right" size={16} />
                  </button>
                </div>
              )}
              {canExtractContextArchive && contextArchiveFormat && contextMenu.node && (
                <>
                  <button
                    type="button"
                    disabled={extractingArchivePath !== null}
                    onClick={() => {
                      const node = contextMenu.node
                      if (node) void handleExtractArchive(node, 'here')
                      setContextMenu(null)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50"
                  >
                    <AppIcon name="inventory_2" size={19} />
                    <span>
                      {extractingArchivePath === contextMenu.node.path ? '解压中…' : '解压到此处'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={extractingArchivePath !== null}
                    onClick={() => {
                      const node = contextMenu.node
                      if (node) void handleExtractArchive(node, 'subdir')
                      setContextMenu(null)
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50"
                  >
                    <AppIcon name="folder_output" size={19} />
                    <span className="truncate">
                      解压到 {getArchiveSubdirName(contextMenu.node.name)}/
                    </span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.node) void revealFile(contextMenu.node.path)
                  setContextMenu(null)
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <AppIcon name="folder" size={19} />
                <span>在资源管理器中显示</span>
              </button>
              {supportsScriptRun && contextMenu.node && !contextMenu.node.isDirectory && isRunnableScriptFile(contextMenu.node.name) && (
                <button
                  type="button"
                  onClick={() => {
                    const node = contextMenu.node
                    if (node) void runScriptFile(node.path)
                    setContextMenu(null)
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <AppIcon name="play_arrow" size={19} className="text-emerald-500" />
                  <span>在终端中运行</span>
                </button>
              )}
              {!contextMenu.node.isDirectory && (
                <button
                  type="button"
                  onClick={() => {
                    if (contextMenu.node) void openInSystem(contextMenu.node.path)
                    setContextMenu(null)
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <AppIcon name="open_in_new" size={19} />
                  <span>使用系统默认程序打开</span>
                </button>
              )}
              {/* Markdown 文档：仅当存在托管附件文件时显示“清理未引用图片” */}
              {contextMenu.node && hasManagedDocumentAssets(fileTree, contextMenu.node) && (
                <button
                  type="button"
                  disabled={isCleaningImages}
                  onClick={async () => {
                    const node = contextMenu.node
                    if (!node) return
                    setContextMenu(null)
                    setIsCleaningImages(true)
                    try {
                      const result = await findUnreferencedImages(node.path)
                      if (!result) {
                        setActionModal(null)
                        return
                      }
                      if (!result.unreferenced.length) {
                        // 无可清理图片：轻提示复用现有 error 通道太重，直接弹确认框说明
                        setActionModal({
                          type: 'cleanImages',
                          targetNode: node,
                          unreferencedImages: []
                        })
                      } else {
                        setActionModal({
                          type: 'cleanImages',
                          targetNode: node,
                          unreferencedImages: result.unreferenced
                        })
                      }
                    } finally {
                      setIsCleaningImages(false)
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50"
                >
                  <AppIcon name="image_not_supported" size={19} />
                  <span>{isCleaningImages ? '扫描中…' : '清理未引用图片'}</span>
                </button>
              )}
              {deletableContextPaths.length > 0 && (
                <>
                  <div className="my-1 border-t border-black/5 dark:border-white/5" />
                  <button
                    type="button"
                    onClick={() => {
                      void beginDeleteConfirmation(contextPathEntries, contextMenu.node)
                      setContextMenu(null)
                    }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-rose-500 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/20"
                  >
                    <AppIcon name="delete" size={19} />
                    <span>
                      {deletableContextPaths.length > 1
                        ? `删除 ${deletableContextPaths.length} 项 (移至回收站)`
                        : '删除 (移至回收站)'}
                    </span>
                  </button>
                </>
              )}
            </>
          )}
        </div>,
        document.body
      )}

      {/* "移动到其他工作区"子菜单：必须脱离主菜单 DOM 单独 portal。
          主菜单的 liquid-glass-menu 带 backdrop-filter，Chromium 里它会成为
          fixed 后代的包含块，导致子菜单按视口算好的坐标被二次偏移、渲染到视口外。 */}
      {contextMenu && isMoveMenuOpen && createPortal(
        <div
          ref={moveMenuRef}
          onMouseEnter={cancelMoveMenuClose}
          onMouseLeave={scheduleMoveMenuClose}
          style={{
            left: moveMenuPos?.left ?? contextMenu.x,
            top: moveMenuPos?.top ?? contextMenu.y,
            maxHeight: moveMenuPos?.maxHeight ?? 280
          }}
          className={`fixed z-popover min-w-[190px] max-w-[240px] overflow-y-auto liquid-glass-menu rounded-xl py-1 text-body ${
            moveMenuPos
              ? moveMenuPos.flippedX
                ? 'context-menu-animate context-menu-animate-left'
                : 'context-menu-animate context-menu-animate-right'
              : ''
          }`}
        >
          {moveTargets.map((target) => (
            <button
              key={target.path}
              type="button"
              onClick={() => {
                const node = contextMenu.node
                closeMoveMenuNow()
                setContextMenu(null)
                if (!node) return
                const multi = selectedPaths.size > 1 && selectedPaths.has(node.path)
                const paths = (multi ? Array.from(selectedPaths) : [node.path]).filter(p => {
                  const item = flatVisibleNodes.find(n => n.path === p)
                  return item ? !item.isDirectory : true
                })
                if (!paths.length) return
                void moveToWorkspace(target.path, paths)
                setSelectedPaths(new Set())
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              title={target.path}
            >
              <AppIcon name="folder" size={19} />
              <span className="truncate">{target.name}</span>
            </button>
          ))}
        </div>,
        document.body
      )}

      {/* 「新建」子菜单：与「移动到其他工作区」同理由必须 portal 到 body（liquid-glass-menu 的
          backdrop-filter 会让 fixed 后代相对主菜单而非视口定位） */}
      {contextMenu && isCreateMenuOpen && createPortal(
        <div
          ref={createMenuRef}
          onMouseEnter={cancelMoveMenuClose}
          onMouseLeave={scheduleCreateMenuClose}
          style={{
            left: createMenuPos?.left ?? contextMenu.x,
            top: createMenuPos?.top ?? contextMenu.y,
            maxHeight: createMenuPos?.maxHeight ?? 280
          }}
          className={`fixed z-popover min-w-[160px] max-w-[220px] overflow-y-auto liquid-glass-menu rounded-xl py-1 text-body ${
            createMenuPos
              ? createMenuPos.flippedX
                ? 'context-menu-animate context-menu-animate-left'
                : 'context-menu-animate context-menu-animate-right'
              : ''
          }`}
        >
          {CREATE_FILE_KINDS.map((kind) => {
            const meta = CREATE_FILE_KIND_DEFAULTS[kind]
            return (
              <button
                key={kind}
                type="button"
                onClick={() => {
                  closeCreateMenuNow()
                  beginInlineCreate('file', contextMenu.node, kind)
                  setContextMenu(null)
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
              >
                <CreateFileKindIcon fileKind={kind} />
                <span>{meta.menuLabel}</span>
              </button>
            )
          })}
          <div className="my-1 border-t border-black/5 dark:border-white/5" />
          <button
            type="button"
            onClick={() => {
              closeCreateMenuNow()
              beginInlineCreate('folder', contextMenu.node)
              setContextMenu(null)
            }}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary hover:bg-black/5 dark:hover:bg-white/5"
          >
            <AppIcon name="create_new_folder" size={19} className="text-amber-500" />
            <span>新建文件夹</span>
          </button>
        </div>,
        document.body
      )}

      <Modal
        open={actionModal !== null}
        onClose={() => setActionModal(null)}
        size="sm"
        variant="glass"
        className="w-[360px] p-5 text-body"
      >
        {actionModal && (
          <form onSubmit={handleModalSubmit} className="flex flex-col gap-4">
            <div className="flex items-center justify-between font-semibold text-title text-text-primary">
              <span>
                {actionModal.type === 'deleteMulti'
                  ? '确认批量删除'
                  : actionModal.type === 'cleanImages'
                  ? '清理未引用图片'
                  : '确认删除'}
              </span>
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
              >
                <AppIcon name="close" size={19} />
              </button>
            </div>

            {actionModal.type === 'deleteMulti' || actionModal.type === 'delete' ? (
              <div className="text-text-secondary text-body leading-relaxed space-y-2">
                <p>
                  {actionModal.type === 'deleteMulti'
                    ? <>确定要将选中的 <strong className="text-text-primary">{multiDeleteCount}</strong> 项移至系统回收站吗？</>
                    : <>确定要将「<strong className="text-text-primary">{actionModal.targetNode?.name}</strong>」移至系统回收站吗？</>}
                </p>
                {!!actionModal.annotationCount && (
                  <div className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                    <p>
                      文档里的 <strong>{actionModal.annotationCount}</strong> 条标注会一起删除；
                      原文标注不受影响。
                    </p>
                  </div>
                )}
              </div>
            ) : actionModal.type === 'cleanImages' ? (
              <div className="text-text-secondary text-body leading-relaxed">
                {actionModal.unreferencedImages && actionModal.unreferencedImages.length > 0 ? (
                  <>
                    <p className="mb-2">
                      「<strong className="text-text-primary">{actionModal.targetNode?.name}</strong>」
                      的附件目录中有 <strong className="text-rose-500">{actionModal.unreferencedImages.length}</strong> 张图片未被文档引用：
                    </p>
                    <div className="max-h-[180px] overflow-y-auto rounded-lg border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] p-2 font-mono text-label">
                      {actionModal.unreferencedImages.map((p) => (
                        <div key={p} className="truncate py-0.5" title={p}>
                          {p.split('/').pop()}
                        </div>
                      ))}
                    </div>
                    <p className="mt-2 text-label">确认后将移至系统回收站（可恢复）。</p>
                  </>
                ) : (
                  <p>该文档的附件目录中没有未引用的图片。</p>
                )}
              </div>
            ) : null}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setActionModal(null)}>
                取消
              </Button>
              <Button
                type="submit"
                variant="danger"
                disabled={actionModal.type === 'cleanImages' && !(actionModal.unreferencedImages?.length)}
              >
                {actionModal.type === 'delete' || actionModal.type === 'deleteMulti'
                  ? '确认移入回收站'
                  : `清理 ${actionModal.unreferencedImages?.length ?? 0} 张`}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {isWorkspaceSettingsOpen && (
        <WorkbenchWorkspaceSettings
          anchorRef={settingsButtonRef}
          onClose={() => {
            setIsWorkspaceSettingsOpen(false)
          }}
        />
      )}
    </div>
  )
}

export default memo(WorkbenchFileTree)
