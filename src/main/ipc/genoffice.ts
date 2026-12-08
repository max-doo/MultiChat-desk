// genoffice 域 IPC：字体度量、打印链、导出管线、文件拾取、主题库、
// 样式管理器、拼写支持。
// 授权/临时状态模型见 ./genofficeGrants（per-webContents 内存集合，销毁回收）。
import { app, ipcMain, dialog, nativeImage, BrowserWindow, shell, session as electronSession } from 'electron'
import { writeClipboardData } from '../utils/clipboardCompat'
import { basename, extname, join, dirname, resolve } from 'path'
import { pathToFileURL } from 'url'
import { stat, readFile, mkdir, readdir, unlink, rm } from 'fs/promises'
import { existsSync } from 'fs'
import { tmpdir } from 'os'
import { randomUUID } from 'crypto'
import { configureMetricsCache, familyVerticalMetrics, familyAliases } from '../vendor/genoffice/font-metrics/src/index'
import { linkSourcePath, isOpenableLinkSource } from '../vendor/genoffice/ipc-support/link-source'
import { validPrintGeometry, printScaleOption, printPaperOption, printScaleFactorOption } from '../vendor/genoffice/ipc-support/print-args'
import { printJobOptions, printOutcome } from '../vendor/genoffice/ipc-support/print-job'
import { addPdfInternalLinks } from '../vendor/genoffice/ipc-support/pdf-links'
import { atomicWriteFile, looksLikeZip } from '../vendor/genoffice/ipc-support/atomic-write'
import { isSavableImageUrl, decodeDataUrl, suggestImageFileName } from '../vendor/genoffice/ipc-support/save-image'
import { validCopyImageDataUrl, copyImageDisplaySize } from '../vendor/genoffice/ipc-support/copy-image-guard'
import { isEncryptedOoxml } from '../vendor/genoffice/ipc-support/ooxml-encrypted'
import { readThemeFileXml, buildThmx } from '../vendor/genoffice/docx-engine/src/theme-file'
import { assertWorkspaceAccessible } from '../services/workbenchService'
import type { GenOfficePrintJob, GenOfficePrintPaper } from '../../shared/types/genofficeIpc'
import {
    TWIPS_PER_INCH,
    GENOFFICE_MAX_OPEN_BYTES,
    genofficeExportGrants,
    genofficeReadGrants,
    genofficeImageExportTemps,
    genofficeImageExportDirs,
    genofficeSpellIgnored,
    genofficeOrganizerPaths,
    journalGenofficeIgnoredWords,
    releaseGenofficeSpellIgnores,
    grantGenofficePath,
    genofficeDialogOwner,
    genofficeWithInternalLinks,
    GENOFFICE_SPELL_JOURNAL
} from './genofficeGrants'
import type { IpcContext } from './context'

export function registerGenofficeIpc(_ctx: IpcContext): void {

// genoffice 字体度量：系统字体的垂直度量与本地化别名，供渲染层 font-resolve 链路使用。
// 度量结果缓存落在 userData/font-metrics（上游 configureMetricsCache 语义一致）。
try {
    configureMetricsCache(join(app.getPath('userData'), 'font-metrics'))
} catch {
    // 缓存目录不可写时退化为每次现场读取，不影响正确性
}
ipcMain.handle('genoffice:font-metrics', async (_event, family: string) => {
    try {
        if (typeof family !== 'string' || family.length === 0 || family.length > 256) {
            return { success: true, data: null }
        }
        const metrics = await familyVerticalMetrics(family)
        return { success: true, data: metrics ?? null }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:font-aliases', async (_event, names: unknown) => {
    try {
        if (!Array.isArray(names)) return { success: true, data: {} }
        const out: Record<string, readonly string[]> = {}
        for (const raw of names.slice(0, 512)) {
            if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256) continue
            const aliases = familyAliases(raw)
            if (aliases.length) out[raw] = aliases
        }
        return { success: true, data: out }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// genoffice 编辑器插图：原生文件拾取 + 字节回传（v1 恒嵌入，不支持 Link to File）
ipcMain.handle('genoffice:pick-image', async (event) => {
    try {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = win
            ? await dialog.showOpenDialog(win, {
                  title: '插入图片',
                  properties: ['openFile'],
                  filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
              })
            : await dialog.showOpenDialog({
                  title: '插入图片',
                  properties: ['openFile'],
                  filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
              })
        if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
        const filePath = result.filePaths[0]
        const ext = extname(filePath).toLowerCase().replace('.', '')
        const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg'
        const buf = await readFile(filePath)
        return {
            success: true,
            data: {
                name: basename(filePath),
                mime,
                base64: buf.toString('base64'),
                url: `file:///${filePath.replace(/\\/g, '/')}`,
            },
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// genoffice 编辑器系统能力桥（打印 / 导出 / 拾取 / 邮件合并 / 拼写）：
// 授权模型为 per-webContents 内存集合，窗口销毁时经 'destroyed' 回收。

// ---- 打印链 ----

// 打印机列表：webContents.getPrintersAsync 映射 {name, displayName}
ipcMain.handle('genoffice:printers', async (event) => {
    try {
        const printers = await event.sender.getPrintersAsync()
        return { success: true, data: printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name })) }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 打印调用方 webContents 自身内容；零边距——docx 页面内边距即边距。
// ok:false 无 error = 系统对话框取消（渲染层保持打印对话框打开），有 error = 真实失败。
ipcMain.handle('genoffice:print', async (event, scale?: number, job?: GenOfficePrintJob, paper?: GenOfficePrintPaper) => {
    try {
        const printOpts: Electron.WebContentsPrintOptions = {
            margins: { marginType: 'none' },
            ...printScaleFactorOption(scale),
            ...printJobOptions(job),
            // 文档自身纸张：Chromium 默认 Letter，A4 印在 Letter 上会被裁成两页（上游 genoffice#2563）
            ...printPaperOption(paper),
        }
        // Windows 目标：上游 macOS 静默打印走 CUPS 的分支不需要，静默打印直接走 Chromium。
        const data = await new Promise<{ ok: boolean; error?: string }>((resolvePrint) => {
            event.sender.print(printOpts, (success, failureReason) => {
                resolvePrint(printOutcome(success, failureReason, printOpts.silent === true))
            })
        })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 单组页面的 PDF 字节（混合纸张导出按组分页打印；不落盘，渲染层拿去合成/导出图片）
ipcMain.handle('genoffice:print-pdf-buffer', async (event, pageWidthTwips: number, pageHeightTwips: number, scale?: number, links?: unknown) => {
    try {
        // 渲染层页面几何直达 Chromium printToPDF：拒绝越界尺寸（0.1in..50in）与缩放（0.1..5）
        if (!validPrintGeometry(pageWidthTwips, pageHeightTwips, scale)) {
            return { success: true, data: { ok: false, error: 'invalid page size or scale' } }
        }
        const printed = await event.sender.printToPDF({
            printBackground: true,
            pageSize: {
                width: pageWidthTwips / TWIPS_PER_INCH,
                height: pageHeightTwips / TWIPS_PER_INCH,
            },
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            ...printScaleOption(scale),
        })
        const data = await genofficeWithInternalLinks(printed, links)
        return { success: true, data: { ok: true, base64: data.toString('base64') } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: true, data: { ok: false, error } }
    }
})

// 导出 PDF：保存对话框 + printToPDF + 内部链接重写 + 原子写盘。
// outPath 仅限本渲染进程先前经对话框授权过的路径（图片导出管线的临时 pdf 也走这里）。
ipcMain.handle('genoffice:export-pdf', async (event, defaultName: string, pageWidthTwips: number, pageHeightTwips: number, outPath?: string, scale?: number, links?: unknown) => {
    try {
        if (!validPrintGeometry(pageWidthTwips, pageHeightTwips, scale)) {
            return { success: true, data: { ok: false, error: 'invalid page size or scale' } }
        }
        const wcId = event.sender.id
        let filePath = typeof outPath === 'string' && outPath ? outPath : null
        if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
            return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
        }
        if (!filePath) {
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '导出 PDF',
                defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.pdf',
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
            filePath = result.filePath
            grantGenofficePath(genofficeExportGrants, wcId, filePath)
        }
        try {
            const printed = await event.sender.printToPDF({
                printBackground: true,
                pageSize: {
                    width: pageWidthTwips / TWIPS_PER_INCH,
                    height: pageHeightTwips / TWIPS_PER_INCH,
                },
                margins: { top: 0, bottom: 0, left: 0, right: 0 },
                ...printScaleOption(scale),
            })
            const data = await genofficeWithInternalLinks(printed, links)
            await atomicWriteFile(filePath, data)
            // 图片导出管线的中间产物不弹资源管理器（take-export-pdf 会读走它）
            if (!genofficeImageExportTemps.get(wcId)?.has(filePath)) shell.showItemInFolder(filePath)
            return { success: true, data: { ok: true, path: filePath } }
        } catch (err: unknown) {
            // 路径已授权，渲染层可按原语义重试同一目标
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error, path: filePath } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 导出 HTML：保存对话框 + 原子写；图片恒嵌入，html 原样落盘。
ipcMain.handle('genoffice:export-html', async (event, defaultName: string, html: string, outPath?: string) => {
    try {
        if (typeof html !== 'string' || !html) return { success: true, data: { ok: false, error: 'empty document' } }
        const wcId = event.sender.id
        let filePath = typeof outPath === 'string' && outPath ? outPath : null
        if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
            return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
        }
        if (!filePath) {
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '导出 HTML',
                defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.html',
                filters: [{ name: 'HTML', extensions: ['html'] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
            filePath = result.filePath
            grantGenofficePath(genofficeExportGrants, wcId, filePath)
        }
        try {
            await atomicWriteFile(filePath, Buffer.from(html, 'utf8'))
            shell.showItemInFolder(filePath)
            return { success: true, data: { ok: true, path: filePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error, path: filePath } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 导出 Markdown：图片写进同名 .assets 目录（先写图片再写正文；正文里的
// __genoffice_media__/ 引用前缀重写为 .assets 目录名）。
// images 兼容两种形状：{name, base64}（任务约定）与 {name, src:dataUrl}（vendored 渲染层现状）。
ipcMain.handle('genoffice:export-markdown', async (event, defaultName: string, markdown: string, images: unknown, outPath?: string) => {
    try {
        if (typeof markdown !== 'string' || !markdown) return { success: true, data: { ok: false, error: 'empty document' } }
        if (!Array.isArray(images)) return { success: true, data: { ok: false, error: 'bad image list' } }
        const wcId = event.sender.id
        let filePath = typeof outPath === 'string' && outPath ? outPath : null
        if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
            return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
        }
        if (!filePath) {
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '导出 Markdown',
                defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.md',
                filters: [{ name: 'Markdown', extensions: ['md'] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
            filePath = result.filePath
            grantGenofficePath(genofficeExportGrants, wcId, filePath)
        }
        try {
            // 图片落盘：脏文件名取 basename 并剥掉 Windows 非法字符；无法解码的跳过（引用悬空，计数上报）
            const stem = basename(filePath).replace(/\.md$/i, '')
            const assetsDirName = `${stem}.assets`
            const assetsDir = join(dirname(filePath), assetsDirName)
            let written = 0
            for (const raw of images as Array<Record<string, unknown>>) {
                if (!raw || typeof raw !== 'object') continue
                const rawName = typeof raw.name === 'string' ? raw.name : ''
                const safeName = basename(rawName).replace(/[\\/:*?"<>|]/g, '_')
                if (!/^image\d+\.\w+$/.test(safeName)) continue
                let body: Buffer | null = null
                if (typeof raw.base64 === 'string' && raw.base64) {
                    body = Buffer.from(raw.base64, 'base64')
                } else if (typeof raw.src === 'string') {
                    const match = /^data:image\/[\w.+-]+;base64,(.*)$/s.exec(raw.src)
                    if (match) body = Buffer.from(match[1], 'base64')
                }
                if (!body || body.length === 0) continue
                if (written === 0) await mkdir(assetsDir, { recursive: true })
                await atomicWriteFile(join(assetsDir, safeName), body)
                written++
            }
            // markdown 引用目的地先经 URL 转义：括号在 markdown 链接语义里必须转掉（上游同款处理）
            const mediaDirRef = encodeURIComponent(assetsDirName).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
            await atomicWriteFile(
                filePath,
                Buffer.from(markdown.split('__genoffice_media__/').join(`${mediaDirRef}/`), 'utf8')
            )
            shell.showItemInFolder(filePath)
            return { success: true, data: { ok: true, path: filePath, imagesDropped: images.length - written } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error, path: filePath } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 图片导出管线（页面导出为 PNG 序列）----

// 选择导出目录并发放一次性临时 pdf 目标：目录入授权集合，临时 pdf 路径入授权+临时集合
ipcMain.handle('genoffice:pick-export-images-target', async (event) => {
    try {
        const owner = genofficeDialogOwner(event)
        const options: Electron.OpenDialogOptions = {
            title: '选择导出目录',
            properties: ['openDirectory', 'createDirectory'],
        }
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
        const dir = result.canceled ? null : (result.filePaths[0] ?? null)
        if (!dir) return { success: true, data: null }
        const wcId = event.sender.id
        const pdfPath = join(tmpdir(), `multideck-genoffice-images-${randomUUID()}.pdf`)
        grantGenofficePath(genofficeExportGrants, wcId, pdfPath)
        grantGenofficePath(genofficeImageExportTemps, wcId, pdfPath)
        grantGenofficePath(genofficeImageExportDirs, wcId, dir)
        return { success: true, data: { dir, pdfPath } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 取走临时 pdf 字节：仅限本渲染进程发放过的临时路径，读后即删、授权即失效
ipcMain.handle('genoffice:take-export-pdf', async (event, pdfPath: string) => {
    try {
        const temps = genofficeImageExportTemps.get(event.sender.id)
        if (typeof pdfPath !== 'string' || !temps?.has(pdfPath)) {
            return { success: true, data: { ok: false, error: 'not an image-export temp file' } }
        }
        temps.delete(pdfPath)
        try {
            const data = await readFile(pdfPath)
            return { success: true, data: { ok: true, base64: data.toString('base64') } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error } }
        } finally {
            await rm(pdfPath, { force: true })
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 写一张导出 png：目录必须经 pick-export-images-target 授权，文件名限单段 .png
ipcMain.handle('genoffice:write-export-image', async (event, dir: string, fileName: string, pngBase64: string) => {
    try {
        if (typeof dir !== 'string' || !genofficeImageExportDirs.get(event.sender.id)?.has(dir)) {
            return { success: true, data: { ok: false, error: 'export target is not an authorized folder' } }
        }
        if (
            typeof fileName !== 'string' ||
            fileName !== basename(fileName) ||
            !/^[^/\\]+\.png$/.test(fileName)
        ) {
            return { success: true, data: { ok: false, error: 'invalid image file name' } }
        }
        try {
            const filePath = join(dir, fileName)
            await atomicWriteFile(filePath, Buffer.from(String(pngBase64), 'base64'))
            return { success: true, data: { ok: true, path: filePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 文件拾取 / 写盘 ----

// 拾取 docx/dotx 并回传字节（插入文件 / 自动标记 / 链接更新用）：读出的文件本身不进编辑器状态
ipcMain.handle('genoffice:pick-docx', async (event) => {
    try {
        const owner = genofficeDialogOwner(event)
        const options: Electron.OpenDialogOptions = {
            title: '选择文档',
            filters: [{ name: 'Word 文档', extensions: ['docx', 'dotx'] }],
            properties: ['openFile'],
        }
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
        const filePath = result.filePaths[0]
        if (!/\.do[ct]x$/i.test(filePath)) return { success: true, data: null }
        if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
        const buf = await readFile(filePath)
        grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
        return { success: true, data: { path: filePath, name: basename(filePath), base64: buf.toString('base64') } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 拾取主题文件：thmx 直接读主题部件；docx/dotx 取其主文档的主题部件；xml 作为主题文本直读
ipcMain.handle('genoffice:pick-theme', async (event) => {
    try {
        const owner = genofficeDialogOwner(event)
        const options: Electron.OpenDialogOptions = {
            title: '选择主题',
            defaultPath: await genofficeThemesDir(),
            filters: [
                { name: 'Office 主题', extensions: ['thmx'] },
                { name: 'Word 文档', extensions: ['docx', 'dotx'] },
                { name: '主题 XML', extensions: ['xml'] },
            ],
            properties: ['openFile'],
        }
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
        const filePath = result.filePaths[0]
        if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
        const bytes = await readFile(filePath)
        let xml: string | null = null
        if (/\.xml$/i.test(filePath)) {
            xml = bytes.toString('utf8')
        } else if (/\.(thmx|docx|dotx)$/i.test(filePath)) {
            xml = await readThemeFileXml(bytes)
        }
        grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
        return { success: true, data: { name: basename(filePath), xml } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 保存主题：主题 XML 由 buildThmx 包装为 .thmx（zip 包），以文件名作为主题名（与 Word 一致）
ipcMain.handle('genoffice:save-theme', async (event, defaultName: string, themeXml: string) => {
    try {
        const stem = basename(String(defaultName || '')).replace(/\.thmx$/i, '') || 'Theme'
        const owner = genofficeDialogOwner(event)
        const options: Electron.SaveDialogOptions = {
            title: '保存主题',
            defaultPath: join(await genofficeThemesDir(), `${stem}.thmx`),
            filters: [{ name: 'Office 主题', extensions: ['thmx'] }],
        }
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
        if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
        const filePath = /\.thmx$/i.test(result.filePath) ? result.filePath : `${result.filePath}.thmx`
        try {
            const name = basename(filePath).replace(/\.thmx$/i, '')
            await atomicWriteFile(filePath, Buffer.from(await buildThmx(String(themeXml), name)))
            return { success: true, data: { ok: true, path: filePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error, path: filePath } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 拾取超链接目标文件：只回传地址（path/url/name），不读内容（上游 docs:pick-link-file 语义）
ipcMain.handle('genoffice:pick-link-file', async (event) => {
    try {
        const owner = genofficeDialogOwner(event)
        const options: Electron.OpenDialogOptions = { properties: ['openFile'] }
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
        const filePath = result.filePaths[0]
        grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
        return {
            success: true,
            data: {
                path: filePath,
                name: basename(filePath),
                url: pathToFileURL(filePath).href,
            },
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 读取任意已授权文件字节（链接字段刷新用）：路径必须在本渲染进程的 pick 授权集合内
ipcMain.handle('genoffice:read-file-bytes', async (event, filePath: unknown) => {
    try {
        if (typeof filePath !== 'string' || !filePath) {
            return { success: true, data: { ok: false, reason: 'denied' } }
        }
        if (!genofficeReadGrants.get(event.sender.id)?.has(filePath)) {
            return { success: true, data: { ok: false, reason: 'denied' } }
        }
        try {
            const info = await stat(filePath).catch(() => null)
            if (!info) return { success: true, data: { ok: false, reason: 'missing' } }
            if (info.size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: { ok: false, reason: 'tooLarge' } }
            const buf = await readFile(filePath)
            return { success: true, data: { ok: true, base64: buf.toString('base64') } }
        } catch {
            return { success: true, data: { ok: false, reason: 'failed' } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 图片另存为：编辑器图片恒为 data: URL；保存对话框 + 写盘。
ipcMain.handle('genoffice:save-image-as', async (event, src: unknown) => {
    try {
        if (typeof src !== 'string' || !isSavableImageUrl(src) || !/^data:/i.test(src)) {
            return { success: true, data: { ok: false, error: 'unsupported image url' } }
        }
        const decoded = decodeDataUrl(src)
        if (!decoded) return { success: true, data: { ok: false, error: 'malformed or oversized data URL' } }
        const name = suggestImageFileName(src, decoded.mime)
        const ext = name.slice(name.lastIndexOf('.') + 1)
        const owner = genofficeDialogOwner(event)
        const options: Electron.SaveDialogOptions = {
            title: '图片另存为',
            defaultPath: name,
            filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        }
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
        if (result.canceled || !result.filePath) return { success: true, data: { ok: false } }
        await atomicWriteFile(result.filePath, decoded.bytes)
        return { success: true, data: { ok: true, path: result.filePath } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 混合纸张导出：渲染层按纸张分组分页打印，主进程在这里合并分组 pdf 字节、
// 加 GoTo 内部链接并原子写盘（上游 docs:save-merged-pdf 语义）----
ipcMain.handle('genoffice:save-merged-pdf', async (event, defaultName: string, base64Parts: unknown, outPath?: string, links?: unknown) => {
    try {
        if (!Array.isArray(base64Parts) || base64Parts.length === 0 || base64Parts.some((p) => typeof p !== 'string')) {
            return { success: true, data: { ok: false, error: 'bad pdf parts' } }
        }
        const wcId = event.sender.id
        let filePath = typeof outPath === 'string' && outPath ? outPath : null
        if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
            return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
        }
        if (!filePath) {
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '导出 PDF',
                defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.pdf',
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
            filePath = result.filePath
            grantGenofficePath(genofficeExportGrants, wcId, filePath)
        }
        try {
            const { PDFDocument } = await import('pdf-lib')
            const merged = await PDFDocument.create()
            for (const base64 of base64Parts as string[]) {
                const part = await PDFDocument.load(Buffer.from(base64, 'base64'))
                const pages = await merged.copyPages(part, part.getPageIndices())
                for (const page of pages) merged.addPage(page)
            }
            if (Array.isArray(links) && links.length > 0) addPdfInternalLinks(merged, links)
            await atomicWriteFile(filePath, Buffer.from(await merged.save()))
            if (!genofficeImageExportTemps.get(wcId)?.has(filePath)) shell.showItemInFolder(filePath)
            return { success: true, data: { ok: true, path: filePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error, path: filePath } }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 复制嵌入图片到剪贴板：image + html 双格式（外部应用拿真位图，跨文档粘贴拿 <img>）。
// html 携带显示尺寸与 data-image-meta（尺寸/对齐），in-app 粘贴按 meta 还原而非回退位图像素。
// 非 data:image 输入直接拒绝。
ipcMain.handle('genoffice:copy-image-to-clipboard', async (_event, dataUrl: unknown, meta: unknown) => {
    try {
        // 渲染层位图：base64 解码 + 栅格化前先校验（巨大 data URL 会 OOM 主进程）
        if (!validCopyImageDataUrl(dataUrl) || !dataUrl.startsWith('data:image/')) {
            return { success: true, data: false }
        }
        const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
        // createFromBuffer 而非 createFromDataURL——后者在此 Electron 版本对合法 PNG 返回空图
        const image = nativeImage.createFromBuffer(bytes)
        if (image.isEmpty()) return { success: true, data: false }
        let width = image.getSize().width
        let height = image.getSize().height
        let metaAttr = ''
        if (typeof meta === 'string' && meta.length <= 2048) {
            const parsed = copyImageDisplaySize(meta)
            if (parsed.width !== undefined) width = parsed.width
            if (parsed.height !== undefined) height = parsed.height
            const escaped = meta.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
            metaAttr = ` data-image-meta="${escaped}"`
        }
        await writeClipboardData({
            image,
            html: `<img src="${dataUrl}" width="${width}" height="${height}"${metaAttr}>`
        })
        return { success: true, data: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 主题库（userData/Themes，与 Word 的主题目录同款陈列语义）----

const genofficeThemesDir = async (): Promise<string> => {
    const dir = join(app.getPath('userData'), 'Themes')
    await mkdir(dir, { recursive: true })
    return dir
}
const GENOFFICE_THEME_FILE = /\.thmx$/i

ipcMain.handle('genoffice:list-themes', async () => {
    try {
        const dir = await genofficeThemesDir()
        const names = (await readdir(dir))
            .filter((name) => GENOFFICE_THEME_FILE.test(name) && !name.startsWith('.') && !name.startsWith('~$'))
            .sort((a, b) => a.localeCompare(b))
            .slice(0, 200)
        const entries: Array<{ name: string; xml: string }> = []
        for (const name of names) {
            try {
                const filePath = join(dir, name)
                if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) continue
                const xml = await readThemeFileXml(await readFile(filePath))
                if (xml !== null) entries.push({ name, xml })
            } catch {
                // 单个坏主题文件不拖垮整个列表（上游同款静默跳过）
            }
        }
        return { success: true, data: entries }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:delete-theme', async (_event, fileName: unknown) => {
    try {
        const name = String(fileName ?? '')
        if (name !== basename(name) || !GENOFFICE_THEME_FILE.test(name)) return { success: true, data: false }
        try {
            await unlink(join(await genofficeThemesDir(), name))
            return { success: true, data: true }
        } catch {
            return { success: true, data: false }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 样式管理器（Styles Organizer）：另一方文档读全量、写回仅限拾取时授权的路径 ----

ipcMain.handle('genoffice:organizer-open', async (event) => {
    try {
        const owner = genofficeDialogOwner(event)
        const options: Electron.OpenDialogOptions = {
            title: '打开文档',
            filters: [{ name: 'Word 文档', extensions: ['docx', 'dotx'] }],
            properties: ['openFile'],
        }
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
        const filePath = result.filePaths[0]
        if (!/\.do[ct]x$/i.test(filePath)) return { success: true, data: null }
        if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
        const bytes = await readFile(filePath)
        if (isEncryptedOoxml(bytes)) return { success: true, data: { needsPassword: true } }
        grantGenofficePath(genofficeOrganizerPaths, event.sender.id, filePath)
        return {
            success: true,
            data: { name: basename(filePath), path: filePath, base64: bytes.toString('base64') },
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:organizer-save', async (event, filePath: unknown, data: unknown) => {
    try {
        if (typeof filePath !== 'string' || !genofficeOrganizerPaths.get(event.sender.id)?.has(filePath)) {
            return { success: true, data: { ok: false, error: 'the file was not opened in the Organizer' } }
        }
        if (!(data instanceof Uint8Array)) {
            return { success: true, data: { ok: false, error: 'bad document bytes' } }
        }
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
        if (!looksLikeZip(bytes)) return { success: true, data: { ok: false, error: 'not a document' } }
        await atomicWriteFile(filePath, bytes)
        return { success: true, data: { ok: true } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 拼写支持（Electron session 原生 spellchecker）----
// Ignore All 语义同 Word 的会话级忽略：词挂进自定义词典，最后一个持有者释放时移除；
// 崩溃孤儿词经 journal 文件在下次启动时清理。

// 启动时清理上次崩溃遗留的孤儿忽略词
readFile(GENOFFICE_SPELL_JOURNAL(), 'utf8')
    .then((text) => {
        const orphans = JSON.parse(text) as unknown
        if (!Array.isArray(orphans)) return
        let removed = 0
        for (const word of orphans) {
            if (typeof word !== 'string' || !word) continue
            electronSession.defaultSession.removeWordFromSpellCheckerDictionary(word)
            removed++
        }
        if (removed > 0) journalGenofficeIgnoredWords()
    })
    .catch(() => {})

ipcMain.handle('genoffice:spell-ignore', (event, word: unknown) => {
    try {
        if (typeof word !== 'string' || !word.trim()) return { success: true, data: false }
        const w = word.trim()
        let holders = genofficeSpellIgnored.get(w)
        if (!holders) {
            holders = new Set()
            genofficeSpellIgnored.set(w, holders)
            journalGenofficeIgnoredWords()
        }
        holders.add(event.sender.id)
        return { success: true, data: event.sender.session.addWordToSpellCheckerDictionary(w) }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:spell-reset-ignored', (event) => {
    try {
        releaseGenofficeSpellIgnores(event.sender.id)
        return { success: true, data: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:spell-add-word', (event, word: unknown) => {
    try {
        if (typeof word !== 'string' || !word.trim()) return { success: true, data: false }
        const w = word.trim()
        // 永久加入用户词典：从忽略表移除（否则持有者释放时会把它又从词典里删掉）
        if (genofficeSpellIgnored.delete(w)) journalGenofficeIgnoredWords()
        return { success: true, data: event.sender.session.addWordToSpellCheckerDictionary(w) }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:spell-languages', (event) => {
    try {
        const ses = event.sender.session
        return {
            success: true,
            data: {
                active: ses.getSpellCheckerLanguages(),
                available: ses.availableSpellCheckerLanguages,
            },
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('genoffice:spell-set-languages', (event, langs: unknown) => {
    try {
        const ses = event.sender.session
        const available = new Set(ses.availableSpellCheckerLanguages)
        const next = Array.isArray(langs)
            ? langs.filter((l): l is string => typeof l === 'string' && available.has(l))
            : []
        if (next.length) ses.setSpellCheckerLanguages(next)
        return {
            success: true,
            data: {
                active: ses.getSpellCheckerLanguages(),
                available: [...available],
            },
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 系统区域设置（纸张默认/连字符语言）----
ipcMain.handle('genoffice:system-locale', () => {
    try {
        return { success: true, data: app.getSystemLocale() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 链接源打开：Word 域链接（OLE/图片链接）指向的本地文件用系统默认应用打开，
// 不可执行扩展名白名单外的文件只在资源管理器中定位。相对路径按文档所在目录解析
//（与上游 linkSourcePath 语义一致）；只读打开/定位，不写、不执行。
ipcMain.handle('genoffice:open-link-source', async (_event, payload: { source: string; workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const source = typeof payload?.source === 'string' ? payload.source : ''
        const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : ''
        if (!source) return { success: true, data: false }
        const docPath = relativePath ? resolve(payload.workspaceRoot, relativePath) : null
        const filePath = linkSourcePath(source, docPath)
        if (!filePath || !existsSync(filePath)) return { success: true, data: false }
        if (isOpenableLinkSource(filePath)) {
            const opened = (await shell.openPath(filePath)) === ''
            return { success: true, data: opened }
        }
        shell.showItemInFolder(filePath)
        return { success: true, data: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})
}
