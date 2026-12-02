// genoffice 授权/临时状态模块：per-webContents 内存集合授权模型
//（上游 docs-main.ts 同款，单窗口生命周期）。搬迁自原 ipcHandlers.ts 文件头（批次二）。
// renderer 销毁时由 ipcHandlers 编排器转调 teardownGenofficeRenderer 回收。
import { app, BrowserWindow, session as electronSession } from 'electron'
import { join } from 'path'
import { writeFile, rm } from 'fs/promises'
import { addPdfInternalLinks } from '../vendor/genoffice/ipc-support/pdf-links'

export const TWIPS_PER_INCH = 1440
/** genoffice 拾取/读取文件的字节上限：编辑器文档与链接文件在 workbench 场景的合理界（上游 MAX_OPEN_BYTES 同款角色） */
export const GENOFFICE_MAX_OPEN_BYTES = 256 * 1024 * 1024

// ---- genoffice IPC 的 per-webContents 授权/临时状态（上游 docs-main.ts 同款内存模型，单窗口生命周期） ----
/** 保存对话框授权过的导出目标路径：outPath 参数只接受集合内的路径 */
export const genofficeExportGrants = new Map<number, Set<string>>()
/** pick-docx / pick-link-file 授权过的可读路径（read-file-bytes 用） */
export const genofficeReadGrants = new Map<number, Set<string>>()
/** 图片导出管线：本会话发放过的临时 pdf 路径（写一次、读一次即失效） */
export const genofficeImageExportTemps = new Map<number, Set<string>>()
/** 图片导出管线：用户选定的导出目录（write-export-image 的目标必须属于集合内） */
export const genofficeImageExportDirs = new Map<number, Set<string>>()
/** 拼写 Ignore All：词 → 持有它的 webContents id 集合；最后一个持有者释放时从自定义词典移除 */
export const genofficeSpellIgnored = new Map<string, Set<number>>()
/** 样式管理器：organizer-open 授权过的可写路径（organizer-save 的目标必须属于集合内） */
export const genofficeOrganizerPaths = new Map<number, Set<string>>()

export const GENOFFICE_SPELL_JOURNAL = (): string => join(app.getPath('userData'), 'genoffice-spell-ignored.json')

export function journalGenofficeIgnoredWords(): void {
    writeFile(GENOFFICE_SPELL_JOURNAL(), JSON.stringify([...genofficeSpellIgnored.keys()]), 'utf8').catch(() => {})
}

export function releaseGenofficeSpellIgnores(wcId: number): void {
    let changed = false
    for (const [word, holders] of genofficeSpellIgnored) {
        if (!holders.delete(wcId) || holders.size > 0) continue
        genofficeSpellIgnored.delete(word)
        electronSession.defaultSession.removeWordFromSpellCheckerDictionary(word)
        changed = true
    }
    if (changed) journalGenofficeIgnoredWords()
}

/** renderer 销毁时回收其全部 genoffice 授权/临时状态（wcId 不复用，幂等安全） */
export function teardownGenofficeRenderer(wcId: number): void {
    releaseGenofficeSpellIgnores(wcId)
    genofficeExportGrants.delete(wcId)
    genofficeReadGrants.delete(wcId)
    genofficeOrganizerPaths.delete(wcId)
    genofficeImageExportDirs.delete(wcId)
    for (const tempPath of genofficeImageExportTemps.get(wcId) ?? []) {
        rm(tempPath, { force: true, recursive: false }).catch(() => {})
    }
    genofficeImageExportTemps.delete(wcId)
}

export function grantGenofficePath(map: Map<number, Set<string>>, wcId: number, filePath: string): void {
    const set = map.get(wcId) ?? new Set<string>()
    set.add(filePath)
    map.set(wcId, set)
}

export function genofficeDialogOwner(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
    return BrowserWindow.fromWebContents(event.sender)
}

/** 导出 pdf 的内部链接重写：pdf-lib 加 GoTo 注释（vendored pdf-links）；无链接时原样返回 */
export async function genofficeWithInternalLinks(data: Buffer, links: unknown): Promise<Buffer> {
    if (!Array.isArray(links) || links.length === 0) return data
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.load(data)
    if (addPdfInternalLinks(pdf, links) === 0) return data
    return Buffer.from(await pdf.save())
}
