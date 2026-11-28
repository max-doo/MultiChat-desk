/**
 * docx 编辑行为插件：保真规则的执行层。
 *
 * 职责：
 * 1. 结构归一（node transform）：段落不允许为空（补零宽文本占位，保存时空段=无 runs）；
 * 2. 删除/合并拦截：锁定块不可删除、不可跨越合并；含书签/批注端点的段落禁止合并（v1 保守）；
 * 3. 粘贴收敛：外部内容一律按纯文本插入（外来 HTML 携带未知节点类型是保真污染源）；
 * 4. 行内格式命令（粗斜下划线删除线）：同时写 Lexical format bitset 与 runData 布尔；
 * 5. 选区状态上报：供工具栏回显（当前格式/字体/字号/对齐等）。
 */
import { useEffect } from 'react'
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $createTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  DELETE_CHARACTER_COMMAND,
  DELETE_LINE_COMMAND,
  DELETE_WORD_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
  PASTE_COMMAND,
  SELECTION_CHANGE_COMMAND,
  type TextNode
} from 'lexical'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $isDocxLockedNode,
  $isDocxParagraphNode,
  $patchRunData,
  $getRunPayload,
  DocxParagraphNode
} from './docxNodes'
import { runStyleOf } from './docxBlockMapping'

const FORMAT_BOLD = 1
const FORMAT_ITALIC = 2
const FORMAT_STRIKETHROUGH = 4
const FORMAT_UNDERLINE = 8

const BIT_TO_RUN_KEY: Record<number, string> = {
  [FORMAT_BOLD]: 'bold',
  [FORMAT_ITALIC]: 'italic',
  [FORMAT_STRIKETHROUGH]: 'strike',
  [FORMAT_UNDERLINE]: 'underline'
}

export interface DocxSelectionSnapshot {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  fontFamily: string | null
  fontSizePt: number | null
  color: string | null
  highlight: string | null
  align: string | null
  lineSpacing: number | null
  isList: boolean
  listKind: 'bullet' | 'ordered' | null
  blockType: 'paragraph' | 'heading' | 'listItem'
  level?: number
  canIndent: boolean
  inLockedContext: boolean
}

function selectionTouchesLocked(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return false
  return selection.getNodes().some((node) => $isDocxLockedNode(node))
}

/** 删除操作的锁定防护：涉及锁定块一律拒绝（宁滥勿缺，worker 另有重插兜底） */
function guardLockedDeletion(): boolean {
  if (selectionTouchesLocked()) return true
  return false
}

/** 合并禁止条件：任一段落携带书签/批注端点/sdt 包裹（v1 端点归属不保真） */
function paragraphMergeForbidden(para: DocxParagraphNode | null): boolean {
  if (!para) return false
  const meta = para.getMeta()
  return Boolean(
    (meta.bookmarks && meta.bookmarks.length > 0) ||
      (meta.hiddenBookmarks && meta.hiddenBookmarks.length > 0) ||
      (meta.commentStarts && meta.commentStarts.length > 0) ||
      (meta.commentEnds && meta.commentEnds.length > 0) ||
      meta.sdtShell
  )
}

/**
 * 回退删除（Backspace）的合并语义：
 * 选区折叠在段首时——
 *   前邻是锁定块：拒绝合并（锁定块不可被跨过并入）；
 *   前邻段落与本段任一携带端点元数据：拒绝合并（书签/批注端点归属丢失风险）。
 * 返回 true 表示已拦截。
 */
function guardBackwardMerge(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  const anchor = selection.anchor
  const node = anchor.getNode()
  const para = $isDocxParagraphNode(node)
    ? node
    : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)
  if (!para) return false
  // 仅当光标在段落最开头时才涉及合并
  const isAtStart = anchor.offset === 0 && (anchor.type === 'element' || node.getIndexWithinParent() === 0)
  if (!isAtStart) return false
  const prev = para.getPreviousSibling()
  if (!prev) return false
  if ($isDocxLockedNode(prev)) return true
  if ($isDocxParagraphNode(prev) && (paragraphMergeForbidden(prev) || paragraphMergeForbidden(para))) {
    return true
  }
  return false
}

/** 前向删除（Delete 键）在段末的合并语义：对称防护 */
function guardForwardMerge(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  const anchor = selection.anchor
  const node = anchor.getNode()
  const para = $isDocxParagraphNode(node)
    ? node
    : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)
  if (!para) return false
  const textSize = para.getTextContentSize()
  const isAtEnd = anchor.type === 'element' ? anchor.offset >= para.getChildrenSize() : anchor.offset >= textSize
  if (!isAtEnd) return false
  const next = para.getNextSibling()
  if (!next) return false
  if ($isDocxLockedNode(next)) return true
  if ($isDocxParagraphNode(next) && (paragraphMergeForbidden(next) || paragraphMergeForbidden(para))) {
    return true
  }
  return false
}

/** 把 bitset 布尔写回 runData（直接格式模型），并重算内联样式 */
function syncRunDataWithFormatBits(node: TextNode): void {
  const payload = $getRunPayload(node)
  if (!payload.data && payload.runRef === -1 && node.getFormat() === 0) return
  const format = node.getFormat()
  const patch: Record<string, unknown> = {}
  for (const [bitText, key] of Object.entries(BIT_TO_RUN_KEY)) {
    const bit = Number(bitText)
    patch[key] = (format & bit) !== 0
  }
  const prev = payload.data ? { ...payload.data } : {}
  const changed = Object.entries(patch).some(([key, value]) => prev[key] !== value)
  if (!changed) return
  $patchRunData(node, patch)
  const nextPayload = $getRunPayload(node)
  node.setStyle(runStyleOf(nextPayload.data ?? null))
}

export function DocxBehaviorPlugin(props: {
  onSelectionSnapshot: (snapshot: DocxSelectionSnapshot | null) => void
  onContentEdited: () => void
}): null {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    // —— 结构归一：段落不为空 ——
    const removeTransform = editor.registerNodeTransform(DocxParagraphNode, (node) => {
      if (node.getChildrenSize() === 0) {
        node.append($createTextNode(''))
      }
    })

    // 行内格式（FORMAT_TEXT_COMMAND）由 RichTextPlugin 默认处理 bitset；
    // runData 同步在 update listener 统一做（syncRunDataWithFormatBits），避免双写打架。

    // —— 删除防护 ——
    const removalGuards = [
      editor.registerCommand(
        KEY_BACKSPACE_COMMAND,
        (event) => {
          if (guardLockedDeletion() || guardBackwardMerge()) {
            event?.preventDefault()
            return true
          }
          return false
        },
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        KEY_DELETE_COMMAND,
        (event) => {
          if (guardLockedDeletion() || guardForwardMerge()) {
            event?.preventDefault()
            return true
          }
          return false
        },
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        DELETE_CHARACTER_COMMAND,
        () => guardLockedDeletion(),
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        DELETE_WORD_COMMAND,
        () => guardLockedDeletion(),
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        DELETE_LINE_COMMAND,
        () => guardLockedDeletion(),
        COMMAND_PRIORITY_CRITICAL
      )
    ]

    // —— 粘贴收敛为纯文本 ——
    const removePaste = editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        const clipboardData = event instanceof ClipboardEvent ? event.clipboardData : null
        const text = clipboardData?.getData('text/plain')
        if (text === undefined || text === null) return false
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) return false
        event.preventDefault()
        selection.insertRawText(text.replace(/\r\n?/g, '\n'))
        return true
      },
      COMMAND_PRIORITY_CRITICAL
    )

    // —— update 同步：bitset → runData、脏标记上报 ——
    const removeUpdate = editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves, tags }) => {
      if (tags.has('history-merge') || tags.has('docx-init')) return
      const hasDirty = dirtyElements.size > 0 || dirtyLeaves.size > 0
      if (!hasDirty) return
      // bitset 同步需在独立 update 中写回；用 microtask 避免监听器内嵌套更新
      const dirtyKeys = new Set<string>()
      editorState.read(() => {
        for (const key of dirtyLeaves) {
          dirtyKeys.add(key)
        }
      })
      if (dirtyKeys.size > 0) {
        queueMicrotask(() => {
          editor.update(() => {
            for (const key of dirtyKeys) {
              const nodeMap = editor.getEditorState()._nodeMap
              const node = nodeMap.get(key)
              if (node && $isTextNode(node)) syncRunDataWithFormatBits(node)
            }
          }, { tag: 'docx-format-sync' })
        })
      }
      props.onContentEdited()
    })

    // —— 选区状态上报 ——
    const report = (): void => {
      editor.getEditorState().read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          props.onSelectionSnapshot(null)
          return
        }
        props.onSelectionSnapshot(snapshotOfSelection())
      })
    }
    const removeSelection = editor.registerCommand(
      SELECTION_CHANGE_COMMAND,
      () => {
        report()
        return false
      },
      COMMAND_PRIORITY_HIGH
    )
    const removeSelectionUpdate = editor.registerUpdateListener(({ tags }) => {
      if (!tags.has('docx-format-sync')) report()
    })

    return () => {
      removeTransform()
      for (const remove of removalGuards) remove()
      removePaste()
      removeUpdate()
      removeSelection()
      removeSelectionUpdate()
    }
  }, [editor])

  return null
}


// ---------------------------------------------------------------------------
// 选区快照（工具栏回显）
// ---------------------------------------------------------------------------

function snapshotOfSelection(): DocxSelectionSnapshot | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  const nodes = selection.getNodes()
  const textNodes = nodes.filter($isTextNode)
  const first = textNodes[0]
  const para = nodes
    .map((node) => ($isDocxParagraphNode(node) ? node : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)))
    .find((p): p is DocxParagraphNode => Boolean(p))

  const format = first ? first.getFormat() : selection.format
  const payload = first ? $getRunPayload(first) : null
  const data = payload?.data ?? null
  const eff = (data?.effective ?? null) as Record<string, unknown> | null
  const fonts = (eff?.fonts ?? null) as Record<string, unknown> | null

  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
  const numOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null)

  const sizeHp = numOrNull(data?.sizeHalfPoints) ?? numOrNull(eff?.sizeHalfPoints)
  const meta = para?.getMeta()
  const mergedFormat = { ...(meta?.format ?? {}), ...(meta?.formatPatch ?? {}) }
  const effFormat = (meta?.format?.effective ?? null) as Record<string, unknown> | null

  return {
    bold: (format & FORMAT_BOLD) !== 0,
    italic: (format & FORMAT_ITALIC) !== 0,
    underline: (format & FORMAT_UNDERLINE) !== 0,
    strike: (format & FORMAT_STRIKETHROUGH) !== 0,
    fontFamily: strOrNull(data?.font) ?? strOrNull(data?.fontAscii) ?? strOrNull(fonts?.ascii) ?? null,
    fontSizePt: sizeHp !== null ? sizeHp / 2 : null,
    color: strOrNull(data?.color) ?? strOrNull(eff?.color) ?? null,
    highlight: strOrNull(data?.highlight) ?? null,
    align: strOrNull(mergedFormat.align) ?? strOrNull(effFormat?.align) ?? 'left',
    lineSpacing: numOrNull(mergedFormat.lineSpacing) ?? numOrNull(effFormat?.lineSpacing) ?? null,
    isList: Boolean(meta?.list),
    listKind: meta?.list?.kind ?? null,
    blockType: meta?.blockType ?? 'paragraph',
    level: meta?.level,
    canIndent: true,
    inLockedContext: nodes.some((node) => $isDocxLockedNode(node))
  }
}