/**
 * docx 编辑行为插件：保真规则的执行层。
 *
 * 职责：
 * 1. 删除/合并拦截：锁定块不可删除、不可跨越合并；含书签/批注端点的段落禁止合并（v1 保守）。
 *    守卫统一挂在 DELETE_CHARACTER/WORD/LINE 命令层（而非键盘事件层）——任何删除路径
 *    （键盘/beforeinput/程序化 dispatch）都经过同一条纵深防线；
 * 2. 粘贴收敛：外部内容一律按纯文本插入（外来 HTML 携带未知节点类型是保真污染源）；
 * 3. 行内格式同步：Lexical format bitset → runData 布尔直接格式。
 *    关键语义：effective.source[key]==='direct' 标记原始 XML 的直接声明——
 *    此类键永不撤销（可能在承重位置，撤销会反转样式链视觉）；
 *    无原始直接声明时 eff[key] 即"无键链值"，bitset 回到链值即撤销直接声明
 *    （"改了又改回"自然退化、不产生 <w:b w:val="0"/> 冻结噪声），
 *    偏离链值才写直接格式。被动 dirty 节点（删除邻位文本等）bitset 与链值
 *    天然一致，同步恒为 no-op——不产生额外 update，撤销栈不受污染。
 * 4. 选区状态上报：供工具栏回显（当前格式/字体/字号/对齐等）。
 *
 * 注意：本插件不注册空段补齐 transform——Lexical 原生允许空段落（渲染为 br），
 * 补空文本会与 $normalizeTextNode 的空简单文本回收形成递归环（P0 返修教训）。
 * 空段序列化天然产出 runs: []（保存为空 <w:p/>，合法 OOXML）。
 */
import { useEffect } from 'react'
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  DELETE_CHARACTER_COMMAND,
  DELETE_LINE_COMMAND,
  DELETE_WORD_COMMAND,
  HISTORY_MERGE_TAG,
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

const FORMAT_BIT_KEYS: Array<[number, string]> = [
  [FORMAT_BOLD, 'bold'],
  [FORMAT_ITALIC, 'italic'],
  [FORMAT_STRIKETHROUGH, 'strike'],
  [FORMAT_UNDERLINE, 'underline']
]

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

/** 回退删除（段首）的合并防护：前邻锁定块或任一端点段落则拒绝 */
function guardBackwardMerge(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  const anchor = selection.anchor
  const node = anchor.getNode()
  const para = $isDocxParagraphNode(node)
    ? node
    : (node.getParents().find($isDocxParagraphNode) as DocxParagraphNode | undefined)
  if (!para) return false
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

/** 前向删除（段末）的合并防护：对称语义 */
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

/**
 * bitset → runData 同步（基准原视觉值语义，见文件头第 3 条）。
 * 返回是否有实质写入——被动 dirty 节点恒 false，不产生历史噪声。
 */
function syncRunDataWithFormatBits(node: TextNode): void {
  const payload = $getRunPayload(node)
  const data = payload.data ?? null
  const eff = (data?.effective ?? null) as Record<string, unknown> | null
  const effSource = (eff?.source ?? null) as Record<string, unknown> | null
  const format = node.getFormat()
  const patch: Record<string, unknown> = {}
  let changed = false
  for (const [bit, key] of FORMAT_BIT_KEYS) {
    const bitVal = (format & bit) !== 0
    // effective.source[key] === 'direct' 标记原始 XML 存在该 key 的直接声明。
    // 有原始直接声明的 key 永不 strip——它可能在与样式链相反的承重位置
    // （如链上 bold=true 时的 <w:b w:val="0"/>），strip 会让视觉反转；
    // 无原始直接声明时 eff[key] 恰是"无键链值"，bitset 回到链值即可安全 strip
    // （含"改了又改回"自然退化，原始键不受污染——未触碰语义由 worker 签名比较最终兜底）。
    const hadOriginalDirect = effSource?.[key] === 'direct'
    if (!hadOriginalDirect) {
      const chainVisual = Boolean(eff?.[key])
      if (bitVal === chainVisual) {
        if (data && key in data) {
          patch[key] = undefined
          changed = true
        }
      } else if (!data || data[key] !== bitVal) {
        patch[key] = bitVal
        changed = true
      }
    } else {
      if (!data || data[key] !== bitVal) {
        patch[key] = bitVal
        changed = true
      }
    }
  }
  if (!changed) return
  $patchRunData(node, patch)
  node.setStyle(runStyleOf($getRunPayload(node).data ?? null))
}

export function DocxBehaviorPlugin(props: {
  onSelectionSnapshot: (snapshot: DocxSelectionSnapshot | null) => void
  onContentEdited: () => void
}): null {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    // —— 删除防护：统一挂在删除命令层（纵深防御，任何触发路径同规则） ——
    const guardDelete = (backward: boolean): boolean => {
      if (guardLockedDeletion()) return true
      return backward ? guardBackwardMerge() : guardForwardMerge()
    }
    const removalGuards = [
      editor.registerCommand(
        DELETE_CHARACTER_COMMAND,
        (backward) => guardDelete(backward === true),
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        DELETE_WORD_COMMAND,
        (backward) => guardDelete(backward === true),
        COMMAND_PRIORITY_CRITICAL
      ),
      editor.registerCommand(
        DELETE_LINE_COMMAND,
        (backward) => guardDelete(backward === true),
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
      if (tags.has(HISTORY_MERGE_TAG) || tags.has('docx-init')) return
      const hasDirty = dirtyElements.size > 0 || dirtyLeaves.size > 0
      if (!hasDirty) return
      // bitset 同步需在独立 update 中写回；用 microtask 避免监听器内嵌套更新。
      // 同步 update 同时携带 history-merge：被 HistoryPlugin 合并进前一条历史条目，
      // 否则撤销需要先回退同步尾巴、再一次才回退真实编辑（undo 双次缺陷）。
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
          }, { tag: ['docx-format-sync', HISTORY_MERGE_TAG] })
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
