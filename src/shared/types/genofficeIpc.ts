/**
 * genoffice:* IPC 契约类型（编辑器系统能力桥：打印 / 导出 / 文件拾取 / 邮件合并 / 拼写）。
 *
 * 语义移植自上游 genoffice apps/docs/src/main/docs-main.ts 对应 handler；
 * 返回结构统一 { success, data?, error? }（本文件只描述 data 形状）。
 * 多数通道的 data 是上游风格的 { ok, ... } 判别对象——渲染层需要区分
 * 「用户取消」（ok:false 无 error）与「真实失败」（ok:false + error）。
 *
 * 字节回传约定：渲染层解析用途的文件字节以 base64 字符串回传（与既有
 * genoffice:pick-image 一致）；这些文件体积上限内可控。
 */

// ---------- 打印链 ----------

/** genoffice:printers 返回的打印机条目 */
export interface GenOfficePrinterInfo {
    name: string
    displayName: string
}

/** genoffice:print 的 job 参数（渲染层打印对话框的选择；deviceName null/缺省 = 系统对话框） */
export interface GenOfficePrintJob {
    deviceName?: string | null
    copies?: number
    collate?: boolean
    duplex?: 'simplex' | 'longEdge' | 'shortEdge'
}

/** genoffice:print 的 paper 参数（文档自身纸张，twips） */
export interface GenOfficePrintPaper {
    widthTwips: number
    heightTwips: number
}

/**
 * genoffice:print 结果。
 * ok:false 且无 error = 用户在系统对话框取消（渲染层保持打印对话框打开）；
 * ok:false 且有 error = 真实失败。
 */
export interface GenOfficePrintResult {
    ok: boolean
    error?: string
}

/** genoffice:print-pdf-buffer 结果（不落盘：渲染层拿去合成/分页导出图片） */
export type GenOfficePrintPdfBufferResult =
    | { ok: true; base64: string }
    | { ok: false; error: string }

/** 渲染层测量的页内 GoTo 链接（页内 0..1 归一化坐标，y 自页顶起算） */
export interface GenOfficePdfInternalLink {
    page: number
    x: number
    y: number
    w: number
    h: number
    toPage: number
    toY: number
}

/**
 * genoffice:export-pdf / export-html / export-markdown 共用的结果形状。
 * canceled:true = 用户在保存对话框取消；error 伴随的 path 供渲染层按上游语义重试同一目标。
 */
export interface GenOfficeExportResult {
    ok: boolean
    canceled?: boolean
    path?: string
    error?: string
    /** export-markdown：引用了但未能写出的图片数量 */
    imagesDropped?: number
}

// ---------- 文件拾取 / 写盘 ----------

/** genoffice:pick-docx 返回（插入文件 / 自动标记 / 链接更新共用；字节由渲染层解析） */
export interface GenOfficePickDocxResult {
    path: string
    name: string
    base64: string
}

/** genoffice:pick-theme 返回 */
export interface GenOfficePickThemeResult {
    name: string
    /** 主题 XML 文本；读不出主题部件时为 null（渲染层按上游语义降级） */
    xml: string | null
}

/** genoffice:pick-link-file 返回（超链接地址指向本地文件；只回传地址，不读内容） */
export interface GenOfficePickLinkFileResult {
    path: string
    name: string
    /** file: URL 形式（renderer 写入超链接目标） */
    url: string
}

/** genoffice:read-file-bytes 返回（链接字段刷新用；仅限先前 pick 授权过的路径） */
export type GenOfficeReadFileBytesResult =
    | { ok: true; base64: string }
    | { ok: false; reason: 'denied' | 'missing' | 'tooLarge' | 'failed' }

/** genoffice:save-image-as / save-theme 结果 */
export interface GenOfficeSaveFileResult {
    ok: boolean
    path?: string
    error?: string
}

// ---------- 图片导出管线 ----------

/** genoffice:pick-export-images-target 返回：导出目录 + 本次专用的临时 pdf 目标 */
export interface GenOfficeExportImagesTarget {
    dir: string
    pdfPath: string
}

/** genoffice:take-export-pdf 返回（读后即删的临时 pdf 字节） */
export type GenOfficeTakeExportPdfResult =
    | { ok: true; base64: string }
    | { ok: false; error: string }

/** genoffice:write-export-image 结果 */
export interface GenOfficeWriteExportImageResult {
    ok: boolean
    path?: string
    error?: string
}

// ---------- 邮件合并 ----------

/** genoffice:merge-data-source 返回的数据源 */
export interface GenOfficeMergeDataSource {
    path: string
    name: string
    fields: string[]
    records: Array<Record<string, string>>
}

export type GenOfficeMergeDataSourceResult =
    | { ok: true; source: GenOfficeMergeDataSource }
    | { ok: false; error: string }

/** genoffice:merge-output 的输入文件（data 为 docx 字节，ArrayBuffer 经 IPC 序列化为 Buffer/Uint8Array） */
export interface GenOfficeMergeOutputFile {
    name: string
    data: ArrayBuffer | Uint8Array
}

/**
 * 输出模式沿用上游命名：single（单文件合并）/ labels（标签页）/ perRecord（每记录一文件）/
 * envelopes（信封批量）。'email' 不在上游模式内，但渲染层若传入则返回明确的不支持错误。
 */
export type GenOfficeMergeOutputMode = 'single' | 'labels' | 'perRecord' | 'envelopes' | 'email'

export interface GenOfficeMergeOutputRequest {
    mode: GenOfficeMergeOutputMode
    files: GenOfficeMergeOutputFile[]
}

export interface GenOfficeMergeOutputResult {
    ok: boolean
    canceled?: boolean
    path?: string
    folder?: string
    count?: number
    error?: string
}

// ---------- 拼写支持 ----------

/** genoffice:spell-languages / spell-set-languages 返回 */
export interface GenOfficeSpellLanguages {
    active: string[]
    available: string[]
}

// ---------- 主题库 / 样式管理器 / 剪贴板 ----------

/** genoffice:list-themes 返回的条目（userData/Themes 下的 .thmx，xml 为读出的主题部件） */
export interface GenOfficeSavedThemeEntry {
    name: string
    xml: string
}

/** genoffice:organizer-open 返回（样式管理器的另一方文档；base64 由渲染层解析） */
export type GenOfficeOrganizerOpenResult =
    | { name: string; path: string; base64: string }
    | { needsPassword: true }

/** genoffice:organizer-save 结果 */
export interface GenOfficeOrganizerSaveResult {
    ok: boolean
    error?: string
}
