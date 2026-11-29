// [multichat-adaptation] 上游 shared/ipc.ts 是应用外壳的完整 IPC 契约（含 ai-provider 运行时
// 再导出与 electron 桥类型）。MultiChat 的 word 编辑自有 IPC（officeedit:*），这里只保留
// vendor 内文件实际引用的 7 个类型定义，全部为编译期类型、无运行时代码。

/** JSON-Schema described tool exposed to the model（agent-core/types.ts 同形裁剪） */
export interface AgentToolDef {
  name: string
  description: string
  /** JSON Schema (object) describing the tool input */
  inputSchema: Record<string, unknown>
}

export type LinkSourceResult =
  | { ok: true; kind: 'document'; name: string; dataUrl: string }
  | {
      ok: true
      kind: 'picture'
      name: string
      base64: string
      mime: 'image/png' | 'image/jpeg' | 'image/gif'
    }
  | { ok: false; reason: 'missing' | 'tooLarge' | 'unsupported' | 'password' | 'failed' }

export interface DocsTabInfo {
  id: string
  title: string
  focused: boolean
}

export interface MergeDataSource {
  path: string
  name: string
  fields: string[]
  records: Record<string, string>[]
}

export type MergeOutputMode = 'single' | 'perRecord' | 'labels' | 'envelopes'

export interface SavedThemeEntry {
  name: string
  xml: string
}

export interface SpellLanguages {
  active: string[]
  available: string[]
}

export interface OpenDocxResult {
  path: string
  name: string
  dataUrl: string
  hash: string
  encrypted?: boolean
  template?: boolean
  recovered?: boolean
  unsaved?: boolean
}

export interface AiDocContent {
  html: string
  numIds?: Record<string, number>
}

export interface PdfInternalLink {
  page: number
  x: number
  y: number
  w: number
  h: number
  url?: string
  targetPage?: number
  toPage?: number
  toY?: number
  dest?: unknown
}

export interface MarkdownImage {
  /** file name inside the media folder */
  name: string
  /** data: URL or lazy docx-media URL the main process resolves */
  src: string
}

/** Markdown 导出引用图片的目录占位符：写盘时替换为真实 <file>_files 文件夹 */
export const MARKDOWN_MEDIA_DIR_TOKEN = '__genoffice_media__'

export type DocMoveResult =
  { ok: true; path: string } | { ok: false; error: 'missing' | 'badName' | 'exists' | 'failed' }

export interface TemplateEntry {
  /** file name inside the templates folder */
  name: string
  /** the preview picture the template carries, as a data URL */
  thumbnail?: string
}

export type PrintDuplex = 'simplex' | 'longEdge' | 'shortEdge'

export interface PrintPaper {
  widthTwips: number
  heightTwips: number
}

export interface PrinterInfo {
  name: string
  displayName: string
}

export interface DocFileInfo {
  path: string
  sizeBytes: number
  createdMs: number
  modifiedMs: number
}
