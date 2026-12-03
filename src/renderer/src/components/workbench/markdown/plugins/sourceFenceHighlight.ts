/**
 * 源码模式（CodeMirror）围栏代码块语法高亮 —— 纯逻辑层。
 *
 * 方案决策：复用 WYSIWYG（BlockNote）侧的 Prism 管线而非引入 @codemirror/language-data。
 * 理由：
 * - language-data 会引入整套 lezer 语言包新生产依赖，yaml 还要落到 legacy-modes 质量层；
 *   而 Prism yaml grammar 已在依赖内且两模式共用，视觉天然一致；
 * - lezer-markdown 在无 codeLanguages 配置时把围栏内容统一标为 monospace 单色，
 *   嵌套高亮只能走嵌套 parser 或 decoration 叠加——decoration 叠加正是本方案。
 *
 * 结构：
 * - scanFenceRegions：行级围栏状态机（CommonMark 口径），产出代码内容区间与语言；
 * - buildFenceDecorations：视口裁剪 + Prism tokenize + 合并同类型相邻 token，
 *   输出纯数据 decoration 区间（class 与 codeHighlight 的 TOKEN_CLASS 同源）。
 * CM6 ViewPlugin 胶水层在 WorkbenchSourceEditor.tsx；本模块只用 CM 的 Text 抽象，
 * 不依赖 EditorView/DOM，可 headless 测试。
 */
import type { Text } from '@codemirror/state'
import { tokenizeCode, resolveSupportedLanguage, codeTokenClass } from './codeHighlight'

/** 开围栏：行首至多 3 空格 + ```/~~~ + info 串 */
const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** 闭围栏：行首至多 3 空格 + fence 串，其余位置只允许空白 */
const CLOSE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/

export interface FenceRegion {
  /** 围栏语言（info 串首个词，原文未归一化） */
  language: string
  /** 代码内容绝对区间 [contentFrom, contentTo)：不含开/闭围栏行，跨行内容含中间换行符 */
  contentFrom: number
  contentTo: number
}

export interface FenceDecorationRange {
  from: number
  to: number
  className: string
}

interface OpenFenceState {
  char: string
  length: number
  language: string
  lineNumber: number
}

/**
 * 扫描文档中的围栏代码内容区间（行级状态机，CommonMark 口径）。
 *
 * 口径要点：
 * - 开/闭围栏行首至多 3 空格缩进；闭围栏字符与开围栏同种且长度不短于开围栏；
 * - backtick 开围栏的 info 串含同种 fence 字符时不构成块围栏（CommonMark 反引号规则，
 *   单行 ```code``` 形态因此不会吞掉后续文档——与 IR 解析器单行裁定的视觉一致：
 *   单行块无语言信息，本来也不产生高亮）；
 * - 未闭合围栏延伸到文末（CommonMark）；
 * - 内容区间用行号寻址（contentFromLine..contentToLine → line.from/line.to），
 *   与换行符形态（LF/CRLF）无关；
 * - 开闭相邻的空代码块不产生区间。
 */
export function scanFenceRegions(doc: Text): FenceRegion[] {
  const regions: FenceRegion[] = []
  let open: OpenFenceState | null = null

  const closeRegion = (closeLineNumber: number): void => {
    if (!open) return
    const contentFromLine = open.lineNumber + 1
    const contentToLine = closeLineNumber - 1
    if (contentFromLine <= contentToLine && contentFromLine <= doc.lines) {
      regions.push({
        language: open.language,
        contentFrom: doc.line(contentFromLine).from,
        contentTo: doc.line(Math.min(contentToLine, doc.lines)).to
      })
    }
    open = null
  }

  for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
    const line = doc.line(lineNo)

    if (open) {
      const closeMatch = line.text.match(CLOSE_FENCE_RE)
      if (closeMatch && closeMatch[1][0] === open.char && closeMatch[1].length >= open.length) {
        closeRegion(lineNo)
      }
      continue
    }

    const openMatch = line.text.match(OPEN_FENCE_RE)
    if (!openMatch) continue
    const marker = openMatch[1]
    const info = openMatch[2] ?? ''
    if (info.includes(marker[0])) continue

    open = {
      char: marker[0],
      length: marker.length,
      language: info.trim().split(/\s+/)[0] ?? '',
      lineNumber: lineNo
    }
  }

  if (open) {
    const contentFromLine = open.lineNumber + 1
    if (contentFromLine <= doc.lines) {
      regions.push({
        language: open.language,
        contentFrom: doc.line(contentFromLine).from,
        contentTo: doc.length
      })
    }
  }

  return regions
}

function rangesIntersect(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom < bTo && bFrom < aTo
}

/**
 * 为可见区间内的围栏代码块构建 token 高亮区间（纯数据，不含 CM Decoration 对象）。
 *
 * - 语言不被 Prism 支持（空/未知）或内容超 PRISM_HIGHLIGHT_CHAR_LIMIT 时整块跳过，
 *   视觉回落到 base markdown 高亮的 monospace 色；
 * - tokenize 结果经 (language, text) 缓存，未编辑块零成本；相邻同类型 token 合并，
 *   避免逐 token 的装饰碎片；
 * - 视口裁剪按区间相交判定（块部分可见即整块装饰，tokenize 缓存下单块成本固定）。
 */
export function buildFenceDecorations(
  doc: Text,
  regions: readonly FenceRegion[],
  visibleRanges: readonly { from: number; to: number }[]
): FenceDecorationRange[] {
  const out: FenceDecorationRange[] = []

  for (const region of regions) {
    const language = resolveSupportedLanguage(region.language)
    if (!language) continue
    const visible = visibleRanges.some((vr) =>
      rangesIntersect(region.contentFrom, region.contentTo, vr.from, vr.to)
    )
    if (!visible) continue

    const text = doc.sliceString(region.contentFrom, region.contentTo)
    if (!text) continue
    const tokens = tokenizeCode(text, language)
    if (!tokens) continue

    let cursor = region.contentFrom
    let runStart = -1
    let runEnd = -1
    let runClass: string | null = null

    const flush = (): void => {
      if (runClass !== null && runStart >= 0 && runEnd > runStart) {
        out.push({ from: runStart, to: runEnd, className: runClass })
      }
      runStart = -1
      runEnd = -1
      runClass = null
    }

    for (const token of tokens) {
      const start = cursor
      const end = cursor + token.text.length
      cursor = end
      if (!token.text) continue
      const className = codeTokenClass(token.type) ?? null
      if (className !== null && className === runClass && start === runEnd) {
        runEnd = end
        continue
      }
      flush()
      if (className !== null) {
        runStart = start
        runEnd = end
        runClass = className
      }
    }
    flush()
  }

  out.sort((a, b) => a.from - b.from || a.to - b.to)
  return out
}
