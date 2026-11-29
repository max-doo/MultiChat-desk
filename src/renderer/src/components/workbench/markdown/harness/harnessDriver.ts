/**
 * headless 端到端验收 harness 驱动 —— w4 交付。
 *
 * 管道（架构契约第一节）：
 *   extractMarkdownEnvelope → parseMarkdownToIr → irBlocksToBnJson
 *   → editor.create + enablePlugins 补丁 → diff + markDirty
 *   → assembleIncrementalMarkdown → joinMarkdownEnvelope → 断言
 *
 * enablePlugins 补丁必要性见 spike 报告发现 B：
 * headless 初始 EditorState 不含 PM 插件（插件在 mount 时才 reconfigure），
 * 不补丁则 undo/inputRules 全都不存在，测的是假语义。
 */

import type { BlockNoteEditor } from '@blocknote/core'
import { extractMarkdownEnvelope, joinMarkdownEnvelope, type MarkdownEnvelope } from '../core/envelope'
import { createFidelitySession, assembleIncrementalMarkdown, type FidelitySession } from '../core/fidelityEngine'
import { parseMarkdownToIr } from '../core/irParse'
import type { IrParseResult } from '../core/irTypes'
import { serializeIrBlock } from '../core/irSerialize'
import {
  assignBindingKeys,
  bnBlockToIr,
  diffBnTopLevel,
  irBlocksToBnJson,
  type BnJsonBlock,
  type MarkdownBnSchema
} from '../core/irBlockNote'
import type { IrBlock } from '../core/irTypes'

/**
 * headless 状态下 tiptap v3 的初始 EditorState 不含任何 PM 插件
 * （移植自 scratch/spike-blocknote/helpers.ts，原文件属 w1 不直接 import）。
 */
export function enablePlugins(editor: BlockNoteEditor): void {
  const tt = editor._tiptapEditor as unknown as {
    extensionManager: { plugins: unknown[] }
    state: { reconfigure: (opts: { plugins: unknown[] }) => object }
  }
  const plugins = tt.extensionManager.plugins
  const reconfigured = tt.state.reconfigure({ plugins })
  editor.prosemirrorView.updateState(reconfigured as never)
}

/** BN document 块 → 纯 JSON 深拷贝（deepEqual/diff 输入；Block 实例本身是不可变持久结构） */
function snapshotDoc(editor: BlockNoteEditor): BnJsonBlock[] {
  return JSON.parse(JSON.stringify(editor.document)) as BnJsonBlock[]
}

function isEmptyParagraphBlock(block: BnJsonBlock): boolean {
  if (block.type !== 'paragraph') return false
  if (block.content === undefined) return true
  if (Array.isArray(block.content) && block.content.length === 0) return true
  if (typeof block.content === 'string') return block.content.length === 0
  return false
}

/**
 * 一次载入的完整保真态。对应 MarkdownEditor.tsx 内部 sync 链的最小可测复刻，
 * 两者共用同一套核心函数，harness 断言即对生产管道的逻辑层验收。
 */
export interface HarnessSession {
  readonly editor: BlockNoteEditor
  readonly envelope: MarkdownEnvelope
  readonly parseResult: IrParseResult
  readonly fidelity: FidelitySession
  /** 编辑器当前顶层块的 binding keys（随每次 handleChange 重算） */
  currentKeys: string[]
  /** onChange 等价物：diff 前后文档 → markDirty（baseline = prev 块序列化） */
  handleChange(): void
  /** flush 等价物：assemble + joinEnvelope，返回完整 markdown */
  flush(): string
  /** 当前文档顶层块快照（纯 JSON） */
  doc(): BnJsonBlock[]
}

export interface CreateHarnessOptions {
  schema: MarkdownBnSchema
  createEditor: (options: { schema: MarkdownBnSchema; initialContent: BnJsonBlock[] }) => BlockNoteEditor
}

/**
 * 以完整 markdown 原文初始化 harness 会话。
 * createEditor 由调用方注入（测试侧包装 BlockNoteEditor.create + enablePlugins），
 * 避免本驱动与 @blocknote/core 创建参数细节耦合。
 *
 * 类型说明：BlockNote 的泛型 schema 体系与自定义 schema 在 TS 层面不协变，
 * 本驱动统一以默认泛型 BlockNoteEditor 为接口面（创建点 as unknown 收敛），
 * 编辑器 JSON 层操作不受泛型影响。
 */
export function createHarnessSession(
  rawMarkdown: string,
  options: CreateHarnessOptions
): HarnessSession {
  const envelope = extractMarkdownEnvelope(rawMarkdown)
  const parseResult = parseMarkdownToIr(envelope.body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initialContent =
    conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]

  const editor = options.createEditor({ schema: options.schema, initialContent })

  // fidelity 拉链：IR 块与 BN 顶层块 1:1（第八节修正案：quote 扁平天然对齐）
  const zip = parseResult.blocks.map((ir: IrBlock, index: number) => ({
    ir,
    keys: [conversion.ids[index]]
  }))
  const fidelity = createFidelitySession(envelope.body, zip, {
    eol: envelope.eol,
    trailingGap: parseResult.trailingGap
  })

  let prevBlocks = snapshotDoc(editor)
  let prevKeys = assignBindingKeys(prevBlocks)

  const serializeBnBlock = (block: BnJsonBlock): string => serializeIrBlock(bnBlockToIr(block))

  const session: HarnessSession = {
    editor,
    envelope,
    parseResult,
    fidelity,
    currentKeys: prevKeys.slice(),
    handleChange(): void {
      const nextBlocks = snapshotDoc(editor)
      const nextKeys = assignBindingKeys(nextBlocks)
      const diff = diffBnTopLevel(prevBlocks, prevKeys, nextBlocks, nextKeys)
      for (const changed of diff.changed) {
        fidelity.markDirty(changed.key, serializeBnBlock(changed.prev))
      }
      prevBlocks = nextBlocks
      prevKeys = nextKeys
      session.currentKeys = nextKeys.slice()
    },
    flush(): string {
      const doc = snapshotDoc(editor)
      const keys = assignBindingKeys(doc)
      const byKey = new Map<string, BnJsonBlock>()
      for (let i = 0; i < doc.length; i++) {
        byKey.set(keys[i], doc[i])
      }
      const currentBlocks = doc.map((block, index) => ({
        key: keys[index],
        isEmptyParagraph: isEmptyParagraphBlock(block)
      }))
      const body = assembleIncrementalMarkdown(fidelity, currentBlocks, (key) => {
        const block = byKey.get(key)
        if (!block) return null
        return serializeBnBlock(block)
      })
      return joinMarkdownEnvelope(envelope, body)
    },
    doc(): BnJsonBlock[] {
      return snapshotDoc(editor)
    }
  }
  return session
}
