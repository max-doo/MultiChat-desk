/**
 * Markdown 信封（envelope）纯逻辑——BOM / YAML frontmatter / 主导 EOL / 尾换行。
 *
 * 逐行移植自 Lexical 版 `src/renderer/src/components/workbench/markdownSourceMap.ts`
 * 的同名函数（parseMarkdownWithFrontmatter / extractMarkdownEnvelope /
 * convertEol / joinMarkdownEnvelope / detectDominantEol），语义保持一致，
 * 本文件不引入任何内核（Lexical/TipTap/BlockNote）依赖。
 */

export type MarkdownEol = '\r\n' | '\n'

export interface MarkdownEnvelope {
  bom: string
  frontmatter: string | null
  body: string
  eol: MarkdownEol
  hadTrailingNewline: boolean
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/**
 * 分离 BOM、YAML Frontmatter 与正文。
 * frontmatter 命中时返回整个 frontmatter 块（含 `---` 定界行与其尾换行）。
 */
export function parseMarkdownWithFrontmatter(rawContent: string): {
  bom: string
  frontmatter: string | null
  markdownBody: string
} {
  const BOM = String.fromCharCode(0xfeff)
  const bom = rawContent.startsWith(BOM) ? BOM : ''
  const withoutBom = bom ? rawContent.slice(1) : rawContent
  const match = withoutBom.match(FRONTMATTER_RE)
  if (match) {
    return {
      bom,
      frontmatter: match[0],
      markdownBody: withoutBom.slice(match[0].length)
    }
  }
  return { bom, frontmatter: null, markdownBody: withoutBom }
}

/**
 * 探测主导换行符：CRLF 数量大于 0 且不小于裸 LF 数量时判为 CRLF。
 */
export function detectDominantEol(text: string): MarkdownEol {
  let crlf = 0
  let lfOnly = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r' && text[i + 1] === '\n') {
      crlf++
      i++
    } else if (text[i] === '\n') {
      lfOnly++
    }
  }
  return crlf > 0 && crlf >= lfOnly ? '\r\n' : '\n'
}

/**
 * 提取文件信封：BOM / frontmatter / 正文 / 主导 EOL / 文件尾是否有换行。
 * EOL 探测与尾换行判定都以整份原文为准（body 为空时退回原文本身）。
 */
export function extractMarkdownEnvelope(rawContent: string): MarkdownEnvelope {
  const { bom, frontmatter, markdownBody } = parseMarkdownWithFrontmatter(rawContent)
  const eol = detectDominantEol(markdownBody || rawContent)
  const hadTrailingNewline = rawContent.endsWith('\n') || rawContent.endsWith('\r')
  return {
    bom,
    frontmatter,
    body: markdownBody,
    eol,
    hadTrailingNewline
  }
}

/**
 * 把一段文本转换为指定 EOL（用于内核新导出块的换行归一）。
 * 先归一到裸 LF 再展开，保证幂等。
 */
export function convertEol(text: string, eol: MarkdownEol): string {
  if (!text) return text
  const lf = text.replace(/\r\n?/g, '\n')
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf
}

/**
 * 用组装后的正文重新拼上信封：恢复 BOM、frontmatter 与文件尾换行。
 * 注意：本函数不转换正文内部换行符——透传字节与 gap 本就携带原文 EOL，
 * 内核新导出的块由 fidelityEngine 在拼装前用 convertEol 归一。
 */
export function joinMarkdownEnvelope(
  envelope: Pick<MarkdownEnvelope, 'bom' | 'frontmatter' | 'eol' | 'hadTrailingNewline'>,
  assembledBody: string
): string {
  let result = envelope.bom
  if (envelope.frontmatter !== null) {
    result += envelope.frontmatter
    if (
      assembledBody.length > 0 &&
      !envelope.frontmatter.endsWith('\n') &&
      !envelope.frontmatter.endsWith('\r')
    ) {
      result += envelope.eol
    }
  }
  result += assembledBody
  if (
    envelope.hadTrailingNewline &&
    assembledBody.length > 0 &&
    !result.endsWith('\n') &&
    !result.endsWith('\r')
  ) {
    result += envelope.eol
  }
  return result
}
