/**
 * Lexical 终态 → OfficeSequenceEntry[]（保存时的序列化，纯读不修复）。
 *
 * 结构归一（根下只留顶层块、空段补零宽文本）由编辑期 transform 插件保证，
 * 序列化若仍遇到非法形态按防御策略处理：
 * - 裸 text/tab/linebreak 提升到新段落（无锚点新建块）；
 * - 未知节点类型丢弃并记录 warning（不该发生，发生了也不能让它进保存链）。
 *
 * runs 还原规则：text 节点取 NodeState 载荷的 data（text 覆盖为节点当前文本）、
 * tab → '\t'、linebreak → '\n'，相邻同载荷节点在 worker mergeRuns 自然合并。
 */
import {
  $getRoot,
  $isLineBreakNode,
  $isTabNode,
  $isTextNode,
  type LexicalEditor,
  type LexicalNode,
  type TextNode
} from 'lexical'
import {
  $getRunPayload,
  $isDocxLockedNode,
  $isDocxParagraphNode,
  type DocxParagraphMeta,
  type DocxParagraphNode
} from './docxNodes'
import type {
  OfficeEditedBlock,
  OfficeSequenceEntry
} from '../../../../../shared/types/officeEdit'

type R = Record<string, unknown>

function runFromPayloadCarrier(node: LexicalNode, text: string): R {
  const payload = $getRunPayload(node as TextNode)
  const base: R = payload.data ? { ...payload.data } : {}
  base.text = text
  return base
}

export interface SerializeResult {
  sequence: OfficeSequenceEntry[]
  warnings: string[]
}

function mergeFormatWithPatch(meta: DocxParagraphMeta): Record<string, unknown> | undefined {
  if (!meta.format && !meta.formatPatch) return undefined
  const merged: Record<string, unknown> = { ...(meta.format ?? {}), ...(meta.formatPatch ?? {}) }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function editedFromRuns(meta: DocxParagraphMeta, runs: R[]): OfficeEditedBlock {
  return {
    blockId: meta.blockId,
    docxIndex: meta.docxIndex,
    type: meta.blockType,
    level: meta.level,
    outlineOnly: meta.outlineOnly,
    styleId: meta.styleId,
    list: meta.list,
    format: mergeFormatWithPatch(meta),
    rawPPr: meta.rawPPr,
    bookmarks: meta.bookmarks,
    hiddenBookmarks: meta.hiddenBookmarks,
    commentStarts: meta.commentStarts,
    commentEnds: meta.commentEnds,
    sdtShell: meta.sdtShell,
    runs
  }
}

function runsOfParagraph(para: DocxParagraphNode, warnings: string[]): R[] {
  const runs: R[] = []
  for (const child of para.getChildren()) {
    if ($isTextNode(child)) {
      runs.push(runFromPayloadCarrier(child, child.getTextContent()))
    } else if ($isTabNode(child)) {
      runs.push(runFromPayloadCarrier(child, '\t'))
    } else if ($isLineBreakNode(child)) {
      runs.push(runFromPayloadCarrier(child, '\n'))
    } else {
      warnings.push(`unexpected inline node ${child.getType()} dropped`)
    }
  }
  return runs
}

export function serializeEditor(editor: LexicalEditor): SerializeResult {
  const warnings: string[] = []
  const sequence: OfficeSequenceEntry[] = []

  editor.getEditorState().read(() => {
    const root = $getRoot()
    for (const child of root.getChildren()) {
      if ($isDocxParagraphNode(child)) {
        sequence.push({ edited: editedFromRuns(child.getMeta(), runsOfParagraph(child, warnings)) })
        continue
      }
      if ($isDocxLockedNode(child)) {
        const view = child.getView()
        if (view.docxIndex !== null) {
          sequence.push({ anchor: view.docxIndex })
        }
        continue
      }
      if ($isTextNode(child) || $isTabNode(child) || $isLineBreakNode(child)) {
        warnings.push(`bare inline node ${child.getType()} lifted into new paragraph`)
        const meta: DocxParagraphMeta = { blockId: null, docxIndex: null, blockType: 'paragraph' }
        const text = $isTextNode(child) ? child.getTextContent() : $isTabNode(child) ? '\t' : '\n'
        sequence.push({ edited: editedFromRuns(meta, [runFromPayloadCarrier(child, text)]) })
        continue
      }
      warnings.push(`unknown top-level node ${child.getType()} dropped`)
    }
  })

  return { sequence, warnings }
}