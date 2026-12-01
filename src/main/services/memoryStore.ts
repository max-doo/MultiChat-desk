/**
 * memoryStore.ts — Agent 记忆系统的文件存储与编排层。
 *
 * 设计依据 docs/agent/agent-memory-design.md：
 * - 全局记忆 <agentDir>/MEMORY.md（上限 100 行，全文注入隐藏消息）
 * - 全局规则 <agentDir>/AGENTS.md（用户主权，write_memory 仅能 upsert/remove ## 小节）
 * - 项目记忆 <cwd>/.multideck/memory/<slug>.md（详情页，frontmatter summary 是事实源）
 * - 项目索引 <cwd>/AGENTS.md 的 multideck:memory-index 标记区（可重建派生缓存）
 *
 * 全部写入：进程内按路径互斥锁 + 临时文件 rename 原子落盘。
 * 容量校验在写入前完成，超限拒绝并返回行数统计（不做半写状态）。
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'

export const MEMORY_LINE_CAP = 100
export const MEMORY_INDEX_START = '<!-- multideck:memory-index:start -->'
export const MEMORY_INDEX_END = '<!-- multideck:memory-index:end -->'
export const MEMORY_DIR_RELATIVE = join('.multideck', 'memory')

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
// 条目标题必须带日期戳——正文里不带日期的 markdown 二级标题永远算作条目内容，
// 这是正文组织长文与条目定界共存的关键契约（幽灵小节防线）。
const MEMORY_HEADING_PATTERN = /^## ([^\s·]+) · (\d{4}-\d{2}-\d{2})\s*$/
const FRONTMATTER_SUMMARY_PATTERN = /^summary:\s*(.+?)\s*$/

export class MemoryError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'invalid-args'
      | 'capacity'
      | 'secret'
      | 'no-workspace'
      | 'not-found'
      | 'io' = 'invalid-args',
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'MemoryError'
  }
}

export interface ProjectIndexEntry {
  slug: string
  summary: string
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

/** 行数统计：空串 0 行；其余按换行符计数（结尾换行不产生额外空行）。 */
export function countLines(text: string): number {
  if (text.length === 0) return 0
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return text.endsWith('\n') ? count : count + 1
}

function todayStamp(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/** 进程内按文件路径的互斥锁：同路径写操作串行化，不同路径并行。 */
const fileChains = new Map<string, Promise<void>>()

async function withFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(path).toLowerCase()
  const previous = fileChains.get(key) ?? Promise.resolve()
  let release: () => void = () => undefined
  const current = new Promise<void>((res) => {
    release = res
  })
  const tail = previous.then(() => current)
  fileChains.set(key, tail)
  await previous
  try {
    return await fn()
  } finally {
    release()
    // 无后继排队时清理，防 Map 随文件数量无限增长。
    if (fileChains.get(key) === tail) fileChains.delete(key)
  }
}

/** 原子写：先写同目录临时文件再 rename 覆盖（同卷替换语义）。 */
async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await writeFile(tmp, content, 'utf-8')
  try {
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return normalizeNewlines(await readFile(path, 'utf-8'))
  } catch {
    return null
  }
}

/** 读取原始字节文本（不做换行归一化）——外科手术式编辑的专用读取通道。 */
async function readRawTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8')
  } catch {
    return null
  }
}

export function isValidSlug(key: string): boolean {
  return SLUG_PATTERN.test(key)
}

export function requireSlug(key: string | undefined, label: string): string {
  if (!key || !isValidSlug(key)) {
    throw new MemoryError(
      `${label} 必须是 1-64 位小写字母/数字/连字符（slug 格式），收到: ${JSON.stringify(key)}`,
      'invalid-args'
    )
  }
  return key
}

/** 秘密形状扫描：命中常见密钥格式即拒绝写入（仅限高置信形状，避免误伤普通文本）。 */
const SECRET_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/, label: 'OpenAI 风格 API key (sk-…)' },
  { pattern: /\bghp_[A-Za-z0-9]{20,}\b/, label: 'GitHub personal access token' },
  { pattern: /\bgho_[A-Za-z0-9]{20,}\b/, label: 'GitHub OAuth token' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, label: 'GitHub fine-grained token' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, label: 'Slack token' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key id' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, label: 'JWT' },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: '私钥块' },
  {
    pattern: /\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*["']?[A-Za-z0-9_+./=-]{16,}["']?/i,
    label: '疑似密钥赋值 (key/token/secret/password=…)'
  }
]

export function scanSecrets(text: string): string | null {
  for (const { pattern, label } of SECRET_PATTERNS) {
    if (pattern.test(text)) return label
  }
  return null
}

export function rejectIfSecret(text: string, where: string): void {
  const hit = scanSecrets(text)
  if (hit) {
    throw new MemoryError(
      `写入被拒绝：${where} 命中疑似密钥格式（${hit}）。记忆文件属于长期纯文本资产，禁止存放凭据。`,
      'secret'
    )
  }
}

// ---------------------------------------------------------------------------
// AGENTS.md 记忆索引区：提取 / 剥离 / 重建
// ---------------------------------------------------------------------------

interface IndexRegionSlice {
  start: number
  end: number
  inner: string
}

/**
 * 在原始字节（不归一化）上定位索引区：标记必须是整行内容（允许行内横向空白）。
 *
 * 不用正则 \\s 匹配——\\s 含 \r\n 会跨行吞掉标记前后的空行与换行符
 * （运行时验收实证：CRLF 文件经一次 splice 后标记行与正文粘连、文件出现混合换行）。
 * 改为字面定位 + 行边界手工展开，字节语义完全显式：
 * - region.start = start 标记行的行首
 * - region.end = end 标记行内容末尾（**不含**该行的换行符——行尾换行属外部内容，
 *   保证拼接后原行尾字节（\n 或 \r\n 或 EOF 无换行）原样保留）
 */
function findMarkerLineRaw(content: string, marker: string, fromIndex: number): { lineStart: number; contentEnd: number; lineEnd: number } | null {
  let searchFrom = fromIndex
  for (;;) {
    const idx = content.indexOf(marker, searchFrom)
    if (idx < 0) return null
    const lineStart = content.lastIndexOf('\n', idx - 1) + 1
    // 标记前只允许横向空白
    if (!/^[ \t]*$/.test(content.slice(lineStart, idx))) {
      searchFrom = idx + marker.length
      continue
    }
    // 标记后只允许横向空白 + 可选 \r（行尾一部分）+ \n 或 EOF。
    // contentEnd 不含 \r——\r 与 \n 同属行尾字节，归外部内容保留。
    let cursor = idx + marker.length
    while (cursor < content.length && (content[cursor] === ' ' || content[cursor] === '\t')) cursor++
    const contentEnd = cursor
    if (cursor < content.length && content[cursor] === '\r') cursor++
    if (cursor >= content.length || content[cursor] === '\n') {
      return { lineStart, contentEnd, lineEnd: cursor < content.length ? cursor + 1 : cursor }
    }
    // 行内有其他内容——不是有效标记行，继续找
    searchFrom = idx + marker.length
  }
}

function findIndexRegionRaw(content: string): IndexRegionSlice | null {
  const start = findMarkerLineRaw(content, MEMORY_INDEX_START, 0)
  if (!start) return null
  const end = findMarkerLineRaw(content, MEMORY_INDEX_END, start.lineEnd)
  if (!end) return null
  return {
    start: start.lineStart,
    end: end.contentEnd,
    inner: content.slice(start.lineEnd, end.lineStart)
  }
}

/** 检测文件主导换行符（首个出现的换行为准），无换行时默认 LF。 */
function dominantEol(content: string): string {
  const idx = content.indexOf('\n')
  if (idx > 0 && content.charCodeAt(idx - 1) === 13) return '\r\n'
  return '\n'
}

function findIndexRegion(content: string): IndexRegionSlice | null {
  const startIdx = content.indexOf(MEMORY_INDEX_START)
  if (startIdx < 0) return null
  const endIdx = content.indexOf(MEMORY_INDEX_END, startIdx)
  if (endIdx < 0) return null
  const endAfter = endIdx + MEMORY_INDEX_END.length
  return { start: startIdx, end: endAfter, inner: content.slice(startIdx + MEMORY_INDEX_START.length, endIdx) }
}

/** 从 AGENTS.md 内容中剥离记忆索引区（含标记），供 pi 原生注入前调用。标记残缺时保守不剥。 */
export function stripMemoryIndexRegion(content: string): string {
  const normalized = normalizeNewlines(content)
  const region = findIndexRegion(normalized)
  if (!region) return content
  let before = normalized.slice(0, region.start)
  let after = normalized.slice(region.end)
  before = before.replace(/\n{2,}$/, '\n')
  after = after.replace(/^\n+/, '')
  const joined = before + (before.trim() && after.trim() && !before.endsWith('\n\n') ? '\n\n' : '') + after
  const collapsed = joined.replace(/\n{3,}/g, '\n\n').trimEnd()
  return collapsed ? collapsed + '\n' : ''
}

/** 提取索引区内容（不含标记行）。索引区不存在或为空时返回 null。 */
export function extractMemoryIndexRegion(content: string): string | null {
  const region = findIndexRegion(normalizeNewlines(content))
  if (!region) return null
  const inner = region.inner.trim()
  return inner.length > 0 ? inner : null
}

const INDEX_LINE_PATTERN =
  /^- \[([a-z0-9][a-z0-9-]{0,63})\]\((?:\.\/)?\.multideck\/memory\/[a-z0-9][a-z0-9-]{0,63}\.md\) — (.+)$/

export function parseIndexEntries(regionInner: string): ProjectIndexEntry[] {
  const entries: ProjectIndexEntry[] = []
  for (const line of normalizeNewlines(regionInner).split('\n')) {
    const match = line.trim().match(INDEX_LINE_PATTERN)
    if (match) {
      entries.push({ slug: match[1], summary: match[2].trim() })
    }
  }
  return entries
}

export function renderIndexRegion(entries: ProjectIndexEntry[]): string {
  const lines = entries.map((entry) => `- [${entry.slug}](.multideck/memory/${entry.slug}.md) — ${entry.summary}`)
  return ['## Memory Index', '', ...lines].join('\n')
}

/**
 * 在 AGENTS.md 全文中替换（或追加创建）索引区，返回新全文。
 * 字节保真是硬契约（验收标准）：标记区外内容——包括换行符风格、行尾空白、
 * 小节间空行——逐字节透传；只有索引区内部按文件主导换行符重写。
 */
export function spliceIndexRegion(content: string | null, regionInner: string): string {
  const raw = content ?? ''
  const eol = dominantEol(raw)
  const inner = regionInner.trimEnd().replace(/\r?\n/g, eol)
  const block = `${MEMORY_INDEX_START}${eol}${inner}${eol}${MEMORY_INDEX_END}`
  const region = findIndexRegionRaw(raw)
  if (region) {
    return raw.slice(0, region.start) + block + raw.slice(region.end)
  }
  if (!raw) return block + eol
  // 追加创建：保留原文结尾的每一个字节，仅补足与索引区之间的一个空行分隔。
  let trailingNl = 0
  for (let i = raw.length - 1; i >= 0 && raw.charCodeAt(i) === 10; i--) trailingNl++
  if (trailingNl === 0) return raw + eol + eol + block + eol
  if (trailingNl === 1) return raw + eol + block + eol
  return raw + block + eol
}

// ---------------------------------------------------------------------------
// 详情页 frontmatter
// ---------------------------------------------------------------------------

export function parseDetailSummary(content: string): string | null {
  const normalized = normalizeNewlines(content)
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---/)
  if (!fmMatch) return null
  for (const line of fmMatch[1].split('\n')) {
    const match = line.match(FRONTMATTER_SUMMARY_PATTERN)
    if (match) return match[1].replace(/\s+/g, ' ').trim()
  }
  return null
}

export function renderDetailPage(summary: string, body: string): string {
  const cleanBody = normalizeNewlines(body).replace(/^\n+/, '').replace(/\n+$/, '')
  return `---\nsummary: ${summary.replace(/\s+/g, ' ').trim()}\nupdated: ${todayStamp()}\n---\n\n${cleanBody}\n`
}

// ---------------------------------------------------------------------------
// 全局 MEMORY.md 条目编排（## key · 日期 小节，外科手术式替换保序保原文）
// ---------------------------------------------------------------------------

interface MemorySection {
  key: string
  lines: string[]
}

function splitMemorySections(content: string): { preamble: string[]; sections: MemorySection[] } {
  const lines = normalizeNewlines(content).split('\n')
  const preamble: string[] = []
  const sections: MemorySection[] = []
  let current: MemorySection | null = null
  for (const line of lines) {
    const match = line.match(MEMORY_HEADING_PATTERN)
    if (match && SLUG_PATTERN.test(match[1])) {
      if (current) sections.push(current)
      current = { key: match[1], lines: [line] }
    } else if (current) {
      current.lines.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (current) sections.push(current)
  return { preamble, sections }
}

function serializeMemory(preamble: string[], sections: MemorySection[]): string {
  const parts: string[] = []
  const head = preamble.join('\n').trimEnd()
  if (head.trim()) parts.push(head)
  for (const section of sections) {
    parts.push(section.lines.join('\n').trimEnd())
  }
  if (parts.length === 0) return ''
  return parts.join('\n\n') + '\n'
}

function renderGlobalEntry(key: string, body: string): string[] {
  const cleanBody = normalizeNewlines(body).replace(/^\n+/, '').replace(/\n+$/, '')
  return [`## ${key} · ${todayStamp()}`, ...cleanBody.split('\n')]
}

export interface GlobalMemoryOps {
  upsert(key: string, content: string): Promise<{ lines: number }>
  remove(key: string): Promise<{ lines: number; found: boolean }>
  rewrite(content: string): Promise<{ lines: number }>
  read(): Promise<string | null>
}

export function globalMemoryOps(memoryPath: string): GlobalMemoryOps {
  return {
    async read() {
      return readTextIfExists(memoryPath)
    },
    async upsert(key, content) {
      return withFileLock(memoryPath, async () => {
        const existing = (await readTextIfExists(memoryPath)) ?? ''
        const { preamble, sections } = splitMemorySections(existing)
        const index = sections.findIndex((section) => section.key === key)
        const rendered = renderGlobalEntry(key, content)
        if (index >= 0) {
          sections[index] = { key, lines: rendered }
        } else {
          sections.push({ key, lines: rendered })
        }
        const next = serializeMemory(preamble, sections)
        const lines = countLines(next)
        if (lines > MEMORY_LINE_CAP) {
          throw new MemoryError(
            `写入后 MEMORY.md 将达 ${lines} 行，超过 ${MEMORY_LINE_CAP} 行上限。请先合并精简，用 action:'rewrite' 一次性写回。`,
            'capacity',
            { lines, cap: MEMORY_LINE_CAP }
          )
        }
        await writeFileAtomic(memoryPath, next)
        return { lines }
      })
    },
    async remove(key) {
      return withFileLock(memoryPath, async () => {
        const existing = await readTextIfExists(memoryPath)
        if (existing === null) return { lines: 0, found: false }
        const { preamble, sections } = splitMemorySections(existing)
        const index = sections.findIndex((section) => section.key === key)
        if (index < 0) return { lines: countLines(existing), found: false }
        sections.splice(index, 1)
        const next = serializeMemory(preamble, sections)
        await writeFileAtomic(memoryPath, next)
        return { lines: countLines(next), found: true }
      })
    },
    async rewrite(content) {
      return withFileLock(memoryPath, async () => {
        const next = normalizeNewlines(content).trimEnd() + '\n'
        const lines = countLines(next)
        if (lines > MEMORY_LINE_CAP) {
          throw new MemoryError(`rewrite 内容为 ${lines} 行，超过 ${MEMORY_LINE_CAP} 行上限。`, 'capacity', {
            lines,
            cap: MEMORY_LINE_CAP
          })
        }
        await writeFileAtomic(memoryPath, next)
        return { lines }
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 项目记忆编排（详情页 + 索引区同步；先详情后索引，中断可 rebuild-index 自愈）
// ---------------------------------------------------------------------------

async function readIndexEntries(agentsPath: string): Promise<ProjectIndexEntry[]> {
  const content = await readTextIfExists(agentsPath)
  if (content === null) return []
  const inner = extractMemoryIndexRegion(content)
  if (!inner) return []
  return parseIndexEntries(inner)
}

function assertIndexCap(entries: ProjectIndexEntry[]): void {
  // 索引区行数 = 标题行 + 空行 + 条目数，与 renderIndexRegion 输出一致。
  const lines = entries.length + 2
  if (lines > MEMORY_LINE_CAP) {
    throw new MemoryError(
      `索引区将达 ${lines} 行，超过 ${MEMORY_LINE_CAP} 行上限。请精简后用 action:'rewrite' 重写索引。`,
      'capacity',
      { lines, cap: MEMORY_LINE_CAP }
    )
  }
}

async function writeIndexEntries(agentsPath: string, entries: ProjectIndexEntry[]): Promise<void> {
  assertIndexCap(entries)
  // 必须读原始字节：spliceIndexRegion 的字节保真契约（换行符/行尾空白透传）
  // 依赖未归一化的输入。
  const existing = await readRawTextIfExists(agentsPath)
  const next = spliceIndexRegion(existing, renderIndexRegion(entries))
  await writeFileAtomic(agentsPath, next)
}

export interface ProjectMemoryOps {
  upsert(slug: string, summary: string, body: string): Promise<{ lines: number; entries: number }>
  remove(slug: string): Promise<{ found: boolean; entries: number }>
  rewriteIndex(innerContent: string): Promise<{ lines: number; entries: number }>
  rebuildIndex(): Promise<{ entries: number; skipped: string[] }>
}

export function projectMemoryOps(cwd: string): ProjectMemoryOps {
  const agentsPath = join(cwd, 'AGENTS.md')
  const memoryDir = join(cwd, MEMORY_DIR_RELATIVE)

  return {
    async upsert(slug, summary, body) {
      const cleanSummary = summary.replace(/\s+/g, ' ').trim()
      if (!cleanSummary) {
        throw new MemoryError(`project upsert 必须提供非空 title（一行索引摘要，含触发词）。`, 'invalid-args')
      }
      const detailPath = join(memoryDir, `${slug}.md`)
      return withFileLock(agentsPath, async () => {
        // 容量预检在写入前完成：合并后的条目集一旦超限直接拒绝，
        // 详情页一字节不落盘——杜绝"写入成功但报错"的半写孤儿。
        const entries = await readIndexEntries(agentsPath)
        const index = entries.findIndex((entry) => entry.slug === slug)
        const merged = [...entries]
        if (index >= 0) merged[index] = { slug, summary: cleanSummary }
        else merged.push({ slug, summary: cleanSummary })
        assertIndexCap(merged)
        await mkdir(memoryDir, { recursive: true })
        await writeFileAtomic(detailPath, renderDetailPage(cleanSummary, body))
        await writeIndexEntries(agentsPath, merged)
        return { lines: merged.length + 2, entries: merged.length }
      })
    },
    async remove(slug) {
      return withFileLock(agentsPath, async () => {
        const entries = await readIndexEntries(agentsPath)
        const index = entries.findIndex((entry) => entry.slug === slug)
        if (index < 0) return { found: false, entries: entries.length }
        entries.splice(index, 1)
        await writeIndexEntries(agentsPath, entries)
        return { found: true, entries: entries.length }
      })
    },
    async rewriteIndex(innerContent) {
      return withFileLock(agentsPath, async () => {
        const entries = parseIndexEntries(innerContent)
        assertIndexCap(entries)
        const existing = await readRawTextIfExists(agentsPath)
        const next = spliceIndexRegion(existing, renderIndexRegion(entries))
        await writeFileAtomic(agentsPath, next)
        return { lines: entries.length + 2, entries: entries.length }
      })
    },
    async rebuildIndex() {
      return withFileLock(agentsPath, async () => {
        const entries: ProjectIndexEntry[] = []
        const skipped: string[] = []
        let files: string[] = []
        try {
          files = (await readdir(memoryDir)).filter((name) => name.endsWith('.md')).sort()
        } catch {
          files = []
        }
        for (const file of files) {
          const slug = file.replace(/\.md$/, '')
          if (!isValidSlug(slug)) {
            skipped.push(file)
            continue
          }
          const content = await readTextIfExists(join(memoryDir, file))
          const summary = content ? parseDetailSummary(content) : null
          if (!summary) {
            skipped.push(file)
            continue
          }
          // 手工编辑的详情页可绕过 upsert 时的秘密过滤——索引行会进 git/注入，
          // 重建时对摘要再做一次形状扫描，命中即跳过并报告。
          if (scanSecrets(summary)) {
            skipped.push(`${file} (摘要命中秘密格式)`)
            continue
          }
          entries.push({ slug, summary })
        }
        await writeIndexEntries(agentsPath, entries)
        return { entries: entries.length, skipped }
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 全局 AGENTS.md 规则小节（## key）编排：按行区间外科手术，其余字节原样透传
// ---------------------------------------------------------------------------

interface RawLine {
  start: number
  end: number // 含行尾换行符；最后一行无换行时为 content.length
  text: string // 不含换行符（保留 \r）
}

/** 按原始字节切分行（保留各行原始结尾），供行区间外科手术使用。 */
function splitRawLines(content: string): RawLine[] {
  const lines: RawLine[] = []
  let start = 0
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) {
      lines.push({ start, end: i + 1, text: content.slice(start, i) })
      start = i + 1
    }
  }
  if (start < content.length) {
    lines.push({ start, end: content.length, text: content.slice(start) })
  }
  return lines
}

/**
 * 在用户规则文件（markdown 自由格式）中定位 `## key` 小节的真实行区间。
 * 代码围栏（```/~~~）内的 `## ` 行是示例内容而非小节标题——用户在规则里贴
 * markdown 示例极为常见，不跳过围栏会把示例切成伪小节、腐蚀用户文件。
 */
function locateRuleSection(lines: RawLine[], key: string): { startLine: number; endLine: number } | null {
  let inFence = false
  let fenceMarker = ''
  let headingLine = -1
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].text.trimEnd()
    const fenceMatch = trimmed.match(/^(```+|~~~+)/)
    if (fenceMatch) {
      if (!inFence) {
        inFence = true
        fenceMarker = fenceMatch[1][0]
      } else if (trimmed.startsWith(fenceMarker) && fenceMatch[1].length >= 3) {
        inFence = false
        fenceMarker = ''
      }
      continue
    }
    if (inFence) continue
    const heading = trimmed.match(/^## (.+?)\s*$/)
    if (heading) {
      if (headingLine < 0) {
        if (heading[1] === key) headingLine = i
      } else {
        // 已找到目标小节，下一个任意二级标题即小节边界
        return { startLine: headingLine, endLine: i }
      }
      continue
    }
  }
  if (headingLine < 0) return null
  return { startLine: headingLine, endLine: lines.length }
}

function renderRuleSection(key: string, body: string, eol: string): string {
  const cleanBody = normalizeNewlines(body).replace(/^\n+/, '').replace(/\n+$/, '')
  return [`## ${key}`, ...cleanBody.split('\n')].join(eol)
}

/**
 * rules 正文护栏：裸 `## ` 行（代码围栏外）会被小节解析器当作新小节边界，
 * 导致后续 upsert/remove 残留孤儿内容。写入期拒绝并引导改用 `###`。
 */
export function rejectBareRuleHeadings(content: string): void {
  const lines = normalizeNewlines(content).split('\n')
  let inFence = false
  let fenceMarker = ''
  for (const line of lines) {
    const trimmed = line.trimEnd()
    const fenceMatch = trimmed.match(/^(```+|~~~+)/)
    if (fenceMatch) {
      if (!inFence) {
        inFence = true
        fenceMarker = fenceMatch[1][0]
      } else if (trimmed.startsWith(fenceMarker)) {
        inFence = false
        fenceMarker = ''
      }
      continue
    }
    if (inFence) continue
    if (/^##\s/.test(trimmed)) {
      throw new MemoryError(
        `规则正文包含裸二级标题行「${trimmed.slice(0, 40)}」——它会被当作小节边界解析，破坏后续精确替换。请改用 ### 三级标题组织正文，或将该行放入代码围栏。`,
        'invalid-args'
      )
    }
  }
}

export interface RulesOps {
  upsert(key: string, content: string): Promise<{ created: boolean }>
  remove(key: string): Promise<{ found: boolean }>
}

export function rulesOps(agentsPath: string): RulesOps {
  return {
    async upsert(key, content) {
      // 容量护栏：全局 AGENTS.md 经原生链注入每个会话的 system prompt，
      // 它是"上下文成本固定可控"承诺的一部分。单条规则正文超 100 行拒绝写入，
      // 引导拆分或精简——文件总量是用户主权范围，不做硬约束。
      const contentLines = countLines(normalizeNewlines(content).replace(/^\n+/, '').replace(/\n+$/, ''))
      if (contentLines > MEMORY_LINE_CAP) {
        throw new MemoryError(
          `单条规则正文 ${contentLines} 行，超过 ${MEMORY_LINE_CAP} 行上限。全局规则注入每个会话的 system prompt，请精简或拆分。`,
          'capacity',
          { lines: contentLines, cap: MEMORY_LINE_CAP }
        )
      }
      return withFileLock(agentsPath, async () => {
        // 读取原始字节（不做换行归一化）以保证小节外内容逐字节透传。
        let existingRaw = ''
        try {
          existingRaw = await readFile(agentsPath, 'utf-8')
        } catch {
          existingRaw = ''
        }
        const eol = dominantEol(existingRaw)
        const lines = splitRawLines(existingRaw)
        const section = locateRuleSection(lines, key)
        const rendered = renderRuleSection(key, content, eol)
        let next: string
        const created = !section
        if (section) {
          const startByte = lines[section.startLine].start
          const endByte = section.endLine < lines.length ? lines[section.endLine].start : existingRaw.length
          // 小节原文 endByte 落在下一标题行行首或 EOF。小节正文与下一标题之间的
          // 空行归属本小节区间——替换会吃掉它们，必须把这部分空行剥离出来、
          // 在替换文本之后原样归还（小节间空行数与用户编排是文件主权内容）。
          let blankStartLine = section.endLine
          while (blankStartLine - 1 > section.startLine) {
            const prevLine = lines[blankStartLine - 1]
            if (prevLine.text.replace(/\r$/, '') === '') blankStartLine--
            else break
          }
          const preservedBlanks =
            blankStartLine < section.endLine ? existingRaw.slice(lines[blankStartLine].start, endByte) : ''
          next = existingRaw.slice(0, startByte) + rendered + eol + preservedBlanks + existingRaw.slice(endByte)
        } else if (!existingRaw) {
          next = rendered + eol
        } else {
          // 追加新小节：保留原文结尾字节，仅补足一个空行分隔。
          let trailingNl = 0
          for (let i = existingRaw.length - 1; i >= 0 && existingRaw.charCodeAt(i) === 10; i--) trailingNl++
          if (trailingNl === 0) next = existingRaw + eol + eol + rendered + eol
          else if (trailingNl === 1) next = existingRaw + eol + rendered + eol
          else next = existingRaw + rendered + eol
        }
        await writeFileAtomic(agentsPath, next)
        return { created }
      })
    },
    async remove(key) {
      return withFileLock(agentsPath, async () => {
        let existingRaw = ''
        try {
          existingRaw = await readFile(agentsPath, 'utf-8')
        } catch {
          return { found: false }
        }
        const lines = splitRawLines(existingRaw)
        const section = locateRuleSection(lines, key)
        if (!section) return { found: false }
        const startByte = lines[section.startLine].start
        const endByte = section.endLine < lines.length ? lines[section.endLine].start : existingRaw.length
        await writeFileAtomic(agentsPath, existingRaw.slice(0, startByte) + existingRaw.slice(endByte))
        return { found: true }
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 记忆快照（动态注入内容组装）
// ---------------------------------------------------------------------------

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * 组装一回合的记忆快照。两块都为空时返回 null（不注入，零成本）。
 * 全局记忆来自 <agentDir>/MEMORY.md 全文；项目索引来自 <cwd>/AGENTS.md 标记区。
 * 文件读取失败一律降级为空，绝不让记忆系统阻断会话。
 */
export async function buildMemorySnapshot(agentDir: string, cwd: string): Promise<string | null> {
  let globalMemory: string | null = null
  let projectIndex: string | null = null
  try {
    const raw = await readTextIfExists(join(agentDir, 'MEMORY.md'))
    globalMemory = raw && raw.trim() ? raw.trimEnd() : null
  } catch {
    globalMemory = null
  }
  try {
    const agentsContent = await readTextIfExists(join(cwd, 'AGENTS.md'))
    if (agentsContent !== null) {
      projectIndex = extractMemoryIndexRegion(agentsContent)
    }
  } catch {
    projectIndex = null
  }

  if (!globalMemory && !projectIndex) return null

  const sections: string[] = []
  if (globalMemory) {
    sections.push(`<global_memory source="MEMORY.md">\n${globalMemory}\n</global_memory>`)
  }
  if (projectIndex) {
    const indexPath = join(cwd, 'AGENTS.md').replace(/\\/g, '/')
    const memoryDirHint = join(cwd, '.multideck', 'memory').replace(/\\/g, '/')
    sections.push(
      `<project_memory_index source="${escapeXmlAttr(indexPath)}" detail_dir="${escapeXmlAttr(memoryDirHint)}">\n${projectIndex}\n</project_memory_index>`
    )
  }
  return `<memory_snapshot>\n${sections.join('\n\n')}\n</memory_snapshot>`
}

export function memoryDirPathOf(cwd: string): string {
  return join(cwd, MEMORY_DIR_RELATIVE)
}
