/**
 * PDF 文本读取内核（browser-use 专用）。
 *
 * Chromium 的 PDF 由 PDFium 绘制在插件/OOPIF 中，页面 DOM 只有查看器外壳，
 * DOM 序列化拿不到正文。这里从同一个 Session 取 PDF 字节（共享 Cookie/缓存），
 * 用项目已有的 pdfjs-dist 在内存中抽文本；不落盘、不执行 PDF 脚本、不加载远程资源。
 *
 * 设计约束：
 * - 字节与文本缓存由 BrowserUseService 持有，本模块保持无状态；
 * - 解析前复制字节，避免 pdfjs 把缓存 ArrayBuffer transfer 掉；
 * - 页范围读取默认有字符上限，长文档由 Agent 分多次读取。
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Session } from 'electron'

export const PDF_MAX_BYTES = 40 * 1024 * 1024
export const PDF_FETCH_TIMEOUT_MS = 30_000
export const PDF_DEFAULT_PAGE_SPAN = 3
export const PDF_DEFAULT_MAX_CHARS = 12_000
export const PDF_MAX_CHARS = 20_000
export const PDF_MAX_PAGES_PER_READ = 200

export interface PdfPageText {
  page: number
  text: string
  /** 单页超过 maxChars 被截断；下次应从同一页重读。 */
  truncated?: boolean
}

export interface PdfInspection {
  numPages: number
  title: string
  hasTextLayer: boolean
  sampleChars: number
}

export interface PdfReadPagesResult {
  numPages: number
  title: string
  requestedPages: number[]
  pages: PdfPageText[]
  chars: number
  truncated: boolean
  nextPage: number | null
  outlineAvailable: boolean
}

export interface PdfOutlineEntry {
  title: string
  page: number | null
  level: number
}

export interface PdfOutlineResult {
  numPages: number
  title: string
  outline: PdfOutlineEntry[]
  outlineAvailable: boolean
}

export interface FetchedPdf {
  bytes: Uint8Array
  finalUrl: string
  contentType: string
}

export class PdfNotPdfError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfNotPdfError'
  }
}

interface PdfJsTextItem {
  str?: string
  hasEOL?: boolean
}

interface PdfJsPage {
  getTextContent(): Promise<{ items: PdfJsTextItem[] }>
}

interface PdfJsOutlineNode {
  title?: string
  dest?: unknown
  items?: PdfJsOutlineNode[]
}

interface PdfJsDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfJsPage>
  getMetadata(): Promise<{ info?: Record<string, unknown> }>
  getOutline(): Promise<PdfJsOutlineNode[] | null>
  getDestination(name: string): Promise<unknown>
  getPageIndex(ref: unknown): Promise<number>
  destroy(): Promise<void>
}

interface PdfJsModule {
  getDocument(options: Record<string, unknown>): { promise: Promise<PdfJsDocument> }
}

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>
const requireFromHere = createRequire(
  typeof __filename === 'string' ? __filename : join(process.cwd(), 'package.json')
)

let pdfJsPromise: Promise<PdfJsModule> | null = null

function pdfJsRoot(): string {
  try {
    return dirname(requireFromHere.resolve('pdfjs-dist/package.json'))
  } catch {
    return ''
  }
}

/** pdfjs 的 Node factory 要求目录参数以正斜杠结尾（Windows 反斜杠会被判非法）。 */
function pdfjsAssetDir(name: string): string | undefined {
  const root = pdfJsRoot()
  if (!root) return undefined
  return join(root, name).replace(/\\/g, '/') + '/'
}

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = importEsm<PdfJsModule>('pdfjs-dist/legacy/build/pdf.mjs')
  }
  try {
    return await pdfJsPromise
  } catch (error) {
    pdfJsPromise = null
    throw error
  }
}

async function loadPdfDocument(bytes: Uint8Array): Promise<PdfJsDocument> {
  const pdfjs = await loadPdfJs()
  const cMapUrl = pdfjsAssetDir('cmaps')
  const standardFontDataUrl = pdfjsAssetDir('standard_fonts')
  const task = pdfjs.getDocument({
    // pdfjs 会把 data 转移给 worker / fake worker；每次传入副本，保留缓存原字节。
    data: bytes.slice(),
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
    ...(standardFontDataUrl ? { standardFontDataUrl } : {})
  })
  return task.promise
}

function looksLikePdf(bytes: Uint8Array): boolean {
  const signature = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-
  const limit = Math.min(bytes.length - signature.length, 1024)
  for (let start = 0; start <= limit; start++) {
    let hit = true
    for (let i = 0; i < signature.length; i++) {
      if (bytes[start + i] !== signature[i]) {
        hit = false
        break
      }
    }
    if (hit) return true
  }
  return false
}

/** 从 Chromium PDF Viewer 的 chrome-extension://...?file=... 地址还原真实 PDF URL。 */
export function extractPdfUrlFromViewer(rawUrl: string): string | null {
  if (!rawUrl || !rawUrl.startsWith('chrome-extension://')) return null
  try {
    const parsed = new URL(rawUrl)
    const file = parsed.searchParams.get('file')
    return file && /^https?:\/\//i.test(file) ? file : null
  } catch {
    return null
  }
}

/** URL 形态的弱判定：命中后仍要用 %PDF- 魔数确认，避免把普通 HTML 误判为 PDF。 */
export function isLikelyPdfUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const path = parsed.pathname.toLowerCase()
    if (path.endsWith('.pdf')) return true
    if (/\/pdf(\/|$)/.test(path)) return true
    const format = (parsed.searchParams.get('format') ?? '').toLowerCase()
    const download = (parsed.searchParams.get('download') ?? '').toLowerCase()
    return format === 'pdf' || download === 'pdf'
  } catch {
    return false
  }
}

/** 用同一 Session 取 PDF 字节：Cookie、缓存、同源 Referer 都由 Chromium 网络栈处理。 */
export async function fetchPdfBytes(session: Session, url: string, referer?: string): Promise<FetchedPdf> {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('PDF URL 必须是 http/https')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PDF_FETCH_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      Accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.8'
    }
    if (referer && /^https?:\/\//i.test(referer)) headers.Referer = referer
    try {
      const userAgent = session.getUserAgent()
      if (userAgent) headers['User-Agent'] = userAgent
    } catch {
      /* session 已销毁竞态 */
    }
    const response = await session.fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      credentials: 'include',
      signal: controller.signal
    })
    if (!response.ok) {
      throw new Error(`PDF 下载失败：HTTP ${response.status} ${response.statusText}`.trim())
    }
    const contentType = response.headers.get('content-type') ?? ''
    const length = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(length) && length > PDF_MAX_BYTES) {
      throw new Error(`PDF 过大（${Math.round(length / 1024 / 1024)} MB，上限 40 MB）`)
    }
    const buffer = await response.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    if (bytes.byteLength > PDF_MAX_BYTES) {
      throw new Error('PDF 过大（超过 40 MB 上限）')
    }
    if (!looksLikePdf(bytes)) {
      throw new PdfNotPdfError(
        `响应不是 PDF（Content-Type: ${contentType || '未知'}）。` +
          '可能是登录页、错误页，或该链接需要交互才能得到文件。'
      )
    }
    return { bytes, finalUrl: response.url || url, contentType }
  } catch (error) {
    if (error instanceof PdfNotPdfError) throw error
    if (controller.signal.aborted) throw new Error('PDF 下载超时（30 秒）')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function cleanPdfText(text: string): string {
  const noControls = Array.from(text)
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code === 9 || code === 10 || code === 13 || code >= 32
    })
    .join('')
  return noControls
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

async function pageText(pdf: PdfJsDocument, pageNumber: number): Promise<string> {
  const page = await pdf.getPage(pageNumber)
  const content = await page.getTextContent()
  let out = ''
  for (const item of content.items) {
    if (typeof item.str !== 'string') continue
    out += item.str
    if (item.hasEOL) out += '\n'
  }
  return cleanPdfText(out)
}

async function readTitle(pdf: PdfJsDocument): Promise<string> {
  try {
    const metadata = await pdf.getMetadata()
    const title = metadata.info?.Title
    return typeof title === 'string' ? title.trim().slice(0, 300) : ''
  } catch {
    return ''
  }
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const pdf = await loadPdfDocument(bytes)
  try {
    const numPages = pdf.numPages
    const title = await readTitle(pdf)
    let sampleChars = 0
    const samplePages = Math.min(numPages, 3)
    for (let page = 1; page <= samplePages; page++) {
      sampleChars += (await pageText(pdf, page)).length
    }
    return { numPages, title, hasTextLayer: sampleChars > 0, sampleChars }
  } finally {
    await pdf.destroy().catch(() => undefined)
  }
}

function parsePageRange(spec: string | undefined, numPages: number): number[] | null {
  const normalized = (spec ?? '').trim()
  if (!normalized) {
    return Array.from({ length: Math.min(numPages, PDF_DEFAULT_PAGE_SPAN) }, (_, i) => i + 1)
  }
  const selected = new Set<number>()
  for (const rawPart of normalized.split(',')) {
    const part = rawPart.trim()
    if (!part) continue
    const range = /^(\d+)?\s*-\s*(\d+)?$/.exec(part)
    if (range) {
      const start = range[1] ? Number(range[1]) : 1
      const end = range[2] ? Number(range[2]) : numPages
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < 1) return null
      const from = Math.min(start, end)
      const to = Math.max(start, end)
      for (let page = from; page <= Math.min(to, numPages); page++) {
        selected.add(page)
        if (selected.size >= PDF_MAX_PAGES_PER_READ) break
      }
      continue
    }
    if (/^\d+$/.test(part)) {
      const page = Number(part)
      if (page >= 1 && page <= numPages) selected.add(page)
      continue
    }
    return null
  }
  return [...selected].sort((a, b) => a - b).slice(0, PDF_MAX_PAGES_PER_READ)
}

export async function readPdfPages(
  bytes: Uint8Array,
  options: { pages?: string; maxChars?: number; cachedPages?: Map<number, string> } = {}
): Promise<PdfReadPagesResult> {
  const pdf = await loadPdfDocument(bytes)
  try {
    const numPages = pdf.numPages
    const title = await readTitle(pdf)
    const requestedPages = parsePageRange(options.pages, numPages)
    if (!requestedPages || requestedPages.length === 0) {
      throw new Error(`页码范围无效：${options.pages ?? '(空)'}`)
    }
    const maxChars = Math.max(1000, Math.min(options.maxChars ?? PDF_DEFAULT_MAX_CHARS, PDF_MAX_CHARS))
    const resultPages: PdfPageText[] = []
    let chars = 0
    let truncated = false
    let nextPage: number | null = null
    let outlineAvailable = false
    try {
      outlineAvailable = ((await pdf.getOutline()) ?? []).length > 0
    } catch {
      outlineAvailable = false
    }

    for (const pageNumber of requestedPages) {
      let text = options.cachedPages?.get(pageNumber)
      if (text === undefined) {
        text = await pageText(pdf, pageNumber)
      }
      if (resultPages.length > 0 && chars + text.length > maxChars) {
        truncated = true
        nextPage = pageNumber
        break
      }
      if (resultPages.length === 0 && text.length > maxChars) {
        resultPages.push({ page: pageNumber, text: text.slice(0, maxChars), truncated: true })
        chars = maxChars
        truncated = true
        nextPage = pageNumber
        break
      }
      resultPages.push({ page: pageNumber, text })
      chars += text.length
    }

    if (!truncated) {
      const last = requestedPages[requestedPages.length - 1]
      nextPage = last < numPages ? last + 1 : null
    }

    return { numPages, title, requestedPages, pages: resultPages, chars, truncated, nextPage, outlineAvailable }
  } finally {
    await pdf.destroy().catch(() => undefined)
  }
}

async function pageOfDestination(pdf: PdfJsDocument, dest: unknown): Promise<number | null> {
  try {
    const resolved = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
    if (!Array.isArray(resolved) || resolved.length === 0) return null
    const first = resolved[0]
    if (typeof first === 'number') {
      return Math.min(pdf.numPages, Math.max(1, first + 1))
    }
    if (first && typeof first === 'object') {
      const index = await pdf.getPageIndex(first)
      return Math.min(pdf.numPages, Math.max(1, index + 1))
    }
    return null
  } catch {
    return null
  }
}

export async function readPdfOutline(bytes: Uint8Array): Promise<PdfOutlineResult> {
  const pdf = await loadPdfDocument(bytes)
  try {
    const numPages = pdf.numPages
    const title = await readTitle(pdf)
    const outline: PdfOutlineEntry[] = []
    const walk = async (nodes: PdfJsOutlineNode[], level: number): Promise<void> => {
      for (const node of nodes) {
        if (outline.length >= 200) return
        const label = (node.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
        const page = await pageOfDestination(pdf, node.dest)
        outline.push({ title: label || '(未命名章节)', page, level })
        if (node.items && node.items.length > 0) {
          await walk(node.items, Math.min(level + 1, 6))
        }
      }
    }
    let nodes: PdfJsOutlineNode[] | null = null
    try {
      nodes = await pdf.getOutline()
    } catch {
      nodes = null
    }
    if (nodes && nodes.length > 0) await walk(nodes, 1)
    return { numPages, title, outline, outlineAvailable: outline.length > 0 }
  } finally {
    await pdf.destroy().catch(() => undefined)
  }
}

/**
 * 顶层页面探测：能识别 Chromium PDF Viewer 的 ?file= 参数、顶层 embed，
 * 以及 HTML 页面里内嵌的 PDF iframe/object（后者仅供显式 read_pdf 使用）。
 */
export const PDF_PAGE_PROBE_SCRIPT = String.raw`
(function(){
  var out = { contentType: '', href: '', topPdfUrl: '', embeddedPdfUrl: '', title: '' };
  try { out.contentType = document.contentType || '' } catch (e) {}
  try { out.href = location.href || '' } catch (e) {}
  try { out.title = document.title || '' } catch (e) {}
  var viewerFile = '';
  try { viewerFile = new URL(out.href).searchParams.get('file') || '' } catch (e) {}
  var topEmbed = null;
  try { topEmbed = document.querySelector('embed[type="application/pdf"], object[type="application/pdf"]') } catch (e) {}
  if (viewerFile && /^https?:/i.test(viewerFile)) {
    out.topPdfUrl = viewerFile;
  } else if (out.href.indexOf('chrome-extension:') !== 0) {
    if (topEmbed) out.topPdfUrl = out.href;
    else if ((out.contentType || '').toLowerCase().indexOf('application/pdf') >= 0) out.topPdfUrl = out.href;
  }
  try {
    var nodes = Array.prototype.slice.call(document.querySelectorAll('iframe, embed, object'));
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el === topEmbed) continue;
      var src = el.getAttribute('src') || el.getAttribute('data') || '';
      var type = (el.getAttribute('type') || '').toLowerCase();
      if (!src) continue;
      if (type === 'application/pdf' || /\.pdf(?:$|[?#])/i.test(src)) {
        try { out.embeddedPdfUrl = new URL(src, out.href).href } catch (e) { out.embeddedPdfUrl = src }
        break;
      }
    }
  } catch (e) {}
  return out;
})()
`
