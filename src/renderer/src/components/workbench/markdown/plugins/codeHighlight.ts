/**
 * 代码块高亮 —— Prism 管线。
 *
 * 方案决策：
 * 不采用 prosemirror-highlight——它只支持 lezer/highlight.js/shiki 三类解析器，
 * 不支持 Prism；换引擎意味着 token 类型体系与现有 PlaygroundEditorTheme__token*
 * 样式整套重映射，视觉无法对齐现状。故采用**自绘 token 渲染**：ProseMirror
 * inline decoration + Prism.tokenize，token 类型直接映射到既有 CSS 类，
 * 视觉与主题（亮/暗）自然对齐。
 *
 * 大文件护栏：单块代码文本超过
 * PRISM_HIGHLIGHT_CHAR_LIMIT（100k 字符）时跳过 tokenize（行号不受影响，由 React 渲染），
 * 防止粘贴超大文件时主线程被 Prism 长时间占用。
 *
 * 行号槽变迁：原 data-gutter 伪元素方案（Decoration.node 承载，规避插件 update
 * 链路直写 DOM 的自激死循环冻结禁区）在 React frame 渲染下失效——node decoration
 * 的属性落在 nodeview 包装器（display:contents 的 react-renderer 节点）上而非
 * .bn-block-content，伪元素绘制位置与内容脱轨。行号已迁移到 nodes/codeBlock.tsx
 * 的 React 渲染（frame slot 内的 flex 槽位），本插件只保留 inline token 高亮。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { AttrStep, DocAttrStep } from '@tiptap/pm/transform'
import Prism from 'prismjs'
import 'prismjs/components/prism-markdown'
import 'prismjs/components/prism-javascript'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-css'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-yaml'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-csharp'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-sql'
import 'prismjs/components/prism-jsx'
import 'prismjs/components/prism-tsx'
import 'prismjs/components/prism-mermaid'

const DEFAULT_CODE_LANGUAGE = 'javascript'

/** 单块超过该字符数跳过 Prism 高亮（行号仍渲染）——新增防御护栏，见文件头说明 */
export const PRISM_HIGHLIGHT_CHAR_LIMIT = 100_000

/** tokenize 结果缓存上限：超出即清空（编辑流下旧文本天然失效，无需 LRU） */
const TOKEN_CACHE_LIMIT = 200

// Prism 语言别名归一
const LANGUAGE_ALIAS: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  yml: 'yaml',
  md: 'markdown',
  html: 'markup',
  htm: 'markup',
  xml: 'markup',
  svg: 'markup',
  cs: 'csharp',
  objc: 'objectivec',
  kt: 'kotlin',
  mmd: 'mermaid'
}

/** token 类型 → 主题类名（沿用 WorkbenchEditor.tsx 的 codeHighlight 表） */
const TOKEN_CLASS: Record<string, string> = {
  atrule: 'PlaygroundEditorTheme__tokenAttr',
  attr: 'PlaygroundEditorTheme__tokenAttr',
  boolean: 'PlaygroundEditorTheme__tokenProperty',
  builtin: 'PlaygroundEditorTheme__tokenSelector',
  cdata: 'PlaygroundEditorTheme__tokenComment',
  char: 'PlaygroundEditorTheme__tokenSelector',
  class: 'PlaygroundEditorTheme__tokenFunction',
  'class-name': 'PlaygroundEditorTheme__tokenFunction',
  comment: 'PlaygroundEditorTheme__tokenComment',
  // yaml 键名（prism-yaml 原生产出 key token）
  key: 'PlaygroundEditorTheme__tokenAttr',
  constant: 'PlaygroundEditorTheme__tokenProperty',
  deleted: 'PlaygroundEditorTheme__tokenProperty',
  doctype: 'PlaygroundEditorTheme__tokenComment',
  entity: 'PlaygroundEditorTheme__tokenOperator',
  function: 'PlaygroundEditorTheme__tokenFunction',
  important: 'PlaygroundEditorTheme__tokenVariable',
  inserted: 'PlaygroundEditorTheme__tokenSelector',
  keyword: 'PlaygroundEditorTheme__tokenAttr',
  namespace: 'PlaygroundEditorTheme__tokenVariable',
  number: 'PlaygroundEditorTheme__tokenProperty',
  operator: 'PlaygroundEditorTheme__tokenOperator',
  prolog: 'PlaygroundEditorTheme__tokenComment',
  property: 'PlaygroundEditorTheme__tokenProperty',
  punctuation: 'PlaygroundEditorTheme__tokenPunctuation',
  regex: 'PlaygroundEditorTheme__tokenVariable',
  selector: 'PlaygroundEditorTheme__tokenSelector',
  string: 'PlaygroundEditorTheme__tokenSelector',
  symbol: 'PlaygroundEditorTheme__tokenProperty',
  tag: 'PlaygroundEditorTheme__tokenProperty',
  url: 'PlaygroundEditorTheme__tokenOperator',
  variable: 'PlaygroundEditorTheme__tokenVariable'
}

interface PrismTokenLike {
  type: string
  alias?: string | string[]
  content: string | PrismTokenLike | Array<string | PrismTokenLike>
}

type TokenContent = string | PrismTokenLike | Array<string | PrismTokenLike>

export interface FlatToken {
  text: string
  type: string | null
}

/** 递归拍平 Prism token 流，继承父类型（tokenizeToNodes 的类型传递） */
export function flattenPrismTokens(token: TokenContent, inheritedType: string | null, out: FlatToken[]): void {
  if (typeof token === 'string') {
    if (token) out.push({ text: token, type: inheritedType })
    return
  }
  if (Array.isArray(token)) {
    token.forEach((part) => flattenPrismTokens(part, inheritedType, out))
    return
  }
  flattenPrismTokens(token.content, token.type || inheritedType, out)
}

export function normalizePrismLanguage(rawLanguage: string): string {
  const raw = (rawLanguage || DEFAULT_CODE_LANGUAGE).toLowerCase()
  const normalized = LANGUAGE_ALIAS[raw] || raw
  return normalized in Prism.languages ? normalized : DEFAULT_CODE_LANGUAGE
}

/**
 * 语言是否被已装载的 Prism grammar 支持（含别名归一）。
 * 不支持时返回 null（调用方应跳过高亮而非回落 javascript）——
 * 未知语言的围栏内容按 javascript 染色是误导，留 base 文本色更符合预期。
 */
export function resolveSupportedLanguage(rawLanguage: string): string | null {
  if (!rawLanguage) return null
  const normalized = LANGUAGE_ALIAS[rawLanguage.toLowerCase()] || rawLanguage.toLowerCase()
  return normalized in Prism.languages ? normalized : null
}

/** token 类型 → 主题类名查询（源码模式围栏高亮与 BN 侧共用同一映射表，保证两模式视觉一致） */
export function codeTokenClass(tokenType: string | null): string | undefined {
  return tokenType ? TOKEN_CLASS[tokenType] : undefined
}

const tokenCache = new Map<string, FlatToken[] | null>()

/** tokenize（带缓存与规模护栏）；无语法/超限时返回 null */
export function tokenizeCode(text: string, rawLanguage: string): FlatToken[] | null {
  if (text.length > PRISM_HIGHLIGHT_CHAR_LIMIT) return null
  const key = `${rawLanguage}${text}`
  if (tokenCache.has(key)) {
    return tokenCache.get(key) ?? null
  }
  const language = normalizePrismLanguage(rawLanguage)
  const grammar = Prism.languages[language]
  let result: FlatToken[] | null = null
  if (grammar) {
    try {
      const flat: FlatToken[] = []
      flattenPrismTokens(Prism.tokenize(text, grammar) as unknown as TokenContent, null, flat)
      result = flat
    } catch {
      result = null
    }
  }
  if (tokenCache.size >= TOKEN_CACHE_LIMIT) {
    tokenCache.clear()
  }
  tokenCache.set(key, result)
  return result
}

interface CodeBlockScan {
  pos: number
  nodeSize: number
  text: string
  language: string
}

interface ScanDoc {
  descendants: (
    cb: (
      node: {
        type: { name: string }
        attrs: Record<string, unknown>
        isTextblock: boolean
        textContent: string
        nodeSize: number
      },
      pos: number
    ) => boolean | void
  ) => void
}

/** 收集文档中的 codeBlock（顶层与嵌套一并处理） */
export function scanCodeBlocks(doc: ScanDoc): CodeBlockScan[] {
  const blocks: CodeBlockScan[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      blocks.push({
        pos,
        nodeSize: node.nodeSize,
        text: node.textContent,
        language: typeof node.attrs.language === 'string' ? node.attrs.language : ''
      })
      return false
    }
    return true
  })
  return blocks
}

/** 为一个代码块构建 inline decorations（token 偏移相对块内容起点 pos+1） */
export function buildCodeDecorations(block: CodeBlockScan): Decoration[] {
  const tokens = tokenizeCode(block.text, block.language)
  if (!tokens) return []
  const decorations: Decoration[] = []
  let offset = block.pos + 1
  for (const token of tokens) {
    const start = offset
    const end = offset + token.text.length
    offset = end
    const className = token.type ? TOKEN_CLASS[token.type] : undefined
    if (!className || end === start) continue
    decorations.push(Decoration.inline(start, end, { class: className }))
  }
  return decorations
}

/** 插件 key 导出（测试与诊断用；语义上属内部实现细节） */
export const mcCodeHighlightPluginKey = new PluginKey<DecorationSet>('mcCodeHighlight')

/** 为一个代码块收集全部 decoration：仅 inline token 高亮（行号由 React frame 渲染） */
function collectBlockDecorations(block: CodeBlockScan): Decoration[] {
  return buildCodeDecorations(block)
}

/**
 * 扫描区间（已按 ±1 扩张）内与区间相交的代码块，父容器相交即回报，含嵌套。
 * nodesBetween 的回调返回 false 表示不下钻，codeBlock 自身的 text* 内容无需遍历。
 */
function scanCodeBlocksInRange(doc: ScanDoc, from: number, to: number): CodeBlockScan[] {
  const size = (doc as unknown as { content: { size: number } }).content.size
  const scanFrom = Math.max(0, Math.min(from, size))
  const scanTo = Math.max(scanFrom, Math.min(to, size))
  const blocks: CodeBlockScan[] = []
  ;(
    doc as unknown as {
      nodesBetween: (
        from: number,
        to: number,
        cb: (node: unknown, pos: number) => boolean | void
      ) => void
    }
  ).nodesBetween(scanFrom, scanTo, (node, pos) => {
    const typed = node as {
      type: { name: string }
      attrs: Record<string, unknown>
      textContent: string
      nodeSize: number
    }
    if (typed.type.name === 'codeBlock') {
      blocks.push({
        pos,
        nodeSize: typed.nodeSize,
        text: typed.textContent,
        language: typeof typed.attrs.language === 'string' ? typed.attrs.language : ''
      })
      return false
    }
    return true
  })
  return blocks
}

function hasAttrSteps(transaction: { steps: readonly unknown[] }): boolean {
  return transaction.steps.some((step) => step instanceof AttrStep || step instanceof DocAttrStep)
}

/**
 * tiptap 扩展形态的高亮插件（经 `_tiptapOptions.extensions` 挂载，见交付报告挂接清单）。
 * 增量重建（2026-12-03 大文档性能实证修订，替换原「每事务全量重扫」）：
 * 旧实现对每个事务重扫全文并重建 DecorationSet，15k 块文档下输入延迟约 900ms，
 * 禁用本插件后降到约 200ms——全量重扫是输入延迟的最大单点。
 * 现在只处理 `tr.changedRange()` 覆盖到的代码块：
 * - 先 `prev.map(tr.mapping, tr.doc)` 平移既有装饰；
 * - 删除单位与重建单位必须同为整块（2026-12-03 独立审查 P0 返修）：
 *   `DecorationSet.add` 不去重，若只按 ±1 变更区间删除而按整块重建，区间外的
 *   旧 token 装饰永不删除，与新装饰重叠累积——视觉染色错位且成本随击键数增长。
 *   故先扫描相交代码块，再对每个块按完整 [pos, pos+nodeSize] 清除装饰后整块重建；
 *   块间装饰互不相交（node 装饰边界互差 ≥1），逐块删除不会误伤未变更邻块。
 * - AttrStep/DocAttrStep（代码块 language 切换）changedRange 覆盖不到，全量重建兜底。
 * tokenize 按 (language,text) 缓存的语义不变。
 */
export const markdownCodeHighlightExtension = Extension.create({
  name: 'mcCodeHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mcCodeHighlightPluginKey,
        state: {
          init: (_config, state) => {
            const decorations: Decoration[] = []
            for (const block of scanCodeBlocks(state.doc as unknown as ScanDoc)) {
              decorations.push(...collectBlockDecorations(block))
            }
            return DecorationSet.create(state.doc, decorations)
          },
          apply: (tr, prev, _oldState, newState) => {
            if (!tr.docChanged) return prev
            const doc = newState.doc
            if (hasAttrSteps(tr)) {
              const rebuild: Decoration[] = []
              for (const block of scanCodeBlocks(doc as unknown as ScanDoc)) {
                rebuild.push(...collectBlockDecorations(block))
              }
              return DecorationSet.create(doc, rebuild)
            }
            const range = tr.changedRange()
            if (!range) return prev

            const scanFrom = Math.max(0, range.from - 1)
            const scanTo = range.to + 1
            let next = prev.map(tr.mapping, doc)
            const blocks = scanCodeBlocksInRange(doc as unknown as ScanDoc, scanFrom, scanTo)
            for (const block of blocks) {
              const stale = next.find(block.pos, block.pos + block.nodeSize)
              if (stale.length > 0) next = next.remove(stale)
            }
            const additions: Decoration[] = []
            for (const block of blocks) {
              additions.push(...collectBlockDecorations(block))
            }
            return additions.length > 0 ? next.add(doc, additions) : next
          }
        },
        props: {
          decorations(state) {
            return mcCodeHighlightPluginKey.getState(state)
          }
        }
      })
    ]
  }
})
