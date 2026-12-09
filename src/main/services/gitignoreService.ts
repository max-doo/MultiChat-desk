/**
 * 工作区 .gitignore 读写
 * - 以仓库内的 .gitignore 为唯一事实来源：应用内设置只是它的可视化编辑，
 *   用户在终端或其他编辑器里改动后依然生效，不会出现两套规则互相矛盾
 * - 读取时保留用户手写的注释与空行，只把「规则行」解析为可编辑条目
 */

import { readFile, writeFile, stat, rename, rm } from 'fs/promises'
import { randomUUID } from 'crypto'
import path from 'path'
import type {
  GitignoreEntry,
  GitignoreCategory,
  GitignoreSnapshot
} from '../../shared/types/workbench'
export type { GitignoreEntry, GitignoreCategory, GitignoreSnapshot }

/** 同目录临时文件 + rename，避免写入中途失败留下半个 .gitignore。 */
async function writeTextFileSafely(filePath: string, content: string): Promise<void> {
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, content, 'utf-8')
    await rename(tempPath, filePath)
  } catch (error) {
    // 仅当 rename 失败且临时文件已写完时退回直接写入；写临时文件失败不应再碰目标文件
    const tempExists = await stat(tempPath).then(() => true).catch(() => false)
    if (tempExists) {
      await writeFile(filePath, content, 'utf-8')
      // 兜底写成功后再清理临时文件；清理失败不改变保存结果
      await rm(tempPath, { force: true }).catch(() => undefined)
      return
    }
    throw error
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}

const SYSTEM_PATTERNS = ['.DS_Store', 'Thumbs.db', 'desktop.ini']
const ARCHIVE_PATTERNS = ['*.zip', '*.7z', '*.rar', '*.tar', '*.gz']
const INSTALLER_PATTERNS = ['*.exe', '*.msi', '*.dmg', '*.pkg', '*.AppImage']
const OFFICE_PATTERNS = [
  '*.pdf',
  '*.doc',
  '*.docx',
  '*.xls',
  '*.xlsx',
  '*.ppt',
  '*.pptx'
]
const VIDEO_PATTERNS = ['*.mp4', '*.mov', '*.mkv', '*.avi']
const DESIGN_PATTERNS = ['*.psd', '*.ai', '*.sketch', '*.fig']
const NODE_PATTERNS = ['node_modules/']
const PYTHON_PATTERNS = [
  '__pycache__/',
  '*.py[cod]',
  '.venv/',
  'venv/',
  '.pytest_cache/',
  '.mypy_cache/',
  '.ruff_cache/',
  '.tox/',
  '.nox/',
  '*.egg-info/',
  '.eggs/'
]
const BUILD_PATTERNS = [
  'dist/',
  'build/',
  '.next/',
  '.nuxt/',
  'coverage/',
  'htmlcov/',
  '.coverage'
]
const EDITOR_PATTERNS = ['*.swp', '*.swo', '.history/']
const IDE_PATTERNS = ['.idea/', '.vscode/']
// .multideck 数据子目录的权威清单（唯一事实来源）：
// 机器管理的内部状态，与 .git 内部文件同性质——文件树/搜索无条件硬隐藏
// （workbenchService 消费），新建工作区默认 gitignore 与既有工作区
// 保险追加（ensureMultideckGitignore）也从这里派生。
// 其中的用户资产（审阅基线、批注等）跨机连续性由备份迁移体系承担，
// 不进版本库：blob 复制文档全文、易失且会在 diff 中制造噪音。
export const MULTIDECK_HIDDEN_SUBDIRS = [
  'annotations',
  'diff-review',
  'frontmatter-backup',
  'office-backup',
  'image',
  'task-results',
  'cache',
  'logs'
] as const

// .multideck 数据子目录的 gitignore 模式：与文件树硬隐藏规则同源，
// 新建工作区默认值与既有工作区保险追加共用
export const MULTIDECK_IGNORE_PATTERNS = MULTIDECK_HIDDEN_SUBDIRS.map(dir => `.multideck/${dir}/`)
// Obsidian 的设备本地状态：窗口布局、缓存会随设备变化，不适合进版本控制
const OBSIDIAN_STATE_PATTERNS = [
  '.obsidian/workspace.json',
  '.obsidian/workspace-mobile.json',
  '.obsidian/cache/'
]

/**
 * 按文件类型归类的忽略项。
 * recommended 为 true 的组会写进新建工作区的默认 .gitignore；
 * 其余组只在用户勾选后填入，避免替用户决定哪些正文文件该被排除。
 */
export const GITIGNORE_CATEGORIES: GitignoreCategory[] = [
  {
    id: 'system',
    label: '系统临时文件',
    description: '.DS_Store、Thumbs.db 等',
    recommended: true,
    patterns: SYSTEM_PATTERNS
  },
  {
    id: 'archive',
    label: '压缩包',
    description: 'zip、7z、rar、tar、gz',
    // 知识库常把压缩资料当正文附件，默认不勾选，避免新建时静默漏管
    recommended: false,
    patterns: ARCHIVE_PATTERNS
  },
  {
    id: 'installer',
    label: '安装包',
    description: 'exe、msi、dmg、AppImage',
    recommended: false,
    patterns: INSTALLER_PATTERNS
  },
  {
    id: 'office',
    label: 'PDF 与办公文档',
    description: 'PDF、Word、Excel、PowerPoint',
    recommended: false,
    patterns: OFFICE_PATTERNS
  },
  {
    id: 'video',
    label: '视频',
    description: 'mp4、mov、mkv、avi',
    recommended: false,
    patterns: VIDEO_PATTERNS
  },
  {
    id: 'design',
    label: '设计源文件',
    description: 'PSD、AI、Sketch、Figma',
    recommended: false,
    patterns: DESIGN_PATTERNS
  },
  {
    id: 'node',
    label: 'Node 依赖',
    description: 'node_modules',
    recommended: true,
    patterns: NODE_PATTERNS
  },
  {
    id: 'python',
    label: 'Python 依赖与缓存',
    description: '虚拟环境、字节码、测试缓存',
    recommended: true,
    patterns: PYTHON_PATTERNS
  },
  {
    id: 'build',
    label: '构建与测试产物',
    description: 'dist、build、coverage 等',
    recommended: false,
    patterns: BUILD_PATTERNS
  },
  {
    id: 'editor',
    label: '编辑器临时文件',
    description: '交换文件、本地历史',
    recommended: true,
    patterns: EDITOR_PATTERNS
  },
  {
    id: 'ide',
    label: 'IDE 配置',
    description: '.idea、.vscode',
    recommended: false,
    patterns: IDE_PATTERNS
  },
  {
    id: 'app-state',
    label: '应用生成物',
    description: '批注、审阅基线、缓存等 .multideck 内部状态（跨机迁移走备份）',
    recommended: true,
    patterns: [...MULTIDECK_IGNORE_PATTERNS]
  },
  {
    id: 'obsidian-state',
    label: 'Obsidian 本地状态',
    description: '保留设置与插件，只忽略窗口布局和缓存',
    recommended: true,
    patterns: OBSIDIAN_STATE_PATTERNS
  }
]

export const DEFAULT_GITIGNORE_PATTERNS = GITIGNORE_CATEGORIES
  .filter(category => category.recommended)
  .flatMap(category => category.patterns)

const DEFAULT_GITIGNORE_LINES = GITIGNORE_CATEGORIES
  .filter(category => category.recommended)
  .flatMap(category => [`# ${category.label}`, ...category.patterns, ''])

export const DEFAULT_GITIGNORE = `${DEFAULT_GITIGNORE_LINES.join('\n').trimEnd()}\n`

export async function readGitignore(workspaceRoot: string): Promise<GitignoreSnapshot> {
  const filePath = path.join(workspaceRoot, '.gitignore')
  let content: string
  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) return { exists: false, content: '', entries: [] }
    content = (await readFile(filePath, 'utf-8')).replace(/\r\n?/g, '\n')
  } catch {
    return { exists: false, content: '', entries: [] }
  }

  return { exists: true, content, entries: parseGitignoreEntries(content) }
}

function parseGitignoreEntries(content: string): GitignoreEntry[] {
  const entries: GitignoreEntry[] = []
  let pendingComment: string | null = null

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      // 条目之间的空行不再保留，写回时按统一格式重排
      pendingComment = null
      continue
    }
    if (line.startsWith('#')) {
      pendingComment = line
      continue
    }
    // 允许 `!` 取反、`/` 锚定等所有合法写法，只做空白归一
    entries.push({ pattern: line, comment: pendingComment })
    pendingComment = null
  }

  return entries
}

export async function writeGitignoreText(workspaceRoot: string, content: string): Promise<void> {
  const filePath = path.join(workspaceRoot, '.gitignore')
  const normalized = content.replace(/\r\n?/g, '\n')
  await writeTextFileSafely(filePath, normalized)
}

export async function appendGitignorePatterns(
  workspaceRoot: string,
  patterns: string[],
  comment?: string
): Promise<{ added: string[] }> {
  const filePath = path.join(workspaceRoot, '.gitignore')
  let existing = ''
  try {
    existing = await readFile(filePath, 'utf-8')
  } catch {
    existing = ''
  }

  const current = new Set(
    existing
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#'))
  )
  const added = patterns.filter(pattern => !current.has(pattern))
  if (!added.length) return { added }

  const prefix = existing && !existing.endsWith('\n') ? '\n' : ''
  const separator = existing ? '\n' : ''
  const block = `${comment ? `${comment}\n` : ''}${added.join('\n')}\n`
  await writeTextFileSafely(filePath, `${existing}${prefix}${separator}${block}`)
  return { added }
}

interface CompiledGitignoreRule {
  negated: boolean
  dirOnly: boolean
  anchored: boolean
  regex: RegExp
}

function globToRegexSource(pattern: string): string {
  let out = ''
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === '\\' && index + 1 < pattern.length) {
      out += pattern[index + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      index += 2
      continue
    }
    if (char === '*' && pattern[index + 1] === '*') {
      const prevIsSlash = index === 0 || pattern[index - 1] === '/'
      const nextIsSlash = index + 2 === pattern.length || pattern[index + 2] === '/'
      if (prevIsSlash && nextIsSlash) {
        if (index + 2 < pattern.length && pattern[index + 2] === '/') {
          out += '(?:.*/)?'
          index += 3
        } else {
          out += '.*'
          index += 2
        }
        continue
      }
      out += '.*'
      index += 2
      continue
    }
    if (char === '*') {
      out += '[^/]*'
      index += 1
      continue
    }
    if (char === '?') {
      out += '[^/]'
      index += 1
      continue
    }
    if (char === '[') {
      const close = pattern.indexOf(']', index + 1)
      if (close > index + 1) {
        let body = pattern.slice(index + 1, close)
        if (body.startsWith('!')) body = `^${body.slice(1)}`
        out += `[${body}]`
        index = close + 1
        continue
      }
    }
    out += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    index += 1
  }
  return out
}

function parseGitignorePattern(rawLine: string): CompiledGitignoreRule | null {
  let line = rawLine.replace(/\r$/, '')
  while (line.endsWith(' ') && !line.endsWith('\\ ')) {
    line = line.slice(0, -1)
  }
  if (!line || line.startsWith('#')) return null

  let negated = false
  if (line.startsWith('!')) {
    negated = true
    line = line.slice(1)
  } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1)
  }

  if (!line) return null

  let dirOnly = false
  if (line.endsWith('/') && !line.endsWith('\\/')) {
    dirOnly = true
    line = line.replace(/\/+$/, '')
  }
  if (!line) return null

  const hasLeadingSlash = line.startsWith('/')
  if (hasLeadingSlash) {
    line = line.replace(/^\/+/, '')
  }
  if (!line) return null

  const anchored = hasLeadingSlash || line.includes('/')
  const source = globToRegexSource(line)
  try {
    return {
      negated,
      dirOnly,
      anchored,
      regex: new RegExp(`^${source}$`)
    }
  } catch {
    return null
  }
}

export function compileGitignoreMatcher(
  content: string
): (relativePosix: string, isDirectory: boolean) => boolean {
  const rules = content
    .split('\n')
    .map(parseGitignorePattern)
    .filter((rule): rule is CompiledGitignoreRule => rule !== null)
  if (!rules.length) return () => false

  return (relativePosix: string, isDirectory: boolean): boolean => {
    const segments = relativePosix.split('/').filter(Boolean)
    for (let index = 0; index < segments.length; index += 1) {
      const prefix = segments.slice(0, index + 1).join('/')
      const prefixName = segments[index]
      const prefixIsDir = index < segments.length - 1 ? true : isDirectory
      let ignored = false
      for (const rule of rules) {
        if (rule.dirOnly && !prefixIsDir) continue
        const target = rule.anchored ? prefix : prefixName
        if (rule.regex.test(target)) {
          ignored = !rule.negated
        }
      }
      if (ignored) return true
    }
    return false
  }
}

export async function createGitignoreMatcher(
  workspaceRoot: string
): Promise<(relativePosix: string, isDirectory: boolean) => boolean> {
  const filePath = path.join(workspaceRoot, '.gitignore')
  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) return () => false
    const content = await readFile(filePath, 'utf-8')
    return compileGitignoreMatcher(content)
  } catch {
    return () => false
  }
}


