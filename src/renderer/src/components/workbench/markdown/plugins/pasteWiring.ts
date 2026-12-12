/**
 * 粘贴链与图片落盘接线 —— 单个 pasteHandler 函数内顺序分支。
 *
 * 判定全部委托 core/pasteLogic.decidePasteAction（互让协议：
 * 图片文件 > $$公式 > 脚注/引文/注释 > 闭合围栏 > Markdown 行内链接 > 裸链 > 放行）。
 * 本文件负责执行层：
 * - 图片：image/* 文件异步落盘 assets/（粘贴统一 `Pasted image <ts>` 命名——不传 fileName；
 *   拖拽保原名），插入 customImage 块并刷新文件树；非图片混入文件按现状静默丢弃；
 * - $$ 公式：公式段直接建 equationBlock（保 LaTeX 逐字符），文本段经 irParse 导入；
 * - 脚注/引文/注释：inline 模式行内插入不打断段落，block 模式按块插入；
 * - Markdown 行内链接：`[label](url)` 经 irParse 还原为 mcLink（inline/block 双模式）；
 * - 裸链：bare 链接行内序列插入；
 * - 全部未命中 → defaultPasteHandler()（BlockNote 默认管线兜底）。
 *
 * 上下文排除（代码块/行内代码/链接内不接管的文本链）经 PM selection 推导，
 * 图片链无此排除（有意保留的行为）。
 *
 * 依赖方向说明：本文件直接使用 `_tiptapEditor`（上下文判定与
 * insertContentAt 拆分插入）与 core/irBlockNote 的 IR→BN 转换。门面
 * 不暴露「IR 块直插」通道（insertMarkdownFragment 要重新 parse 有损、
 * insertBlocksAtCursor 不接受任意块内容），块级粘贴的拆分插入管线与其
 * insertBnJsonBlocksAtCursor 同构实现。
 */
import { blockToNode, type BlockNoteEditor } from '@blocknote/core'
import {
  analyzeBareLinkPaste,
  analyzeMarkdownLinkPaste,
  decidePasteAction,
  type PasteContext,
  type PasteDecision,
  type PasteFileLike
} from '../core/pasteLogic'
import { irBlocksToBnJson, irInlinesToBn, type BnJsonBlock } from '../core/irBlockNote'
import type { IrBlock } from '../core/irTypes'

/** BlockNote 内部复制的 HTML 载荷 MIME（对应外部编辑器的 application/x-lexical-editor 角色） */
const BN_INTERNAL_MIME = 'blocknote/html'

export interface PasteHostContext {
  /** workspace 根（saveImage/importImageFile 第一参）；空则不接管图片落盘 */
  workspacePath: string | null
  /** 当前文档工作区相对路径（assets 相对定位基准） */
  activeFilePath: string | null
  /** 图片落盘后刷新文件树 */
  refreshFileTree?: () => void
}

interface TiptapStateLike {
  selection: {
    $from: {
      pos: number
      parent: { type: { name: string } }
      node: (depth?: number) => { type: { name: string } } | null
      depth: number
      after: (depth?: number) => number
    }
    empty: boolean
  }
  doc: {
    resolve: (pos: number) => {
      parent: { type: { name: string } }
      node: (depth?: number) => { type: { name: string } } | null
      depth: number
    }
  }
}

/**
 * 推导选区的粘贴上下文：codeBlock / inlineCode / mcLink 内文本链不接管。
 * 上下文守卫：代码块节点、行内代码（atom 或 code 样式）、链接内。
 */
export function pasteContextAtSelection(editor: BlockNoteEditor): PasteContext {
  try {
    const state = (editor._tiptapEditor as unknown as { state: TiptapStateLike }).state
    const $from = state.selection.$from
    if ($from.parent.type.name === 'codeBlock' || $from.parent.type.name === 'equationBlock') {
      return 'codeBlock'
    }
    for (let depth = $from.depth; depth >= 0; depth--) {
      const node = $from.node(depth)
      if (!node) continue
      if (node.type.name === 'codeBlock') return 'codeBlock'
      if (node.type.name === 'mcLink') return 'link'
    }
    // inlineCode 是原子 inline：光标紧贴其内部边界时 parent 仍是段落，
    // 用选区位置的 nodeBefore/nodeAfter 补足（行内代码内不转换裸链等语法）
    const resolved = state.doc.resolve(state.selection.$from.pos) as unknown as {
      nodeBefore?: { type: { name: string } } | null
      nodeAfter?: { type: { name: string } } | null
      parent: { type: { name: string } }
    }
    if (resolved.nodeBefore?.type.name === 'inlineCode' && resolved.nodeAfter?.type.name === 'inlineCode') {
      return 'inlineCode'
    }
  } catch {
    // 推导失败按 normal 处理，保守放行默认管线由各链自行决定
  }
  return 'normal'
}

/**
 * 当前选区所在的 mcLink 结束位置；不在链接内返回 null。
 * 链接内粘贴链接时必须把插入点移到链接外——schema 允许 mcLink 内容为
 * styled inline，内嵌 mcLink 会把序列化结果打成 `[](url)[label](<>)m` 这类
 * 错乱形态（复制链接文字再粘贴的实际回归）。
 */
export function enclosingLinkEndAtSelection(editor: BlockNoteEditor): number | null {
  try {
    const state = (editor._tiptapEditor as unknown as { state: TiptapStateLike }).state
    const $from = state.selection.$from
    for (let depth = $from.depth; depth >= 0; depth--) {
      const node = $from.node(depth)
      if (!node) continue
      if (node.type.name === 'mcLink') return $from.after(depth)
    }
  } catch {
    // 推导失败按不在链接内处理
  }
  return null
}

/** 剪贴板载荷本身是否是一个链接（markdown 链接 / 裸链 / `<a href>` / 内部 `mcLink`） */
function clipboardPayloadIsLink(text: string, html: string, bnHtml: string): boolean {
  if (analyzeMarkdownLinkPaste({ text }) !== null) return true
  if (analyzeBareLinkPaste({ text, html }) !== null) return true
  if (/<a\b[^>]*\bhref\s*=/i.test(html)) return true
  return /data-inline-content-type\s*=\s*["']mcLink["']/i.test(bnHtml)
}

/**
 * 链接内粘贴链接的选区预处理：
 * - 完整选中该链接（或节点本身）：先整节点删除，再用新链接替换；
 * - 光标在链接最开头：把插入点移到链接之前；
 * - 其余情况（链接中段或末尾）：把插入点移到链接之后，避免嵌套 mcLink。
 */
export function prepareLinkSelectionForLinkPaste(editor: BlockNoteEditor): void {
  try {
    const tt = editor._tiptapEditor as unknown as {
      state: TiptapStateLike & {
        selection: { from: number; to: number; empty: boolean }
        tr: { delete: (from: number, to: number) => unknown }
      }
      view: { dispatch: (tr: unknown) => void }
      commands?: { setTextSelection?: (pos: number) => boolean }
    }
    const { $from, from, to, empty } = tt.state.selection
    for (let depth = $from.depth; depth >= 0; depth--) {
      const node = $from.node(depth)
      if (!node || node.type.name !== 'mcLink') continue
      const before = ($from as unknown as { before: (d?: number) => number }).before(depth)
      const after = $from.after(depth)
      const contentStart = before + 1
      const contentEnd = after - 1
      if (!empty && from <= contentStart && to >= contentEnd && to <= after) {
        tt.view.dispatch(tt.state.tr.delete(before, after))
        tt.commands?.setTextSelection?.(before)
      } else if (empty && from === contentStart) {
        tt.commands?.setTextSelection?.(before)
      } else {
        tt.commands?.setTextSelection?.(after)
      }
      return
    }
  } catch {
    // 推导失败按原选区处理
  }
}

/**
 * 块序列插入当前选区锚点（块级粘贴/图片落盘的统一执行）。
 * 与门面 insertBnJsonBlocksAtCursor 同管道：BN json → blockToNode → toJSON →
 * insertContentAt(选区锚点)。段中粘贴时拆分段落；
 * insertContentAt 失败（table 单元格等结构约束）退化为当前块后 insertBlocks，
 * 再退化为文档末尾插入。
 */
export function insertBnBlocksAtSelection(editor: BlockNoteEditor, blocks: BnJsonBlock[]): void {
  if (blocks.length === 0) return
  let inserted = false
  try {
    const tt = editor._tiptapEditor as unknown as {
      state: { selection: { anchor: number } }
      commands: { insertContentAt: (pos: number, content: unknown) => boolean }
    }
    const pmSchema = (editor as unknown as { pmSchema: never }).pmSchema
    const containerJsons = blocks.map(
      (block) => (blockToNode(block as never, pmSchema) as { toJSON: () => unknown }).toJSON()
    )
    inserted = tt.commands.insertContentAt(tt.state.selection.anchor, containerJsons as never)
  } catch {
    inserted = false
  }
  if (inserted) return
  try {
    const current = editor.getTextCursorPosition().block as { id: string }
    editor.insertBlocks(blocks as never, current, 'after')
  } catch {
    // 光标不在常规块内（如 table 单元格）退化为文档尾部插入
    const doc = editor.document
    const last = doc[doc.length - 1]
    if (last) {
      editor.insertBlocks(blocks as never, last, 'after')
    }
  }
}

/** IR 块序列 → BN json → 选区插入（块级粘贴的统一执行） */
function insertIrBlocks(editor: BlockNoteEditor, blocks: IrBlock[]): void {
  if (blocks.length === 0) return
  const conversion = irBlocksToBnJson(blocks)
  if (conversion.jsonBlocks.length === 0) return
  insertBnBlocksAtSelection(editor, conversion.jsonBlocks)
}

function insertInlineIr(editor: BlockNoteEditor, inlines: Parameters<typeof irInlinesToBn>[0]): void {
  const content = irInlinesToBn(inlines)
  if (content.length === 0) return
  editor.insertInlineContent(content as never, { updateSelection: true })
}

/** 执行 pasteLogic 的非图片分支；返回是否已接管 */
function executeTextDecision(editor: BlockNoteEditor, decision: PasteDecision): boolean {
  if (decision.kind === 'equation') {
    const blocks: IrBlock[] = []
    for (const segment of decision.analysis.segments) {
      if (segment.kind === 'equation') {
        // 公式段直出 equationBlock，LaTeX 逐字符保留（pasteLogic 已 sanitize）
        blocks.push({
          kind: 'equationBlock',
          latex: segment.latex,
          byteStart: 0,
          byteEnd: 0,
          rawText: '',
          gapBefore: ''
        })
      } else {
        blocks.push(...segment.blocks)
      }
    }
    insertIrBlocks(editor, blocks)
    return true
  }
  if (decision.kind === 'markup') {
    if (decision.analysis.mode === 'inline' && decision.analysis.inlines) {
      insertInlineIr(editor, decision.analysis.inlines)
    } else {
      insertIrBlocks(editor, decision.analysis.blocks)
    }
    return true
  }
  if (decision.kind === 'markdown') {
    if (decision.analysis.mode === 'inline' && decision.analysis.inlines) {
      insertInlineIr(editor, decision.analysis.inlines)
    } else {
      insertIrBlocks(editor, decision.analysis.blocks)
    }
    return true
  }
  if (decision.kind === 'markdownlink') {
    if (decision.analysis.mode === 'inline' && decision.analysis.inlines) {
      insertInlineIr(editor, decision.analysis.inlines)
    } else {
      insertIrBlocks(editor, decision.analysis.blocks)
    }
    return true
  }
  if (decision.kind === 'barelink') {
    insertInlineIr(editor, decision.analysis.inlines)
    return true
  }
  return false
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

interface SaveImageApi {
  workbench: {
    saveImage: (
      workspaceRoot: string,
      documentRelativePath: string,
      payload: { dataUrl?: string; base64?: string; fileName?: string }
    ) => Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }>
    importImageFile: (
      workspaceRoot: string,
      documentRelativePath: string,
      sourceAbsolutePath: string
    ) => Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }>
  }
}

/**
 * 图片文件落盘并插入 customImage 块（异步）。
 * - `mode: 'paste'`：不传 fileName，主进程按 `Pasted image <ts>` 统一命名；
 * - `mode: 'drop'`：优先 importImageFile 保原名；浏览器拖入拿不到路径时退化 dataUrl + 原名。
 */
export async function saveAndInsertImages(
  editor: BlockNoteEditor,
  files: readonly File[],
  context: PasteHostContext,
  mode: 'paste' | 'drop'
): Promise<void> {
  const api = (window as unknown as { api?: SaveImageApi }).api
  if (!api?.workbench || !context.workspacePath || !context.activeFilePath) return
  const workspacePath = context.workspacePath
  const activeFilePath = context.activeFilePath

  const results: BnJsonBlock[] = []
  for (const file of files) {
    try {
      let saved: { relativePath: string } | null = null
      if (mode === 'drop') {
        const absPath =
          (file as File & { path?: string }).path ??
          ((window as Window & { electron?: { webUtils?: { getPathForFile?: (f: File) => string } } })
            .electron?.webUtils?.getPathForFile?.(file) ?? '')
        if (absPath) {
          const res = await api.workbench.importImageFile(workspacePath, activeFilePath, absPath)
          if (res.success && res.data) saved = res.data
        } else {
          const dataUrl = await fileToDataUrl(file)
          const res = await api.workbench.saveImage(workspacePath, activeFilePath, {
            dataUrl,
            fileName: file.name
          })
          if (res.success && res.data) saved = res.data
        }
      } else {
        const dataUrl = await fileToDataUrl(file)
        const res = await api.workbench.saveImage(workspacePath, activeFilePath, { dataUrl })
        if (res.success && res.data) saved = res.data
      }
      if (saved) {
        results.push({
          type: 'customImage',
          props: { src: saved.relativePath, alt: file.name }
        })
      }
    } catch {
      // 单张失败不阻塞其余图片（逐文件 try/catch）
    }
  }
  if (results.length === 0) return

  // 异步落盘完成时选区可能已移动——插入点为落盘完成时刻的选区
  insertBnBlocksAtSelection(editor, results)
  context.refreshFileTree?.()
}

/**
 * pasteHandler 工厂（挂载于 useCreateBlockNote 选项，见交付报告挂接清单）。
 * 同步阶段只做判定与接管声明；图片落盘异步完成后插入。
 */
export function createMarkdownPasteHandler(
  getContext: () => PasteHostContext
): (context: {
  event: ClipboardEvent
  editor: BlockNoteEditor
  defaultPasteHandler: (options?: {
    prioritizeMarkdownOverHTML?: boolean
    plainTextAsMarkdown?: boolean
  }) => boolean | undefined
}) => boolean | undefined {
  return ({ event, editor, defaultPasteHandler }) => {
    const clipboard = event.clipboardData
    if (!clipboard) return undefined

    const files: PasteFileLike[] = Array.from(clipboard.files ?? []).map((file) => ({
      type: file.type,
      name: file.name
    }))
    const text = clipboard.getData('text/plain')
    const html = clipboard.getData('text/html')
    const bnHtml = clipboard.getData(BN_INTERNAL_MIME)
    const hasInternalPayload = Array.from(clipboard.types ?? []).includes(BN_INTERNAL_MIME)

    // 链接内粘贴链接：先把插入点移到当前链接外（完整选中则先删旧链接），避免 mcLink 内嵌 mcLink。
    // 不迁移会序列化出 `[](url)[label](<>)m` 这类错乱文本（实机回归）。
    if (pasteContextAtSelection(editor) === 'link' && clipboardPayloadIsLink(text, html, bnHtml)) {
      prepareLinkSelectionForLinkPaste(editor)
    }

    const decision = decidePasteAction({
      files,
      text,
      html,
      hasInternalPayload,
      context: pasteContextAtSelection(editor)
    })

    if (decision.kind === 'image') {
      event.preventDefault()
      const context = getContext()
      const imageFiles = Array.from(clipboard.files ?? []).filter((file) =>
        decision.analysis.images.some((image) => image.name === file.name && image.type === file.type)
      )
      void saveAndInsertImages(editor, imageFiles, context, 'paste')
      return true
    }
    if (decision.kind === 'passthrough') {
      // 未命中显式 Markdown/语法链的普通纯文本按原样插入（关闭 BN plainTextAsMarkdown），
      // 防止 `<string>`/`<div>` 被 HTML 解析器吞掉或 `_private` 被误转成斜体
      return defaultPasteHandler({
        prioritizeMarkdownOverHTML: false,
        plainTextAsMarkdown: false
      })
    }
    event.preventDefault()
    return executeTextDecision(editor, decision)
  }
}

/** 从 dataTransfer 读取工作区文件拖拽载荷（文件树 MIME；双链插件消费） */
export const WORKSPACE_FILES_MIME = 'application/x-multichat-workspace-files'

export interface WorkspaceDraggedFile {
  path: string
  isDirectory?: boolean
}

export function extractDroppedWorkspaceFiles(dataTransfer: DataTransfer): WorkspaceDraggedFile[] {
  const raw = dataTransfer.getData(WORKSPACE_FILES_MIME)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Array<{ path?: string; isDirectory?: boolean }>
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is WorkspaceDraggedFile => Boolean(item) && typeof item.path === 'string'
    )
  } catch {
    return []
  }
}

const ACCEPTED_IMAGE_TYPES = /^image\//

export interface DropHandling {
  /** 命中的图片文件（需要落盘插入 customImage） */
  images: File[]
  /** 命中的工作区文件相对路径（需要插入双链，忽略目录） */
  workspacePaths: string[]
}

/**
 * 拖拽判定：图片文件与工作区文件链都命中即接管。
 * 纯文本/无命中返回 null 放行默认（DROP_COMMAND 同步 false 语义）。
 */
export function analyzeDrop(dataTransfer: DataTransfer): DropHandling | null {
  const files = Array.from(dataTransfer.files ?? [])
  const images = files.filter((file) => ACCEPTED_IMAGE_TYPES.test(file.type))
  const workspacePaths = extractDroppedWorkspaceFiles(dataTransfer)
    .filter((item) => !item.isDirectory)
    .map((item) => item.path)
  if (images.length === 0 && workspacePaths.length === 0) return null
  return { images, workspacePaths }
}
