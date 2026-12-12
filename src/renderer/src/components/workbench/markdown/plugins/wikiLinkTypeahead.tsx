/**
 * 双链交互族：
 * - `[[` 与 `@` 触发文件 typeahead（复用 SuggestionMenuController 的 triggerCharacter
 *   机制，支持多字符触发，最长匹配优先）；
 * - 空查询激活、Esc 终止、输入空白/删除触发符关闭、文件树排序；
 * - 选中插入 wikiLink 原子（computeWikiLinkTarget 最短形态规则）+ 尾随空格；
 * - 点击芯片解析并打开目标文件（resolveWikiLinkTargetFromTree，forcePermanent）；
 * - 文件树拖拽入编辑器在落点插入双链（posAtCoords 定位）；图片文件原地引用
 *   插入 customImage 块（工作区内已有正本，不复制进 assets/——方案 A，
 *   assets 落盘只服务剪贴板/系统拖入这类无归属外部数据）。
 *
 * 语义对齐说明：BlockNote SuggestionMenu 仅在敲下触发符时开启会话
 * （光标移经既有 `[[`/`@` 不重开），删除触发符/光标离开即关闭。
 * 两个差异补丁：① BN 原生把空白字符计入查询，遇空白应结束会话——
 * 菜单组件内检测查询含空白即 closeMenu；② Esc 由 BN 菜单自身关闭。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useBlockNoteEditor, useEditorDOMElement, useExtension, SuggestionMenuController } from '@blocknote/react'
import { SuggestionMenu } from '@blocknote/core/extensions'
import { TextSelection } from '@tiptap/pm/state'
import type { BlockNoteEditor } from '@blocknote/core'
import { IMAGE_EXTENSIONS, type WorkbenchFileNode } from '../../../../../../shared/types/workbench'
import { flattenSortedFiles, useWorkbenchStore } from '../../../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { WorkbenchDocumentIcon } from '../../FileTypeIcon'
import {
  computeWikiLinkTarget,
  filterWorkspaceFiles,
  resolveWikiLinkTargetFromTree
} from '../nodes/wikiLinkResolution'
import { isEmbeddableTypeaheadFile } from '../nodes/fileEmbedUtils'
import { workspacePathToDocRelative } from '../nodes/imageSourceUtils'
import { closestInlineWrapper, readInlineProp } from './domUtils'
import {
  analyzeDrop,
  insertBnBlocksAtSelection,
  saveAndInsertImages,
  type PasteHostContext
} from './pasteWiring'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

const TYPEAHEAD_LIMIT = 30

export interface WikiSuggestionItem {
  title: string
  file: WorkbenchFileNode
  onItemClick: () => void
}

function getParentRelativeDir(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/')
  return idx === -1 ? '根目录' : relativePath.slice(0, idx)
}

/** 在当前光标处插入 wikiLink 原子 + 尾随空格（选中 typeahead 项的执行） */
export function insertWikiLinkAtCursor(editor: BlockNoteEditor, target: string): void {
  editor.insertInlineContent(
    [
      { type: 'wikiLink', props: { target } },
      { type: 'text', text: ' ', styles: {} }
    ] as never,
    { updateSelection: true }
  )
}

/** 在当前块位置插入 fileEmbed 块（选中 `![[` typeahead 项的执行） */
export function insertFileEmbedAtCursor(editor: BlockNoteEditor, target: string): void {
  const cursor = editor.getTextCursorPosition()
  const currentBlock = cursor.block as { id: string; type: string; content?: unknown }
  const doc = editor.document as Array<{ id: string }>
  const isLastBlock = doc.length > 0 && doc[doc.length - 1]?.id === currentBlock.id
  const isEmptyParagraph =
    currentBlock.type === 'paragraph' &&
    (!Array.isArray(currentBlock.content) || currentBlock.content.length === 0)

  if (isEmptyParagraph) {
    if (isLastBlock) {
      editor.insertBlocks([{ type: 'fileEmbed', props: { target } } as never], currentBlock as never, 'before')
    } else {
      editor.replaceBlocks([currentBlock as never], [{ type: 'fileEmbed', props: { target } } as never])
    }
    return
  }

  const [inserted] = editor.insertBlocks(
    [{ type: 'fileEmbed', props: { target } } as never],
    currentBlock as never,
    'after'
  )
  if (isLastBlock && inserted) {
    const [trailing] = editor.insertBlocks([{ type: 'paragraph' } as never], inserted as never, 'after')
    if (trailing) {
      editor.setTextCursorPosition(trailing as never, 'start')
    }
  }
}

export interface MarkdownWikiLinkInteractionsProps {
  /** 拖拽图片落盘上下文（与 pasteWiring 同一注入）；缺省时图片拖拽不接管 */
  pasteContext?: () => PasteHostContext
}

export function MarkdownWikiLinkInteractions({
  pasteContext
}: MarkdownWikiLinkInteractionsProps): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const fileSort = useWorkbenchStore((s) => s.fileSort)
  // 最近一次 getItems 的查询：空白关闭补丁需要区分「无匹配」与「空白终止」
  const lastQueryRef = useRef('')

  const allFiles = useMemo<WorkbenchFileNode[]>(
    () => flattenSortedFiles(fileTree, fileSort),
    [fileTree, fileSort]
  )

  const buildItems = useCallback(
    async (query: string): Promise<WikiSuggestionItem[]> => {
      lastQueryRef.current = query
      if (/\s/.test(query)) return []
      const files = filterWorkspaceFiles(allFiles, query, TYPEAHEAD_LIMIT)
      return files.map((file) => ({
        title: file.name,
        file,
        onItemClick: () => {
          const current = flattenSortedFiles(
            wbStoreApi.getState().fileTree,
            wbStoreApi.getState().fileSort
          )
          insertWikiLinkAtCursor(editor as unknown as BlockNoteEditor, computeWikiLinkTarget(file, current))
        }
      }))
    },
    [allFiles, editor, wbStoreApi]
  )

  const embeddableFiles = useMemo<WorkbenchFileNode[]>(
    () => allFiles.filter(isEmbeddableTypeaheadFile),
    [allFiles]
  )

  const buildEmbedItems = useCallback(
    async (query: string): Promise<WikiSuggestionItem[]> => {
      lastQueryRef.current = query
      if (/\s/.test(query)) return []
      const sourceList = query.trim()
        ? embeddableFiles
        : [
            ...embeddableFiles.filter((file) => /\.(html|htm)$/i.test(file.name)),
            ...embeddableFiles.filter((file) => !/\.(html|htm)$/i.test(file.name))
          ]
      const files = filterWorkspaceFiles(sourceList, query, TYPEAHEAD_LIMIT)
      return files.map((file) => ({
        title: file.name,
        file,
        onItemClick: () => {
          const current = flattenSortedFiles(
            wbStoreApi.getState().fileTree,
            wbStoreApi.getState().fileSort
          )
          insertFileEmbedAtCursor(editor as unknown as BlockNoteEditor, computeWikiLinkTarget(file, current))
        }
      }))
    },
    [embeddableFiles, editor, wbStoreApi]
  )

  // 菜单组件：typeahead 渲染；查询含空白时关闭会话（遇空白结束）。
  // 定义在渲染期闭包内以捕获 lastQueryRef，实例内稳定（React 按组件位置复用）。
  const menuComponent = useCallback(
    (props: {
      items: WikiSuggestionItem[]
      loadingState: 'loading-initial' | 'loading' | 'loaded'
      selectedIndex: number | undefined
      onItemClick?: (item: WikiSuggestionItem) => void
    }): JSX.Element => {
      return <WikiMenuBody {...props} lastQueryRef={lastQueryRef} />
    },
    []
  )

  // 点击芯片打开文件
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const handleClick = (event: MouseEvent): void => {
      const wrapper = closestInlineWrapper(event.target, 'wikiLink', root)
      if (!wrapper) return
      const target = readInlineProp(wrapper, 'target')
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      const state = wbStoreApi.getState()
      const resolution = resolveWikiLinkTargetFromTree(target, state.fileTree)
      if (resolution.path) {
        void state.openFile(resolution.path, { forcePermanent: true })
      }
    }

    root.addEventListener('click', handleClick, true)
    return () => {
      root.removeEventListener('click', handleClick, true)
    }
  }, [editorDom, wbStoreApi])

  // 文件树拖拽入编辑器：工作区文件插入双链（落点定位）；图片文件原地引用
  // 插入 customImage 块（不复制进 assets/）；系统拖入的真实 File 仍走落盘链
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const handleDrop = (event: DragEvent): void => {
      const dataTransfer = event.dataTransfer
      if (!dataTransfer) return
      const handling = analyzeDrop(dataTransfer)
      if (!handling) return
      if (handling.workspacePaths.length === 0 && handling.images.length === 0) return
      if (handling.workspacePaths.length === 0 && !pasteContext) {
        // 无落盘上下文时图片拖拽不接管（避免吞掉默认行为）
        return
      }
      event.preventDefault()
      event.stopPropagation()

      // 落点定位：posAtCoords → TextSelection.near（上游 caretRangeFromPoint 的 PM 等价物）
      try {
        const tt = editor._tiptapEditor as unknown as {
          view: {
            posAtCoords: (coords: { left: number; top: number }) => { pos: number } | null
            state: {
              doc: { resolve: (pos: number) => unknown }
              tr: {
                setSelection: (sel: unknown) => { scrollIntoView: () => unknown }
              }
            }
            dispatch: (tr: unknown) => void
          }
        }
        const hit = tt.view.posAtCoords({ left: event.clientX, top: event.clientY })
        if (hit) {
          const $pos = tt.view.state.doc.resolve(hit.pos) as never
          const selection = TextSelection.near($pos)
          const tr = tt.view.state.tr.setSelection(selection).scrollIntoView()
          tt.view.dispatch(tr)
        }
      } catch {
        // 定位失败退化为当前选区（positioned=false 的兜底语义）
      }

      const files = flattenSortedFiles(
        wbStoreApi.getState().fileTree,
        wbStoreApi.getState().fileSort
      )
      const byPath = new Map(files.map((file) => [file.path, file]))
      const activeFilePath = wbStoreApi.getState().activeFilePath

      // 工作区图片分流：按扩展名识别（扩展名缺失时从路径推断），
      // 原地引用直插 customImage；其余文件维持双链。
      const imageBlocks: Array<{ type: 'customImage'; props: { src: string; alt: string } }> = []
      for (const path of handling.workspacePaths) {
        const file = byPath.get(path)
        const rawExt = file?.extension ?? ''
        const normalizedExt = rawExt
          ? (rawExt.startsWith('.') ? rawExt : `.${rawExt}`).toLowerCase()
          : path.slice(path.lastIndexOf('.')).toLowerCase()
        if (IMAGE_EXTENSIONS.has(normalizedExt)) {
          const name = file?.name ?? path.slice(path.lastIndexOf('/') + 1)
          imageBlocks.push({
            type: 'customImage',
            props: { src: workspacePathToDocRelative(activeFilePath, path), alt: name }
          })
          continue
        }
        if (!file) continue
        insertWikiLinkAtCursor(editor as unknown as BlockNoteEditor, computeWikiLinkTarget(file, files))
      }
      if (imageBlocks.length > 0) {
        insertBnBlocksAtSelection(editor as unknown as BlockNoteEditor, imageBlocks as never)
      }

      if (handling.images.length > 0 && pasteContext) {
        void saveAndInsertImages(editor as unknown as BlockNoteEditor, handling.images, pasteContext(), 'drop')
      }
    }

    root.addEventListener('drop', handleDrop, true)
    return () => root.removeEventListener('drop', handleDrop, true)
  }, [editor, editorDom, wbStoreApi, pasteContext])

  return (
    <>
      <SuggestionMenuController
        triggerCharacter="![["
        getItems={buildEmbedItems}
        suggestionMenuComponent={menuComponent}
      />
      <SuggestionMenuController
        triggerCharacter="[["
        getItems={buildItems}
        suggestionMenuComponent={menuComponent}
      />
      <SuggestionMenuController
        triggerCharacter="@"
        getItems={buildItems}
        suggestionMenuComponent={menuComponent}
      />
    </>
  )
}

function WikiMenuBody(props: {
  items: WikiSuggestionItem[]
  loadingState: 'loading-initial' | 'loading' | 'loaded'
  selectedIndex: number | undefined
  onItemClick?: (item: WikiSuggestionItem) => void
  lastQueryRef: { current: string }
}): JSX.Element {
  const suggestionMenu = useExtension(SuggestionMenu as never) as { closeMenu?: () => void } | null
  // 面板 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()

  // 空白字符结束会话（BN 默认把空白计入查询）
  useEffect(() => {
    if (/\s/.test(props.lastQueryRef.current)) {
      suggestionMenu?.closeMenu?.()
    }
  }, [props.items, props.lastQueryRef, suggestionMenu])

  return (
    <div className={`md-solid-menu workbench-wiki-typeahead min-w-[280px] max-w-[360px] max-h-[300px] overflow-y-auto rounded-xl p-1.5 space-y-0.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}>
      {props.items.length === 0 ? (
        <div className="py-6 text-center text-label text-text-secondary">未找到匹配文件</div>
      ) : (
        props.items.map((item, index) => {
          const active = index === props.selectedIndex
          return (
            <button
              key={item.file.path}
              type="button"
              role="option"
              aria-selected={active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.onItemClick?.(item)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                active
                  ? 'bg-primary/10 text-primary'
                  : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <WorkbenchDocumentIcon node={item.file} size={15} className="w-[15px] h-[15px]" />
              <div className="flex-1 min-w-0">
                <div className={`text-label truncate ${active ? 'font-medium' : ''}`}>
                  {item.file.name}
                </div>
                <div className="text-caption text-text-secondary truncate font-mono">
                  {getParentRelativeDir(item.file.path)}
                </div>
              </div>
            </button>
          )
        })
      )}
    </div>
  )
}
