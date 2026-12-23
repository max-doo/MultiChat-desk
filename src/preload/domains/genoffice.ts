import { ipcRenderer, webFrame } from 'electron'
import type { GenOfficeExportImagesTarget, GenOfficeExportResult, GenOfficeOrganizerOpenResult, GenOfficeOrganizerSaveResult, GenOfficePdfInternalLink, GenOfficePickDocxResult, GenOfficePickLinkFileResult, GenOfficePickThemeResult, GenOfficePrintJob, GenOfficePrintPaper, GenOfficePrintPdfBufferResult, GenOfficePrintResult, GenOfficePrinterInfo, GenOfficeReadFileBytesResult, GenOfficeSaveFileResult, GenOfficeSavedThemeEntry, GenOfficeSpellLanguages, GenOfficeTakeExportPdfResult, GenOfficeWriteExportImageResult } from '../../shared/types/genofficeIpc'
import type { OfficeEditOpenResult, OfficeEditWriteInput, OfficeEditWriteResult } from '../../shared/types/officeEdit'

export const genofficeApi = {
  // ---- .docx 字节级编辑（officeedit:*；parse/装配在渲染层，主进程只做字节 IO）----
  officeEditOpen: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: OfficeEditOpenResult; error?: string }> =>
    ipcRenderer.invoke('officeedit:open', { workspaceRoot, relativePath }),
  officeEditWrite: (payload: OfficeEditWriteInput): Promise<{ success: boolean; data?: OfficeEditWriteResult; error?: string }> =>
    ipcRenderer.invoke('officeedit:write', payload),
  officeEditClose: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { closed: boolean }; error?: string }> =>
    ipcRenderer.invoke('officeedit:close', { workspaceRoot, relativePath }),
  // ---- genoffice 字体度量/别名（行高保真链路；只读系统字体信息）----
  genofficeFontMetrics: (family: string): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('genoffice:font-metrics', family),
  genofficeFontAliases: (names: string[]): Promise<{ success: boolean; data?: Record<string, readonly string[]>; error?: string }> =>
    ipcRenderer.invoke('genoffice:font-aliases', names),
  // 编辑器插图：原生文件对话框拾取图片并回传字节（v1 恒嵌入文档）
  genofficePickImage: (): Promise<{ success: boolean; data?: { name: string; mime: string; base64: string; url: string } | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-image'),
  // genoffice 拼写检查：Chromium 内置 spellchecker 的同步判定（与上游 genoffice preload 同 API）
  genofficeSpellMisspelled: (word: string): boolean => {
    try {
      return webFrame.isWordMisspelled(word)
    } catch {
      return false
    }
  },
  // genoffice 拼写建议：webFrame 同步 API（与 genofficeSpellMisspelled 同款模式，不走 IPC）
  genofficeSpellSuggestions: (word: string): string[] => {
    try {
      return webFrame.getWordSuggestions(word)
    } catch {
      return []
    }
  },
  // ---- genoffice 编辑器系统能力桥（打印 / 导出 / 拾取 / 邮件合并 / 拼写会话 / 区域）----
  genofficePrinters: (): Promise<{ success: boolean; data?: GenOfficePrinterInfo[]; error?: string }> =>
    ipcRenderer.invoke('genoffice:printers'),
  genofficePrint: (scale?: number, job?: GenOfficePrintJob, paper?: GenOfficePrintPaper): Promise<{ success: boolean; data?: GenOfficePrintResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:print', scale, job, paper),
  genofficePrintPdfBuffer: (pageWidthTwips: number, pageHeightTwips: number, scale?: number, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficePrintPdfBufferResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:print-pdf-buffer', pageWidthTwips, pageHeightTwips, scale, links),
  genofficeExportPdf: (defaultName: string, pageWidthTwips: number, pageHeightTwips: number, outPath?: string, scale?: number, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-pdf', defaultName, pageWidthTwips, pageHeightTwips, outPath, scale, links),
  genofficeExportHtml: (defaultName: string, html: string, outPath?: string): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-html', defaultName, html, outPath),
  genofficeExportMarkdown: (defaultName: string, markdown: string, images: Array<{ name: string; base64?: string; src?: string }>, outPath?: string): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-markdown', defaultName, markdown, images, outPath),
  genofficePickExportImagesTarget: (): Promise<{ success: boolean; data?: GenOfficeExportImagesTarget | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-export-images-target'),
  genofficeTakeExportPdf: (pdfPath: string): Promise<{ success: boolean; data?: GenOfficeTakeExportPdfResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:take-export-pdf', pdfPath),
  genofficeWriteExportImage: (dir: string, fileName: string, pngBase64: string): Promise<{ success: boolean; data?: GenOfficeWriteExportImageResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:write-export-image', dir, fileName, pngBase64),
  genofficePickDocx: (): Promise<{ success: boolean; data?: GenOfficePickDocxResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-docx'),
  genofficePickTheme: (): Promise<{ success: boolean; data?: GenOfficePickThemeResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-theme'),
  genofficeSaveTheme: (defaultName: string, xml: string): Promise<{ success: boolean; data?: GenOfficeSaveFileResult & { canceled?: boolean }; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-theme', defaultName, xml),
  genofficePickLinkFile: (): Promise<{ success: boolean; data?: GenOfficePickLinkFileResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-link-file'),
  genofficeReadFileBytes: (path: string): Promise<{ success: boolean; data?: GenOfficeReadFileBytesResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:read-file-bytes', path),
  genofficeSaveImageAs: (src: string): Promise<{ success: boolean; data?: GenOfficeSaveFileResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-image-as', src),
  genofficeSpellIgnore: (word: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-ignore', word),
  genofficeSpellResetIgnored: (): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-reset-ignored'),
  genofficeSpellAddWord: (word: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-add-word', word),
  genofficeSpellLanguages: (): Promise<{ success: boolean; data?: GenOfficeSpellLanguages; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-languages'),
  genofficeSpellSetLanguages: (langs: string[]): Promise<{ success: boolean; data?: GenOfficeSpellLanguages; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-set-languages', langs),
  genofficeSystemLocale: (): Promise<{ success: boolean; data?: string; error?: string }> =>
    ipcRenderer.invoke('genoffice:system-locale'),
  genofficeOpenLinkSource: (payload: { source: string; workspaceRoot: string; relativePath: string }): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:open-link-source', payload),
  genofficeSaveMergedPdf: (defaultName: string, base64Parts: string[], outPath?: string, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-merged-pdf', defaultName, base64Parts, outPath, links),
  genofficeCopyImageToClipboard: (dataUrl: string, meta?: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:copy-image-to-clipboard', dataUrl, meta),
  genofficeListThemes: (): Promise<{ success: boolean; data?: GenOfficeSavedThemeEntry[]; error?: string }> =>
    ipcRenderer.invoke('genoffice:list-themes'),
  genofficeDeleteTheme: (fileName: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:delete-theme', fileName),
  genofficeOrganizerOpen: (): Promise<{ success: boolean; data?: GenOfficeOrganizerOpenResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:organizer-open'),
  genofficeOrganizerSave: (filePath: string, data: ArrayBuffer): Promise<{ success: boolean; data?: GenOfficeOrganizerSaveResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:organizer-save', filePath, data)
}
