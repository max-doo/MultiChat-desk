// notesMindmap 域 IPC：笔记/快照、思维导图生成与导图库、网页剪藏。
// 搬迁自原 ipcHandlers.ts（批次四），通道名与行为保持原样。
// capturedSources/mindmapOwners 为 module-level 而非注册函数局部：防止注册函数被
// 二次调用时门控状态静默重置（拆分方案 §6）。
import { ipcMain, dialog, BrowserWindow, webContents } from 'electron'
import { basename, join, dirname } from 'path'
import { stat, readFile, writeFile, mkdir } from 'fs/promises'
import { MindmapFileChangedError } from '../noteManager'
import type { NoteConversation, NoteDraft, MindmapModifyRequest, MindmapMaterial } from '../../shared/types/notes'
import { noteConversationKey } from '../../shared/utils/noteIdentity'
import { generateNoteCaptureScript, generateMindmapPageStateScript, generateAppendMindmapQuestionScript } from '../../shared/utils/webviewScripts'
import { buildReplyExcerptFrontmatter } from '../../shared/utils/conversationFrontmatter'
import { captureWebPage, sha1Short, slugifyUrl } from '../services/webClipCapture'
import { isMindmapFileMaterial, mindmapFileKindOfPath } from '../../shared/utils/mindmap'
import { normalizeNoteTranscriptMarkdown } from '../../shared/utils/noteTranscript'
import { automationService } from '../services/AutomationService'
import {
    readTree as workbenchReadTree,
    writeFile as workbenchWriteFile,
    allocateFreeName as workbenchAllocateFreeName,
    isAuthorizedWorkspaceRoot,
    authorizeWorkspaceRoot,
    isKnownWorkspaceRoot as workbenchIsKnownWorkspaceRoot,
    listKnownWorkspaceRoots as workbenchListKnownWorkspaceRoots,
    assertSafePath
} from '../services/workbenchService'
import { summarizeFrontmatterBackups, clearFrontmatterBackups } from '../services/frontmatterBackupService'
import type { IpcContext } from './context'

// 每个窗口仅保留最近一次采集，启动/创建时取走；窗口释放后可随之回收。
const capturedSources = new WeakMap<Electron.WebContents, NoteConversation>()
const mindmapOwners = new WeakSet<Electron.WebContents>()

export function registerNotesMindmapIpc(ctx: IpcContext): void {
    const { noteManager, mindmapService, mindmapLibrary, legacyMigration, notesChanged, assertLegacyWritable, store } = ctx

const takeMindmapSource = async (sender: Electron.WebContents, conversationId: string): Promise<NoteConversation> => {
    const captured = capturedSources.get(sender)
    capturedSources.delete(sender)
    const source = captured?.id === conversationId ? captured : await noteManager.get(conversationId)
    if (!source) throw new Error('来源会话不存在')
    return source
}

// ---- mindmaps 生成与候选 ----

ipcMain.handle('mindmaps:modify', async (event, request: MindmapModifyRequest) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        await assertLegacyWritable(request?.conversationId)
        trackMindmapOwner(event.sender)
        return { success: true, data: await mindmapService.modify(request, event.sender.id, async (source, mapRef) => {
            // vault 文档来源：PDF/Word/PPT 重新上传原文件，文本类直读磁盘正文。
            if (mapRef.scope === 'vault' && mapRef.source && !/^https?:\/\//.test(mapRef.source)) {
                if (!isAuthorizedWorkspaceRoot(mapRef.root)) throw new Error('文档来源未授权')
                const kind = mindmapFileKindOfPath(mapRef.source)
                const vaultPath = await assertSafePath(mapRef.root, mapRef.source)
                // 来源文档已删除/不可读：降级为无来源上下文，仅基于导图内容调整（显式要求来源上下文时仍报错）。
                const vaultFileExists = await stat(vaultPath).then(entry => entry.isFile(), () => false)
                if (!vaultFileExists) {
                    if (request.includeSourceContext) throw new Error('来源文档已删除或移动，无法加载来源上下文')
                    return { snapshot: '', origin: 'snapshot' }
                }
                if (kind) {
                    return {
                        snapshot: '',
                        origin: 'file',
                        filePath: vaultPath,
                        fileName: basename(mapRef.source)
                    }
                }
                try {
                    const content = await readFile(vaultPath, 'utf8')
                    return { snapshot: content, origin: 'snapshot' }
                } catch (error) {
                    if (request.includeSourceContext) throw error
                    return { snapshot: '', origin: 'snapshot' }
                }
            }
            if (!source) {
                // 独立导图或来源记录缺失：显式要求来源上下文时报错，否则降级为仅基于导图内容调整。
                if (request.includeSourceContext) throw new Error('该导图没有来源上下文，请仅基于导图内容调整')
                return { snapshot: '', origin: 'snapshot' }
            }
            if (source.workbench) {
                const kind = mindmapFileKindOfPath(source.workbench.relativePath)
                if (kind) {
                    if (!isAuthorizedWorkspaceRoot(source.workbench.workspaceRoot)) throw new Error('文档来源未授权')
                    return {
                        snapshot: '',
                        origin: 'file',
                        filePath: await assertSafePath(source.workbench.workspaceRoot, source.workbench.relativePath),
                        fileName: basename(source.workbench.relativePath)
                    }
                }
                return { snapshot: source.snapshot, origin: 'snapshot' }
            }
            if (!request.source) {
                const saved = await noteManager.get(source.id)
                return { snapshot: saved.snapshot, origin: 'snapshot' }
            }
            if (!request.source.webContentsId) throw new Error('来源主会话未就绪，请加载完成后重试')
            const current = await captureMindmapSource(event.sender, request.source.webContentsId, request.source.platformId, request.source.name, source.sourceKey)
            return { snapshot: current.snapshot, origin: 'live' }
        }) }
    }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '调整失败' } }
})

ipcMain.handle('mindmaps:candidate', (event, mapId: string) => ({ success: true, data: mindmapService.getCandidate(event.sender.id, mapId) }))

ipcMain.handle('mindmaps:apply', async (event, mapId: string, candidateId: string) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        await assertLegacyWritable(mindmapService.getCandidate(event.sender.id, mapId)?.conversationId)
        return { success: true, data: await mindmapService.apply(event.sender.id, mapId, candidateId) }
    }
    catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : '保存失败，候选已保留',
            // 文件被外部改过时给出与自动保存一致的冲突出口，避免用户只剩“保存失败”一个提示。
            conflict: error instanceof MindmapFileChangedError ? 'file-changed' : undefined
        }
    }
})

ipcMain.handle('mindmaps:discard', (event, mapId: string, candidateId: string) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        mindmapService.discard(event.sender.id, mapId, candidateId)
        return { success: true }
    }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '放弃失败' } }
})

ipcMain.handle('mindmaps:ask', async (event, id: number, platformId: string, conversationId: string, question: string) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        if (typeof question !== 'string' || !question.trim() || question.length > 60000) throw new Error('问题草稿无效或过大')
        const wc = webContents.fromId(id)
        if (!wc || wc.isDestroyed() || wc.hostWebContents?.id !== event.sender.id) throw new Error('请先打开来源主会话')
        const source = await noteManager.get(conversationId)
        const identity = await wc.executeJavaScript('({url:location.href,title:document.title})') as { url: string; title: string }
        if (noteConversationKey(identity.url, identity.title) !== source.sourceKey) throw new Error('来源页面身份不匹配，请先回到来源对话')
        const selectors = await automationService.getPlatformSelectors(platformId)
        const result = await wc.executeJavaScript(generateAppendMindmapQuestionScript(question, identity.url, selectors)) as { success: boolean; error?: string }
        if (result.success) wc.focus()
        return result
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '追问注入失败，草稿已保留' } }
})

async function captureMindmapSource(sender: Electron.WebContents, id: number, platform: string, name: string, expectedSourceKey?: string): Promise<NoteConversation> {
        const source = webContents.fromId(id)
        if (!source || source.isDestroyed() || source.hostWebContents?.id !== sender.id) throw new Error('来源主会话未就绪，请打开来源对话后重试')
        const originalUrl = source.getURL()
        if (expectedSourceKey && noteConversationKey(originalUrl, source.getTitle()) !== expectedSourceKey) throw new Error('来源主会话已切换，未发送上下文')
        const selectors = await automationService.getPlatformSelectors(platform)
        const state = await source.executeJavaScript(generateMindmapPageStateScript(selectors, platform)) as { busy: boolean }
        if (state.busy) throw new Error('当前回复尚未完成，请完成后再生成')
        const capture = await source.executeJavaScript(generateNoteCaptureScript()) as { snapshot?: string; title?: string; url?: string }
        if (capture.url !== originalUrl || source.getURL() !== originalUrl) throw new Error('采集时对话已切换，请在目标对话重新生成')
        const data = await noteManager.prepareSource({ platform: name, title: capture.title || name, url: capture.url || '', snapshot: capture.snapshot || '' })
        if (expectedSourceKey && data.sourceKey !== expectedSourceKey) throw new Error('来源主会话身份不匹配，未发送上下文')
        // 快照已改为并集合并（prepareSource 内部），部分采集不会丢数据也不再误报。
        // 仍需拦截的是结构性失败：一个角色轮次都没匹配到说明选择器失效或页面
        // 未渲染对话，静默用陈旧快照生成会让用户拿到过期导图而毫不知情。
        const normalizedCapture = normalizeNoteTranscriptMarkdown(capture.snapshot || '')
        if (!/^<(?:user|assistant)(?:\s[^>]*)?>/m.test(normalizedCapture)) {
            throw new Error('未采集到有效对话内容，可能页面尚未加载完成或平台结构已变化。请确认完整对话已加载后重试')
        }
        return data
}

ipcMain.handle('notes:capture-source', async (event, id: number, platform: string, name: string) => {
    capturedSources.delete(event.sender)
    try {
        const data = await captureMindmapSource(event.sender, id, platform, name)
        capturedSources.set(event.sender, data)
        return { success: true, data }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取对话失败' } }
})

ipcMain.handle('mindmaps:start', async (event, conversationId: string | null | undefined, platform: string, additionalRequirements?: string, material?: MindmapMaterial, target?: 'global' | { vaultRoot: string }, overwriteMindmapId?: string) => {
    try {
        await assertLegacyWritable(conversationId || undefined)
        if (additionalRequirements !== undefined && typeof additionalRequirements !== 'string') throw new Error('额外要求必须是文本')
        if (material !== undefined) {
            if (!material || typeof material.fileName !== 'string' || !material.fileName || material.fileName.length > 260) throw new Error('生成材料无效')
            if (isMindmapFileMaterial(material.kind)) {
                if (!material.workspaceRoot || !material.relativePath || !isAuthorizedWorkspaceRoot(material.workspaceRoot)) throw new Error('文档来源未授权')
                const kind = mindmapFileKindOfPath(material.relativePath)
                if (!kind) throw new Error('该格式暂不支持生成思维导图')
                material = { ...material, kind, filePath: await assertSafePath(material.workspaceRoot, material.relativePath) }
            } else if (material.kind !== 'document' && material.kind !== 'selection' && material.kind !== 'webpage') {
                throw new Error('生成材料无效')
            } else if (typeof material.text !== 'string') {
                throw new Error('生成材料无效')
            }
        }
        // 归属参数：'global' 或 { vaultRoot }；有来源会话时归属由来源天然决定（会话 → 全局库=默认知识库、文档 → vault），
        // target 只对材料直达（无 conversationId）生成生效。
        let generateTarget: 'global' | string | undefined
        if (typeof target === 'string' && target === 'global') generateTarget = 'global'
        else if (target && typeof target === 'object' && typeof target.vaultRoot === 'string') {
            if (!isAuthorizedWorkspaceRoot(target.vaultRoot)) throw new Error('目标工作区未授权')
            generateTarget = target.vaultRoot
        }
        const source = conversationId ? await takeMindmapSource(event.sender, conversationId) : null
        if (!source && !material) throw new Error('材料直达生成必须提供材料内容')
        // 空白导图接管：仅当目标导图存在且无来源（source 为空）时允许——
        // 有来源的导图生成新图沿用原来源，不存在覆盖语义，防止误盖用户内容。
        let overwrite: { id: string; root: string } | undefined
        if (typeof overwriteMindmapId === 'string' && overwriteMindmapId) {
            const resolved = await mindmapLibrary.resolveMindmap(overwriteMindmapId)
            if (!resolved) throw new Error('要覆盖的导图不存在')
            if (resolved.duplicate) throw new Error('导图库中有多份同 id 导图文件，请先清理')
            if (resolved.entry.source) throw new Error('只有无来源的导图才能被生成结果接管')
            overwrite = { id: overwriteMindmapId, root: resolved.root }
        }
        trackMindmapOwner(event.sender)
        return { success: true, data: await mindmapService.start(source, platform, additionalRequirements?.trim(), event.sender.id, material, generateTarget, overwrite) }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '启动失败' } }
})

ipcMain.handle('mindmaps:task', () => ({ success: true, data: mindmapService.getTask() }))

ipcMain.handle('mindmaps:cancel', (event, id: string) => {
    try { mindmapService.cancel(id, event.sender.id); return { success: true } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('mindmaps:show', async (event, id: string) => {
    try { await mindmapService.show(id, BrowserWindow.fromWebContents(event.sender)); return { success: true } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('mindmaps:update', async (_event, id: string, markdown: string, title: string, updatedAt: number, expectedMarkdown?: string, force?: boolean) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        const data = await mindmapLibrary.writeMindmap(id, markdown, title, updatedAt, expectedMarkdown, force)
        notesChanged()
        return { success: true, data }
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
            conflict: error instanceof MindmapFileChangedError ? 'file-changed' : undefined
        }
    }
})

ipcMain.handle('mindmaps:delete', async (_event, id: string) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        const result = await mindmapLibrary.deleteMindmap(id)
        if (result.conflict) return { success: true, data: { conflict: result.conflict } }
        mindmapService.forgetMap(id); notesChanged(); return { success: true }
    }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('mindmaps:set-source', async (_event, id: string, source: string) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        if (typeof source !== 'string' || source.length > 2000) throw new Error('来源无效')
        await mindmapLibrary.setMindmapSource(id, source)
        notesChanged()
        return { success: true }
    }
    catch (error) { return { success: false, error: String(error) } }
})

// owner 追踪：destroyed 回收 forgetOwner，门控 show/cancel 的安全链路（整体搬迁，不得拆分）
const trackMindmapOwner = (sender: Electron.WebContents): void => {
    if (mindmapOwners.has(sender)) return
    mindmapOwners.add(sender)
    sender.once('destroyed', () => mindmapService.forgetOwner(sender.id))
}

// ---- 导图库 ----

ipcMain.handle('mindmap-library:list', async (_event, vaultRoots?: string[]) => {
    try {
        // 只允许查询已授权的工作区库，未授权的静默过滤。
        const roots = Array.isArray(vaultRoots) ? vaultRoots.filter(root => typeof root === 'string' && isAuthorizedWorkspaceRoot(root)) : undefined
        return { success: true, data: await mindmapLibrary.listLibrary(roots) }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取导图库失败' } }
})

ipcMain.handle('mindmap-library:resolve', async (_event, id: string) => {
    try {
        if (typeof id !== 'string' || !id) throw new Error('导图 id 无效')
        return { success: true, data: await mindmapLibrary.resolveMindmap(id) }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取导图失败' } }
})

ipcMain.handle('mindmap-library:create', async (_event, target: 'global' | { vaultRoot: string } | undefined, seed?: { title?: string; source?: string; platform?: string; markdown?: string }) => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        let root = 'global'
        if (target && typeof target === 'object' && typeof target.vaultRoot === 'string') {
            if (!isAuthorizedWorkspaceRoot(target.vaultRoot)) throw new Error('目标工作区未授权')
            root = target.vaultRoot
        }
        const entry = await mindmapLibrary.createMindmap(root, seed || {})
        notesChanged()
        return { success: true, data: entry }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '创建导图失败' } }
})

// ---- 笔记/快照 ----

ipcMain.handle('notes:source', async (_event, key: string) => {
    try {
        const snapshot = await legacyMigration.readOnlySnapshot()
        if (!snapshot) return { success: true, data: await noteManager.findSource(key) }
        return { success: true, data: snapshot.find(item => item.sourceKey === key) ?? null }
    }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取来源失败' } }
})

ipcMain.handle('notes:get', async (_event, id: string) => {
    try {
        const snapshot = await legacyMigration.readOnlySnapshot()
        if (!snapshot) return { success: true, data: await noteManager.get(id) }
        return { success: true, data: snapshot.find(item => item.id === id) ?? null }
    }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取笔记失败' } }
})

ipcMain.handle('notes:summaries', async (_event, query?: string) => {
    try {
        const snapshot = await legacyMigration.readOnlySnapshot()
        if (!snapshot) return { success: true, data: await noteManager.summaries(query) }
        const text = (query || '').trim().toLowerCase()
        const data = snapshot.filter(item => !item.workbench)
            .filter(item => !text || [item.title, item.platform, ...item.notes.flatMap(note => [note.quote, note.comment])].some(value => value.toLowerCase().includes(text)))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map(item => ({ ...item, snapshot: '', mindmaps: item.mindmaps.map(map => ({ ...map, markdown: '' })) }))
        return { success: true, data }
    }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取笔记失败' } }
})

ipcMain.handle('notes:import', async (_event, values: unknown, overwrite = false) => {
    // 恢复备份后必须重新清扫：导入的旧备份会把导图重新写回 JSON 记录。
    try { await assertLegacyWritable(); const data = await noteManager.import(values, overwrite); await noteManager.sweepLegacyConversationMindmaps().catch(error => console.warn('[MindmapSweep] 导入后清扫失败:', error)); notesChanged(); return { success: true, data } }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : '恢复笔记失败' } }
})

ipcMain.handle('notes:list', async () => {
    try {
        const snapshot = await legacyMigration.readOnlySnapshot()
        return { success: true, data: snapshot ?? await noteManager.list() }
    }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:anchors-for-url', async (_event, url: string) => {
    try {
        const snapshot = await legacyMigration.readOnlySnapshot()
        if (!snapshot) return { success: true, data: await noteManager.anchorsForUrl(url) }
        const source = new URL(url)
        const data = snapshot.filter(item => {
            try { return new URL(item.url).origin === source.origin && noteConversationKey(item.url, item.title) === noteConversationKey(url, item.title) }
            catch { return false }
        }).flatMap(item => item.notes.map(note => ({ id: note.id, conversationId: item.id, quote: note.quote, anchor: note.anchor, comment: note.comment })))
        return { success: true, data }
    }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:save', async (_event, draft: NoteDraft, comment: string) => {
    try { await assertLegacyWritable(); const data = await noteManager.save(draft, comment); BrowserWindow.getAllWindows().forEach(window => window.webContents.send('notes:changed')); return { success: true, data } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:update', async (_event, conversationId: string, noteId: string, comment: string) => {
    try { await assertLegacyWritable(conversationId); const data = await noteManager.updateNote(conversationId, noteId, comment); BrowserWindow.getAllWindows().forEach(window => window.webContents.send('notes:changed')); return { success: true, data } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:delete', async (_event, conversationId: string, noteId: string) => {
    try {
        await assertLegacyWritable(conversationId)
        const task = mindmapService.getTask()
        if (task?.conversationId === conversationId && !['done', 'error', 'cancelled'].includes(task.phase)) {
            const source = (await noteManager.list()).find(item => item.id === conversationId)
            if (source?.notes.length === 1 && !source.mindmaps.length) throw new Error('正在为该会话生成导图，请完成或取消后再删除最后一条批注')
        }
        await noteManager.deleteNote(conversationId, noteId); notesChanged(); return { success: true }
    }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:export', async (event) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner) return { success: false, error: '找不到当前窗口' }
        const result = await dialog.showSaveDialog(owner, {
            title: '导出笔记',
            defaultPath: 'multideck-notes.md',
            filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'JSON', extensions: ['json'] }]
        })
        if (result.canceled || !result.filePath) return { success: true, data: false }
        // 迁移期间导出也必须走只读快照，避免 list() 触发备份写入或合并视图。
        const snapshot = await legacyMigration.readOnlySnapshot()
        const conversations = snapshot ?? await noteManager.list()
        if (result.filePath.toLowerCase().endsWith('.json')) {
            // 备份保留工作台导图（含来源绑定），否则换机后无法恢复。
            await writeFile(result.filePath, JSON.stringify(conversations, null, 2), 'utf8')
        } else {
            // Markdown 导出面向阅读：工作台文档正文已在工作区文件里，跳过避免重复。
            const markdown = conversations.filter(item => !item.workbench).map(item => {
                const snapshot = normalizeNoteTranscriptMarkdown(item.snapshot)
                const annotations = item.notes.map((note, index) => `### 笔记 ${index + 1}\n\n> ${note.quote.replace(/\n/g, '\n> ')}\n\n${note.comment || ''}`).join('\n\n')
                const mindmaps = item.mindmaps.map(map => `### ${map.title}\n\n${map.markdown}`).join('\n\n')
                return `# ${item.title}\n\n来源：${item.platform} · ${item.url}\n\n${snapshot}\n\n---\n\n## 我的笔记\n\n${annotations}\n\n## 思维导图\n\n${mindmaps}`
            }).join('\n\n---\n\n')
            await writeFile(result.filePath, markdown, 'utf8')
        }
        return { success: true, data: true }
    } catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('notes:migration-pending', async () => {
    try { return { success: true, data: await legacyMigration.pendingSummary() } }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:retry-migration-record', async (_event, id: string) => {
    try { await legacyMigration.retryBlocked(id); notesChanged(); return { success: true } }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:migrate-legacy', async (_event, jobId?: string) => {
    try {
        const data = await legacyMigration.migrate(jobId)
        // 迁移会写旁路标注和导图：广播后工作台与原文回显立即刷新。
        if (data.migrated) notesChanged()
        return { success: true, data }
    }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:cancel-migration', async (_event, jobId: string) => {
    try { await legacyMigration.cancel(jobId); return { success: true, data: { status: 'paused' } } }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:resume-migration', async (_event, jobId: string) => {
    try { return { success: true, data: await legacyMigration.resume(jobId) } }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:abandon-migration', async (_event, jobId: string) => {
    try { await legacyMigration.abandon(jobId); return { success: true } }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

// 迁移前备份跨工作区分布：默认库、历史工作区与当前工作区一并统计。
ipcMain.handle('notes:frontmatter-backups', async () => {
    try {
        const roots = workbenchListKnownWorkspaceRoots(store)
        return { success: true, data: await summarizeFrontmatterBackups(roots) }
    }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('notes:clear-frontmatter-backups', async () => {
    try {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，暂不能清理备份')
        const roots = workbenchListKnownWorkspaceRoots(store)
        return { success: true, data: await clearFrontmatterBackups(roots) }
    }
    catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

// ---- 网页剪藏 ----

// ── 浏览器面板 webclip 通道族（自由模式 web 面板「发送到 AI / 保存笔记」） ──
//
// webclip:capture 抓取当前网页正文（与 web_fetch 同一引擎 webClipCapture），
// 组成「网址 + 标题 + 正文」的 TXT 并落盘 agentDir/web-fetch/（webfetch 结果文件夹），
// 返回正文内容、元信息与 TXT 路径。发送到 AI/agent 走该路径；保存笔记不依赖 TXT，
// 用返回的 markdown 现场组 frontmatter 文档。
ipcMain.handle('webclip:capture', async (_event, payload: { url: string }) => {
    try {
        const url = typeof payload?.url === 'string' ? payload.url.trim() : ''
        if (!/^https?:\/\//i.test(url)) return { success: false, error: '仅支持 http/https 页面' }
        // 用户主动抓取（面板「发送到 AI / 保存笔记」）豁免 SSRF 私网阻断——
        // 抓取内网 wiki/内部系统是合法用例，且内容去向由用户自己决定；
        // Agent 自主发起的 web_fetch 仍走默认阻断。
        const captured = await captureWebPage(url, { allowPrivateNetwork: true })
        if (captured.kind !== 'ok') return { success: false, error: captured.error }

        const fetchedAt = new Date().toISOString()
        const headerLines = [
            `网址: ${captured.finalUrl}`,
            captured.title ? `标题: ${captured.title}` : '',
            `抓取时间: ${fetchedAt}`
        ].filter((line) => line !== '')
        const txtContent = headerLines.join('\n') + '\n\n' + captured.markdown + '\n'

        // TXT 落到 webfetch 结果落盘文件夹（agentDir/web-fetch，与 web_fetch 存档同目录）。
        // 命名沿用存档习惯：时间戳-URL slug-短哈希，扩展名按用户契约定为 .txt。
        const archiveDir = join(dirname(store.path), 'agent', 'web-fetch')
        await mkdir(archiveDir, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
        const txtPath = join(archiveDir, `${stamp}-${slugifyUrl(captured.finalUrl)}-${sha1Short(captured.finalUrl)}.txt`)
        await writeFile(txtPath, txtContent, 'utf-8')

        return {
            success: true,
            data: {
                finalUrl: captured.finalUrl,
                title: captured.title,
                markdown: captured.markdown,
                warnings: captured.warnings,
                totalChars: captured.totalChars,
                txtPath,
                txtContent,
                fileName: basename(txtPath)
            }
        }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// webclip:save-note：把抓取的 markdown 正文作为笔记写进指定工作区（可指定子文件夹）。
// 安全模型与 workbench:save-reply-document 一致：目标必须属于用户已知工作区，
// 校验后登记授权再写盘，不要求它是当前激活工作区。
ipcMain.handle('webclip:save-note', async (_event, payload: {
    targetWorkspaceRoot: string
    folder?: string
    title?: string
    markdown: string
    sourceUrl?: string
}) => {
    try {
        const targetRoot = typeof payload?.targetWorkspaceRoot === 'string' ? payload.targetWorkspaceRoot.trim() : ''
        if (!targetRoot) return { success: false, error: '未选择目标工作区' }
        const markdown = typeof payload?.markdown === 'string' ? payload.markdown.trim() : ''
        if (!markdown) return { success: false, error: '正文内容为空' }
        // 子文件夹只允许相对路径（空串=工作区根），assertSafePath 会兜底绝对路径/逃逸
        const folder = typeof payload?.folder === 'string'
            ? payload.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
            : ''

        const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, targetRoot)
        if (!targetAllowed) return { success: false, error: '目标不是已知工作区' }
        authorizeWorkspaceRoot(targetRoot)

        const title = typeof payload?.title === 'string' ? payload.title.trim() : ''
        // 笔记是「整页网页摘录」：参照整段回复摘录契约，frontmatter 只留来源属性
        // （不写 source_kind），正文 H1 用页面标题，回退最终 URL。
        const heading = title || payload.sourceUrl || '网页笔记'
        const content = `${buildReplyExcerptFrontmatter({
            url: payload.sourceUrl
        })}# ${heading}\n\n${markdown}\n`

        let base = title.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
        if (!base) {
            const now = new Date()
            const pad = (value: number): string => String(value).padStart(2, '0')
            const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
            base = `web-note-${stamp}`
        }
        if (base.length > 60) base = base.slice(0, 60)

        // 笔记索引（noteManager.workbench.relativePath）全库统一 POSIX 分隔符，
        // 这里不能用 join 拼相对路径（Windows 会产出反斜杠，记录匹配失配）。
        // 磁盘层 targetDir 才转系统分隔符。
        const targetDir = folder ? join(targetRoot, ...folder.split('/')) : targetRoot
        await mkdir(targetDir, { recursive: true })
        const fileName = await workbenchAllocateFreeName(targetDir, `${base}.md`)
        const relativePath = folder ? `${folder}/${fileName}` : fileName
        const data = await workbenchWriteFile(targetRoot, relativePath, content)
        await noteManager.refreshWorkbenchSource(targetRoot, relativePath, content, data)
            .catch(error => console.warn('[WebClip] 笔记指纹更新失败:', error))
        return { success: true, data: { fileName, relativePath } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// webclip:list-folders：列出目标工作区的文件夹树（扁平化 {path, depth}），
// 供保存笔记的子文件夹选择菜单使用。与 save-note 同一授权模型：
// 用户已知工作区在读文件夹清单时登记授权（选文件夹已是明确的落盘意图）。
ipcMain.handle('webclip:list-folders', async (_event, payload: { targetWorkspaceRoot: string }) => {
    try {
        const targetRoot = typeof payload?.targetWorkspaceRoot === 'string' ? payload.targetWorkspaceRoot.trim() : ''
        if (!targetRoot) return { success: false, error: '未选择目标工作区' }
        const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, targetRoot)
        if (!targetAllowed) return { success: false, error: '目标不是已知工作区' }
        authorizeWorkspaceRoot(targetRoot)
        const tree = await workbenchReadTree(targetRoot)
        const folders: Array<{ path: string; depth: number; name: string }> = []
        const walk = (nodes: typeof tree, prefix: string, depth: number): void => {
            for (const node of nodes) {
                if (!node.isDirectory) continue
                const rel = prefix ? `${prefix}/${node.name}` : node.name
                folders.push({ path: rel, depth, name: node.name })
                if (Array.isArray(node.children) && node.children.length) {
                    walk(node.children, rel, depth + 1)
                }
            }
        }
        walk(tree, '', 0)
        return { success: true, data: folders }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})
}
