/**
 * 代码块高亮 —— 对应 Lexical 版 WorkbenchCodeHighlightPlugin 的 Prism 管线。
 *
 * 方案决策（任务书要求二选一，结论与理由）：
 * 不采用 prosemirror-highlight——它只支持 lezer/highlight.js/shiki 三类解析器，
 * 不支持 Prism；换引擎意味着 token 类型体系与现有 PlaygroundEditorTheme__token*
 * 样式整套重映射，视觉无法对齐现状。故采用**自绘 token 渲染**：ProseMirror
 * inline decoration + Prism.tokenize，token 类型直接映射到既有 CSS 类
 * （与 Lexical 版 WorkbenchEditor 的 codeHighlight 映射表逐字一致），
 * 视觉与主题（亮/暗）自然对齐。
 *
 * 大文件降级：原版 Lexical 插件经全仓与 git 历史核查并不存在规模阈值
 * （任务书此处与现状有出入，报备）。本实现新增明确护栏：单块代码文本超过
 * PRISM_HIGHLIGHT_CHAR_LIMIT（100k 字符）时跳过 tokenize（行号槽保留），
 * 防止粘贴超大文件时主线程被 Prism 长时间占用。属新增防御而非行为回退。
 *
 * 行号槽：原版 registerCodeGutter 写 data-gutter（CSS ::before 渲染）。这里用
 * PM 原生 Decoration.node 承载 class/data-gutter——【冻结根因实证】plugin view
 * 的 update 链路里直接 setAttribute 编辑器 DOM 会触发 PM MutationObserver 回读
 * → parseBetween 标 Structure 损伤 → updateState 重渲染 DOM 销毁属性 → update
 * 再写回 → 无限自激死循环（实机主线程完全卡死，CDP evaluate 无响应）。
 * Decoration.node 的属性由 PM 自身 patchAttributes 在 updateState 内应用
 * （此时 DOM observer 处于 stop 态），是 PM 认可的视图态投影方式，无回读循环。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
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

const DEFAULT_CODE_LANGUAGE = 'javascript'

/** 单块超过该字符数跳过 Prism 高亮（行号仍渲染）——新增防御护栏，见文件头说明 */
export const PRISM_HIGHLIGHT_CHAR_LIMIT = 100_000

/** tokenize 结果缓存上限：超出即清空（编辑流下旧文本天然失效，无需 LRU） */
const TOKEN_CACHE_LIMIT = 200

// Prism 语言别名归一（逐字移植原版 LANG_ALIAS）
const LANGUAGE_ALIAS: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  yml: 'yaml',
  md: 'markdown',
  html: 'markup',
  xml: 'markup',
  svg: 'markup',
  cs: 'csharp',
  objc: 'objectivec',
  kt: 'kotlin'
}

/** token 类型 → 主题类名（逐字移植 WorkbenchEditor.tsx 的 codeHighlight 表） */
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

/** 递归拍平 Prism token 流，继承父类型（对齐原版 tokenizeToNodes 的类型传递） */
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

/** 行号槽 gutter 文本（与原版 registerCodeGutter 同源：1-based 行号逐行拼接） */
export function buildGutterText(text: string): string {
  const lines = text === '' ? 1 : text.split('\n').length
  return Array.from({ length: lines }, (_, index) => index + 1).join('\n')
}

/**
 * 代码块 node decoration：主题容器类 + data-gutter 行号槽。
 * 属性经 PM patchAttributes 应用（updateState 期间 DOM observer 停止），
 * class 与既有 DOM 类做加法合并，不干扰 BN 渲染输出。
 */
export function buildCodeNodeDecoration(block: CodeBlockScan): Decoration {
  return Decoration.node(block.pos, block.pos + block.nodeSize, {
    class: 'PlaygroundEditorTheme__code',
    'data-gutter': buildGutterText(block.text)
  })
}

/** 插件 key 导出（测试与诊断用；语义上属内部实现细节） */
export const mcCodeHighlightPluginKey = new PluginKey<DecorationSet>('mcCodeHighlight')

/** 为一个代码块收集全部 decoration：inline token 高亮 + node 级容器类/行号槽 */
function collectBlockDecorations(block: CodeBlockScan): Decoration[] {
  return [buildCodeNodeDecoration(block), ...buildCodeDecorations(block)]
}

/**
 * tiptap 扩展形态的高亮插件（经 `_tiptapOptions.extensions` 挂载，见交付报告挂接清单）。
 * 每次事务重扫文档构建 DecorationSet；tokenize 按 (language,text) 缓存，
 * 未编辑块零成本，编辑块逐键一次 tokenize（与原版 Lexical 变换同量级）。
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
          apply: (tr, _old, _oldState, newState) => {
            const decorations: Decoration[] = []
            for (const block of scanCodeBlocks(newState.doc as unknown as ScanDoc)) {
              decorations.push(...collectBlockDecorations(block))
            }
            return DecorationSet.create(newState.doc, decorations)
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
