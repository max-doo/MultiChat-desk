// Gemini Canvas 抓取包的本地落盘与 Markdown 组装。
// 输入是主进程 CDP 原样带回的 reportHtml + figures；本模块负责：
// 1) 正文 HTML → Markdown（含表格、引用脚注、插图占位符回填）；
// 2) 插图 HTML 中的 data: Base64 图片解码落盘为 assets/<文档名>/ 资产；
// 3) 插图自身存为 .html 资产，Markdown 以 Obsidian 嵌入双链 ![[...]] 引用，
//    不做百分号编码（双链目标支持原始 Unicode 路径）。

import TurndownService from 'turndown'
import type {
  GeminiCanvasExtractedData,
  GeminiCanvasFigureFrame,
  GeminiCanvasSourceItem
} from '../../../shared/types/geminiCanvas'

export interface CanvasImageSaveResult {
  success: boolean
  data?: { relativePath: string }
  error?: string
}

export interface CanvasAssetIO {
  saveImage: (payload: { dataUrl: string; fileName?: string }) => Promise<CanvasImageSaveResult>
  writeTextFile: (relativePath: string, content: string) => Promise<{ success: boolean; error?: string }>
}

interface ParsedDataImage {
  mime: string
  base64: string
  ext: string
}

interface PreparedFigure {
  title: string
  caption: string
  /** Base64 已替换为相对资产文件名后的 HTML */
  html: string
  /** 按出现顺序需要落盘的图片（写盘时再加序号） */
  images: Array<{ base64: string; ext: string; mime: string; placeholder: string }>
}

interface SavedFigureAsset {
  title: string
  caption: string
  htmlFileName: string
  imageFileNames: string[]
  htmlWriteFailed: boolean
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/x-icon': '.ico'
}

function parseDataImageUrl(src: string): ParsedDataImage | null {
  const match = src.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/)
  if (!match) return null
  const mime = match[1].toLowerCase()
  return { mime, base64: match[2], ext: MIME_TO_EXT[mime] || '.png' }
}

function sanitizeFilePart(name: string): string {
  const stripped = [...name.replace(/[<>:"/\\|?*]/g, '')].filter((ch) => ch.charCodeAt(0) > 31).join('')
  return stripped.replace(/\s+/g, ' ').trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Obsidian 嵌入双链目标：原样 Unicode 路径，不百分号编码。
 * 双链内部不允许出现 ]] 与 |（别名分隔符），与 sanitizeFilePart 的剔除集已覆盖。
 */
function wikiEmbed(path: string): string {
  return `![[${path}]]`
}

/**
 * 标准 Markdown 图片链接目标：仅转义会破坏语法/解析的字符
 * （空白、括号、#、%、尖括号），CJK 与其余字符保持可读原文。
 */
function markdownLinkPath(path: string): string {
  return path
    .replace(/%/g, '%25')
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/#/g, '%23')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
}

/** data: URL 声明的 MIME 可能与真实字节不符（实测 png 壳 jpeg 芯），用魔数纠偏 */
function sniffImageExt(base64: string, fallbackExt: string): { ext: string; mime: string } {
  try {
    const head = atob(base64.slice(0, 24))
    const bytes = [...head].map((ch) => ch.charCodeAt(0))
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { ext: '.jpg', mime: 'image/jpeg' }
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { ext: '.png', mime: 'image/png' }
    if (bytes[0] === 0x47 && bytes[1] === 0x49) return { ext: '.gif', mime: 'image/gif' }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return { ext: '.webp', mime: 'image/webp' }
  } catch {
    // 解码失败沿用声明类型
  }
  return { ext: fallbackExt, mime: '' }
}

/** 同一画布内按 base64 去重：重复引用不重复写文件。 */
function prepareFigure(frame: GeminiCanvasFigureFrame): PreparedFigure {
  const parser = new DOMParser()
  const doc = parser.parseFromString(frame.html, 'text/html')
  const images: PreparedFigure['images'] = []
  const byBase64 = new Map<string, number>()

  doc.querySelectorAll('img[src^="data:image/"]').forEach((img) => {
    const src = img.getAttribute('src') || ''
    const parsed = parseDataImageUrl(src)
    if (!parsed) return
    let index = byBase64.get(parsed.base64)
    if (index === undefined) {
      index = images.length
      byBase64.set(parsed.base64, index)
      images.push({ ...parsed, placeholder: `__MC_IMG_${index}__` })
    }
    img.setAttribute('src', images[index].placeholder)
  })

  const title =
    doc.querySelector('.viz-title')?.textContent?.trim() ||
    doc.querySelector('h1')?.textContent?.trim() ||
    doc.querySelector('h3')?.textContent?.trim() ||
    frame.title ||
    '插图'
  const caption = doc.querySelector('.caption')?.textContent?.replace(/\s+/g, ' ').trim() || ''

  const doctype = '<!DOCTYPE html>\n'
  return { title, caption, html: doctype + doc.documentElement.outerHTML, images }
}

async function uniqueAssetNames(
  existing: Set<string>,
  base: string,
  ext: string
): Promise<string> {
  let fileName = `${base}${ext}`
  let counter = 2
  while (existing.has(fileName)) {
    fileName = `${base}-${counter}${ext}`
    counter += 1
  }
  existing.add(fileName)
  return fileName
}

/**
 * 把一组插图帧落盘为 assets 资产。
 * 图片先写（saveImage 自带重名避让），随后用实际文件名回写 HTML 占位符，最后写 .html。
 * 返回顺序与 figures 输入顺序一致；写 HTML 失败时仍保留已落盘图片并在 markdown 中降级。
 *
 * ioAssetsPrefix 是工作区根相对路径（含文档所在目录），供 writeTextFile 落盘用；
 * 与 markdown 中引用的相对路径解耦，由 assemble 侧自行拼接。
 */
export async function materializeCanvasFigures(
  figures: GeminiCanvasFigureFrame[],
  ioAssetsPrefix: string,
  io: CanvasAssetIO
): Promise<SavedFigureAsset[]> {
  const reservedHtmlNames = new Set<string>()
  const results: SavedFigureAsset[] = []

  for (let index = 0; index < figures.length; index++) {
    const prepared = prepareFigure(figures[index])
    const imageFileNames: string[] = []
    let html = prepared.html
    let htmlWriteFailed = false

    for (let imageIndex = 0; imageIndex < prepared.images.length; imageIndex++) {
      const image = prepared.images[imageIndex]
      const sniffed = sniffImageExt(image.base64, image.ext)
      const mime = sniffed.mime || image.mime
      const fileName = `figure-${index + 1}-image-${imageIndex + 1}${sniffed.ext}`
      const saved = await io.saveImage({
        dataUrl: `data:${mime};base64,${image.base64}`,
        fileName
      })
      if (saved.success && saved.data?.relativePath) {
        const savedName = saved.data.relativePath.split('/').pop() || fileName
        imageFileNames.push(savedName)
        html = html.split(image.placeholder).join(savedName)
      } else {
        html = html.split(image.placeholder).join('')
      }
    }

    const htmlBase = sanitizeFilePart(`figure-${index + 1}-${prepared.title}`.slice(0, 60)) || `figure-${index + 1}`
    const htmlFileName = await uniqueAssetNames(reservedHtmlNames, htmlBase, '.html')
    const htmlPath = ioAssetsPrefix ? `${ioAssetsPrefix}/${htmlFileName}` : htmlFileName
    const writeResult = await io.writeTextFile(htmlPath, html)
    if (!writeResult.success) htmlWriteFailed = true

    results.push({
      title: prepared.title,
      caption: prepared.caption,
      htmlFileName: htmlWriteFailed ? '' : htmlFileName,
      imageFileNames,
      htmlWriteFailed
    })
  }

  return results
}

function renumberCitations(markdown: string): { markdown: string; ordered: number[] } {
  const renumber = new Map<number, number>()
  const next = markdown.replace(/\[\^(\d+)\]/g, (_match, raw) => {
    const original = Number(raw)
    if (!renumber.has(original)) renumber.set(original, renumber.size + 1)
    return `[^${renumber.get(original)}]`
  })
  return { markdown: next, ordered: [...renumber.entries()].sort((a, b) => a[1] - b[1]).map(([original]) => original) }
}

function buildReferencesBlock(orderedOriginalIndexes: number[], sources: GeminiCanvasSourceItem[]): string {
  if (!orderedOriginalIndexes.length) return ''
  const lines = orderedOriginalIndexes.map((original, idx) => {
    const source = sources[original - 1]
    if (!source?.href) return `[^${idx + 1}]: 来源缺失`
    const label = source.title || source.domain || source.href
    return `[^${idx + 1}]: [${label}](${source.href})`
  })
  return ['## 参考来源', '', ...lines].join('\n')
}

interface FigureLinkPrefixes {
  /** Obsidian 嵌入双链目标：工作区根相对路径（Obsidian 语义） */
  wikiPrefix: string
  /** 标准 Markdown 图片路径：文档相对路径 */
  docPrefix: string
}

function figureMarkdownBlock(asset: SavedFigureAsset, prefixes: FigureLinkPrefixes): string {
  const lines: string[] = [`### 插图：${asset.title}`, '']
  if (asset.caption) {
    lines.push(asset.caption, '')
  }
  if (!asset.htmlWriteFailed && asset.htmlFileName) {
    const path = prefixes.wikiPrefix ? `${prefixes.wikiPrefix}/${asset.htmlFileName}` : asset.htmlFileName
    lines.push(wikiEmbed(path))
  } else if (asset.imageFileNames.length > 0) {
    const first = asset.imageFileNames[0]
    const path = prefixes.docPrefix ? `${prefixes.docPrefix}/${first}` : first
    lines.push(`![${asset.title}](${markdownLinkPath(path)})`)
  }
  return lines.join('\n')
}

export interface CanvasMarkdownAssembly {
  markdown: string
  stats: {
    figures: number
    figuresRecovered: number
    tables: number
    citations: number
    bytes: number
  }
}

/**
 * 把 CDP 抓取包 + 已落盘资产组装成最终 Markdown。
 * 依赖前置：reportHtml 内的 @@MCFIGn@@/@@MCTABLEn@@/@@MCCITEn@@ 占位符均在主框架脚本中生成。
 * wikiPrefix 供 Obsidian 嵌入双链（工作区根相对）；docPrefix 供标准 Markdown 图片（文档相对）。
 */
export function assembleCanvasMarkdown(
  extracted: GeminiCanvasExtractedData,
  figureAssets: SavedFigureAsset[],
  linkPrefixes: FigureLinkPrefixes
): CanvasMarkdownAssembly {
  const parser = new DOMParser()
  const doc = parser.parseFromString(extracted.reportHtml, 'text/html')

  const tableMarkdownByToken = new Map<string, string>()
  doc.querySelectorAll('[data-mc-table-md]').forEach((el) => {
    const token = (el.textContent || '').trim()
    let md = ''
    try {
      md = decodeURIComponent(el.getAttribute('data-mc-table-md') || '')
    } catch {
      md = el.getAttribute('data-mc-table-md') || ''
    }
    if (token && md) tableMarkdownByToken.set(token, md)
  })

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**'
  })

  // 直接喂 HTML 字符串：Turndown 内置解析器独立成树，避免宿主 DOMParser
  // 实现差异（linkedom/原生）影响 Markdown 输出。
  let markdown = turndown.turndown(extracted.reportHtml)

  for (const [token, tableMd] of tableMarkdownByToken) {
    markdown = markdown.split(token).join(`\n\n${tableMd}\n\n`)
  }

  markdown = markdown.replace(/@@MCCITE(\d+)@@/g, '[^$1]')

  let figuresRecovered = 0
  for (let index = 0; index < figureAssets.length; index++) {
    const asset = figureAssets[index]
    const block = figureMarkdownBlock(asset, linkPrefixes)
    const token = `@@MCFIG${index + 1}@@`
    if (markdown.includes(token)) figuresRecovered += 1
    markdown = markdown.split(token).join(`\n\n${block}\n\n`)
  }
  markdown = markdown.replace(/@@MCFIG\d+@@/g, '')

  markdown = markdown
    .split('\n')
    .filter((line) => !/^\s*(了解详情|预览|在新窗口中打开)\s*$/.test(line))
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]*\[\^(\d+)\][ \t]*/g, (_full, n, offset: number, str: string) => {
      const prev = str[offset - 1] || ''
      const lead = prev && /[A-Za-z0-9]/.test(prev) ? ' ' : ''
      return `${lead}[^${n}]`
    })
    .trim()

  const { markdown: renumbered, ordered } = renumberCitations(markdown)
  const references = buildReferencesBlock(ordered, extracted.sources)
  const finalMarkdown = references ? `${renumbered}\n\n${references}\n` : `${renumbered}\n`

  return {
    markdown: finalMarkdown,
    stats: {
      figures: extracted.figures.length,
      figuresRecovered,
      tables: extracted.tableCount,
      citations: ordered.length,
      bytes: new TextEncoder().encode(finalMarkdown).length
    }
  }
}

/** 单元测试/验收探针用：暴露表单元数据归一化（避免外部依赖内部正则细节）。 */
export const __canvasArtifactInternals = {
  parseDataImageUrl,
  sanitizeFilePart,
  escapeRegExp,
  markdownLinkPath,
  wikiEmbed,
  sniffImageExt
}
