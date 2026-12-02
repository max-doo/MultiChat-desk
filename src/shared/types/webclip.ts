// 浏览器面板网页剪藏（webclip）契约：自由模式 web 面板
// 「发送到 AI / 保存笔记」共用的抓取结果与保存参数。

export interface WebClipCaptureData {
  /** 跳转后的最终 URL */
  finalUrl: string
  /** 页面标题（提取器返回，可能为空） */
  title: string
  /** 正文 Markdown（清洗引擎输出，未含 frontmatter/头部） */
  markdown: string
  /** 诚实失败检测警告（拦截页/覆盖率过低等），可能为空数组 */
  warnings: string[]
  totalChars: number
  /** 「网址+标题+正文」TXT 的落盘绝对路径（webfetch 结果文件夹内） */
  txtPath: string
  /** 与 txtPath 文件内容一致的 TXT 文本，可直接转交其他生成链路。 */
  txtContent: string
  fileName: string
}

export interface WebClipSaveNotePayload {
  targetWorkspaceRoot: string
  /** 工作区内子文件夹（POSIX 相对路径，空串/缺省=工作区根） */
  folder?: string
  title?: string
  markdown: string
  sourceUrl?: string
}

export interface WebClipSaveNoteResult {
  fileName: string
  /** 工作区内 POSIX 相对路径（含文件名） */
  relativePath: string
}

export interface WebClipFolderEntry {
  /** 工作区内 POSIX 相对路径 */
  path: string
  depth: number
  name: string
}
