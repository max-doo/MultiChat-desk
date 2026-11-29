/**
 * 开发态最小复现实验室（不进生产包：仅 WorkbenchDocxEditor 的 import.meta.env.DEV
 * 分支动态引用）。用于二分定位 undo push 侧失效的根因——按场景逐级叠加 docx 编辑器
 * 的私有要素（自定义节点/NodeState 载荷/格式同步插件逻辑），在纯 Lexical 环境
 * （无 React/HMR/工具栏）对比删除操作的 history push 行为。
 */
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  $isTextNode,
  createEditor,
  DELETE_CHARACTER_COMMAND,
  HISTORY_MERGE_TAG,
  KEY_BACKSPACE_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  type TextNode
} from 'lexical'
import { registerRichText } from '@lexical/rich-text'
import { createEmptyHistoryState, registerHistory, type HistoryState } from '@lexical/history'
import {
  $getRunPayload,
  $patchRunData,
  $setRunPayload,
  DocxLockedNode,
  DocxParagraphNode
} from './docxNodes'
import { runStyleOf } from './docxBlockMapping'

const FORMAT_BIT_KEYS: Array<[number, string]> = [
  [1, 'bold'],
  [2, 'italic'],
  [4, 'strike'],
  [8, 'underline']
]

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

export interface LabResult {
  scenario: string
  updates: Array<{ tags: string[]; dl: number; de: number }>
  undoLenAfterDelete: number
  textAfterDelete: string
  textAfterUndo: string
  undoWorked: boolean
}

export async function runDocxLab(scenario: string): Promise<LabResult> {
  const useCustomNodes = scenario !== 'plain'
  const usePayload = scenario === 'customPayload' || scenario === 'customSync'
  const useSync = scenario === 'customSync'
  const ed: LexicalEditor = createEditor({
    namespace: 'docxlab',
    nodes: useCustomNodes ? [DocxParagraphNode, DocxLockedNode] : [],
    onError: (err: Error) => console.error('[docxlab]', err)
  })
  // 挂到隐藏 DOM root：headless 下每次 update 从 DOM 重读选区（恒 null），
  // 选区无法跨 update 存活，删除命令永远落空——必须走真实 DOM 才有鉴别力
  const host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:-9999px;top:0;width:600px;height:400px;overflow:hidden;'
  host.contentEditable = 'true'
  document.body.appendChild(host)
  ed.setRootElement(host)
  registerRichText(ed)
  const hist: HistoryState = createEmptyHistoryState()
  registerHistory(ed, hist, 300)

  const updates: Array<{ tags: string[]; dl: number; de: number }> = []
  ed.registerUpdateListener(({ tags, dirtyLeaves, dirtyElements }) => {
    updates.push({ tags: Array.from(tags), dl: dirtyLeaves.size, de: dirtyElements.size })
    if (useSync) {
      if (tags.has(HISTORY_MERGE_TAG) || tags.has('docx-init')) return
      if (dirtyLeaves.size === 0 && dirtyElements.size === 0) return
      const keys = new Set<string>()
      for (const key of dirtyLeaves) keys.add(key)
      queueMicrotask(() => {
        ed.update(() => {
          const nodeMap = ed.getEditorState()._nodeMap
          for (const key of keys) {
            const node = nodeMap.get(key)
            if (node && $isTextNode(node)) syncRunDataWithFormatBits(node)
          }
        }, { tag: ['docx-format-sync', HISTORY_MERGE_TAG] })
      })
    }
  })

  ed.update(() => {
    const root = $getRoot()
    const text = 'This is a plain paragraph with some text.'
    const node = $createTextNode(text)
    if (usePayload) {
      $setRunPayload(node, { runRef: 0, data: { text } })
      node.setStyle(runStyleOf($getRunPayload(node).data ?? null))
    }
    if (useCustomNodes) {
      const para = new DocxParagraphNode({ blockId: 'b1', docxIndex: 1, blockType: 'paragraph' })
      root.append(para)
      para.append(node)
    } else {
      const para = $createParagraphNode()
      root.append(para)
      para.append(node)
    }
  }, { tag: 'docx-init' })

  const readText = (): string => {
    let out = ''
    ed.getEditorState().read(() => {
      const root = $getRoot()
      out = root.getTextContent().slice(0, 28)
    })
    return out
  }

  await new Promise((resolve) => setTimeout(resolve, 300))

  // 删除一个字符（select 4,4 + KEY_BACKSPACE）
  ed.update(() => {
    const root = $getRoot()
    const para = root.getFirstChild()
    if (!para) return
    const texts: TextNode[] = []
    const walk = (n: LexicalNode): void => {
      if (n.getType() === 'text') texts.push(n as unknown as TextNode)
      else if ($isElementNode(n)) n.getChildren().forEach(walk)
    }
    walk(para)
    if (texts.length) texts[0].select(4, 4)
  })
  const evt = new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true })
  ed.dispatchCommand(KEY_BACKSPACE_COMMAND, evt)
  await new Promise((resolve) => setTimeout(resolve, 500))
  // headless 实验室没有 DOM 事件系统，KEY_BACKSPACE 链可能在编辑器侧短路；
  // 若未生效则直接补发 DELETE_CHARACTER 保证删除语义到达（与 rich-text 键盘路径同一终态）
  if (readText() === 'This is a plain paragraph wi') {
    ed.dispatchCommand(DELETE_CHARACTER_COMMAND, true)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  const textAfterDelete = readText()
  const undoLenAfterDelete = hist.undoStack.length

  ed.dispatchCommand(UNDO_COMMAND, undefined)
  await new Promise((resolve) => setTimeout(resolve, 400))
  const textAfterUndo = readText()

  ed.setRootElement(null)
  host.remove()

  return {
    scenario,
    updates,
    undoLenAfterDelete,
    textAfterDelete,
    textAfterUndo,
    undoWorked: textAfterUndo.startsWith('This is a plain')
  }
}
