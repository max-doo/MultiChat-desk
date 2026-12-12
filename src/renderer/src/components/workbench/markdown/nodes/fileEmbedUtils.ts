/**
 * 外部文件嵌入块（`![[path]]`）的纯函数工具层（Node vitest 可直接测试，零 DOM/Store 依赖）。
 */
import {
  CODE_EXTENSIONS,
  IMAGE_EXTENSIONS,
  TEXT_EXTENSIONS,
  type WorkbenchFileNode
} from '../../../../../../shared/types/workbench'
import type { FlatToken } from '../plugins/codeHighlight'
import { resolveDocRelativePath } from './imageSourceUtils'
import {
  getWikiLinkIndexForTree,
  resolveWikiLinkTargetFromTree,
  type WikiLinkResolution
} from './wikiLinkResolution'

/** 独占一行的文件嵌入语法：`![[target]]` / `![[target#L10-L45]]` / `![[target|display]]` */
export const FILE_EMBED_LINE_RE = /^[ \t]{0,3}!\[\[([^\]\n]+)\]\][ \t]*$/

/** 无显式行范围时，单次内嵌代码预览的最大行数（超长自动截断，点击头部可打开原文件） */
export const FILE_EMBED_CODE_MAX_LINES = 400
/** 代码文件体积超过该阈值时先截断预览，避免同步正则/分词长任务 */
export const FILE_EMBED_CODE_MAX_BYTES = 512 * 1024

export type EmbeddedFileKind = 'html' | 'mermaid' | 'code' | 'image' | 'other'

export interface ParsedFileEmbedSyntax {
  target: string
  display?: string
  anchor?: string
}

export interface EmbedLineRange {
  startLine: number
  endLine: number
}

export interface CodeSliceResult {
  lines: string[]
  text: string
  startLineNumber: number
  totalLines: number
  truncated: boolean
}

export function parseFileEmbedSyntax(inner: string): ParsedFileEmbedSyntax | null {
  if (!inner) return null
  const pipeIndex = inner.indexOf('|')
  const rawTarget = (pipeIndex === -1 ? inner : inner.slice(0, pipeIndex)).trim()
  if (!rawTarget) return null
  const display = pipeIndex === -1 ? undefined : inner.slice(pipeIndex + 1).trim() || undefined
  const hashIndex = rawTarget.indexOf('#')
  const anchor = hashIndex === -1 ? undefined : rawTarget.slice(hashIndex + 1).trim() || undefined
  return {
    target: rawTarget,
    display,
    anchor
  }
}

export function serializeFileEmbedSyntax(target: string, display?: string): string {
  const cleanDisplay = display?.trim()
  if (cleanDisplay) {
    return `![[${target}|${cleanDisplay}]]`
  }
  return `![[${target}]]`
}

export function parseEmbedLineRange(anchor: string | undefined): EmbedLineRange | null {
  if (!anchor) return null
  const trimmed = anchor.trim()
  const match = /^L?(\d+)(?:\s*-\s*L?(\d+))?$/i.exec(trimmed)
  if (!match) return null
  const start = Number.parseInt(match[1], 10)
  const end = match[2] ? Number.parseInt(match[2], 10) : start
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < 1) {
    return null
  }
  return {
    startLine: Math.min(start, end),
    endLine: Math.max(start, end)
  }
}

export function sliceCodeByLineRange(
  code: string,
  range: EmbedLineRange | null,
  maxLines = FILE_EMBED_CODE_MAX_LINES
): CodeSliceResult {
  const normalized = code.replace(/\r\n?/g, '\n')
  const allLines = normalized.split('\n')
  const totalLines = allLines.length

  if (range) {
    const start = Math.max(1, Math.min(range.startLine, totalLines))
    let end = Math.max(start, Math.min(range.endLine, totalLines))
    let truncated = false
    if (end - start + 1 > maxLines) {
      end = start + maxLines - 1
      truncated = true
    }
    const lines = allLines.slice(start - 1, end)
    return {
      lines,
      text: lines.join('\n'),
      startLineNumber: start,
      totalLines,
      truncated
    }
  }

  const truncated = totalLines > maxLines
  const lines = truncated ? allLines.slice(0, maxLines) : allLines
  return {
    lines,
    text: lines.join('\n'),
    startLineNumber: 1,
    totalLines,
    truncated
  }
}

function normalizedExtensionOf(filePath: string): { baseName: string; ext: string } {
  const lower = filePath.toLowerCase()
  const baseName = lower.split(/[/\\]/).pop() || ''
  const lastDot = baseName.lastIndexOf('.')
  const ext = lastDot > 0 ? baseName.slice(lastDot) : baseName.startsWith('.') ? baseName : ''
  return { baseName, ext }
}

export function classifyEmbeddedFile(filePath: string): EmbeddedFileKind {
  const { baseName, ext } = normalizedExtensionOf(filePath)
  if (ext === '.html' || ext === '.htm') return 'html'
  if (ext === '.mmd' || ext === '.mermaid') return 'mermaid'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (
    baseName === 'dockerfile' ||
    baseName.startsWith('.env') ||
    baseName === '.gitignore' ||
    baseName === '.gitattributes' ||
    baseName === '.editorconfig' ||
    baseName === '.dockerignore'
  ) {
    return 'code'
  }
  if (CODE_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext)) {
    return 'code'
  }
  return 'other'
}

const EXT_TO_PRISM_LANGUAGE: Record<string, string> = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.json': 'json',
  '.json5': 'json',
  '.jsonl': 'json',
  '.ndjson': 'json',
  '.css': 'css',
  '.scss': 'css',
  '.less': 'css',
  '.sass': 'css',
  '.html': 'markup',
  '.htm': 'markup',
  '.xml': 'markup',
  '.svg': 'markup',
  '.py': 'python',
  '.pyw': 'python',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.go': 'go',
  '.rs': 'rust',
  '.sql': 'sql',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.mmd': 'mermaid',
  '.mermaid': 'mermaid'
}

export function extensionToPrismLanguage(filePath: string): string {
  const { baseName, ext } = normalizedExtensionOf(filePath)
  if (baseName === 'dockerfile') return 'bash'
  return EXT_TO_PRISM_LANGUAGE[ext] ?? ''
}

export function isEmbeddableTypeaheadFile(node: WorkbenchFileNode): boolean {
  if (node.isDirectory) return false
  return classifyEmbeddedFile(node.path) !== 'other'
}

export function resolveFileEmbedTarget(
  target: string,
  activeFilePath: string | null,
  fileTree: readonly WorkbenchFileNode[]
): WikiLinkResolution {
  const rawTarget = target.trim().split('#')[0].trim().replace(/\\/g, '/')
  if (!rawTarget) return { path: null, node: null }

  if (rawTarget.startsWith('./') || rawTarget.startsWith('../')) {
    const resolvedRelative = resolveDocRelativePath(activeFilePath, rawTarget)
    const index = getWikiLinkIndexForTree(fileTree)
    const hit = index.byLowerPath.get(resolvedRelative.toLowerCase())
    if (hit) {
      return { path: hit.path, node: hit }
    }
  }

  return resolveWikiLinkTargetFromTree(target, fileTree)
}

export function splitTokensIntoLines(tokens: readonly FlatToken[]): FlatToken[][] {
  const lines: FlatToken[][] = [[]]
  for (const token of tokens) {
    if (!token.text.includes('\n')) {
      if (token.text.length > 0) {
        lines[lines.length - 1].push(token)
      }
      continue
    }
    const parts = token.text.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        lines.push([])
      }
      const part = parts[i]
      if (part.length > 0) {
        lines[lines.length - 1].push({ text: part, type: token.type })
      }
    }
  }
  return lines
}
