import { stat } from 'fs/promises'
import { join } from 'path'
import type { MindmapLibraryEntry, WorkbenchMindmapIndexEntry, ConversationMindmap } from '../../shared/types/notes'
import type { NoteManager } from '../noteManager'
import { listWorkspaceRegistrations } from './workbenchService'

/**
 * 导图库服务：导图以文件 id 为主键的跨库寻址薄层。
 *
 * 库只有两类：全局库（物理合并后 = 默认知识库，会话来源与无来源导图）与
 * 各已授权工作区的 vault 库。成员资格由 frontmatter id + 全树扫描决定，
 * 与目录位置无关（mindmaps/ 仅是生成导图的默认落盘位置）。
 * 文件 IO 与扫描/watcher/自写指纹机制全部委托 NoteManager 的根级 API，
 * 本服务只做定位、路由、聚合与失效标记，不持有第二套缓存。
 */
export interface MindmapLocation {
  root: string
  scope: 'global' | 'vault'
}

export interface ResolvedMindmap extends MindmapLocation {
  entry: WorkbenchMindmapIndexEntry
  duplicate: boolean
}

export class MindmapLibraryService {
  constructor(private notes: NoteManager) {}

  /** 全局库根（物理合并后 = 默认知识库根，mindmaps 为其子目录，与 vault 共用同一套机制）。 */
  globalRoot(): string {
    return this.notes.globalMindmapRoot()
  }

  /** 当前已授权（引用计数自持）的工作区根列表。 */
  private vaultRoots(): string[] {
    return listWorkspaceRegistrations().map(registration => registration.root)
  }

  /** 与 noteManager 同款规范化：win32 大小写不敏感 + 统一正斜杠 */
  private rootKeyOf(root: string): string {
    const normalized = root.replace(/\\/g, '/')
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }

  /** 全局库物理合并后就是默认知识库：绑定 vault 与之同根时，vault 组与全局组同源，需去重 */
  private isGlobalRoot(root: string): boolean {
    return this.rootKeyOf(root) === this.rootKeyOf(this.globalRoot())
  }


  /**
   * 跨库按 id 定位唯一导图文件。找不到返回 null；多库同 id 视为 duplicate（拒绝写）。
   */
  async resolveMindmap(id: string, opts?: { vaultRoots?: string[] }): Promise<ResolvedMindmap | null> {
    const roots: MindmapLocation[] = [
      { root: this.globalRoot(), scope: 'global' },
      ...(opts?.vaultRoots ?? this.vaultRoots()).map(root => ({ root, scope: 'vault' as const }))
    ]
    const found: ResolvedMindmap[] = []
    for (const location of roots) {
      try {
        const hit = await this.notes.readMindmapById(location.root, id)
        if (!hit) continue
        found.push({
          ...location,
          duplicate: hit.duplicate,
          entry: {
            id: hit.file.id,
            source: hit.file.source || '',
            title: hit.file.title || '未命名导图',
            markdown: hit.file.body,
            fileSync: { relativePath: hit.file.relativePath },
            updatedAt: hit.file.updatedAt ?? Math.round(hit.file.mtimeMs ?? 0),
            platform: hit.file.platform
          }
        })
      } catch {
        // 根不可读（工作区被卸载等）不阻断其余库的查找
      }
    }
    if (!found.length) return null
    if (found.length === 1) return found[0]
    // 同 id 出现在多个库：取全局库优先并标记 duplicate，写操作会被拒绝。
    return { ...found[0], duplicate: true }
  }

  /** 按 id 读导图全文。 */
  async readMindmap(id: string): Promise<ResolvedMindmap | null> {
    return this.resolveMindmap(id)
  }

  /** 按 id 写导图：版本戳 + 正文双校验在 NoteManager 根级管线完成。 */
  async writeMindmap(id: string, markdown: string, title: string, expectedUpdatedAt: number, expectedMarkdown?: string, force?: boolean): Promise<ConversationMindmap> {
    const resolved = await this.resolveMindmap(id)
    if (!resolved) throw new Error('导图不存在')
    if (resolved.duplicate) throw new Error('导图库中有多份同 id 导图文件，请先清理')
    return this.notes.writeMindmapById(resolved.root, id, markdown, title, expectedUpdatedAt, expectedMarkdown, force)
  }

  /** 按 id 删导图：删文件即删导图。 */
  async deleteMindmap(id: string): Promise<{ conflict?: 'duplicate' }> {
    const resolved = await this.resolveMindmap(id)
    if (!resolved) throw new Error('导图不存在')
    return this.notes.deleteMindmapById(resolved.root, id)
  }

  /** 按 id 改写导图来源（重新绑定/解除绑定）；source 为空即解除绑定。 */
  async setMindmapSource(id: string, source: string): Promise<void> {
    const resolved = await this.resolveMindmap(id)
    if (!resolved) throw new Error('导图不存在')
    if (resolved.duplicate) throw new Error('导图库中有多份同 id 导图文件，请先清理')
    await this.notes.setMindmapSourceById(resolved.root, id, source)
  }

  /**
   * 新建空白导图（不经会话记录）。
   * target 为 'global' 或具体 vault 根路径。
   */
  async createMindmap(target: 'global' | string, seed: { title?: string; source?: string; platform?: string; markdown?: string }): Promise<WorkbenchMindmapIndexEntry> {
    const root = target === 'global' ? this.globalRoot() : target
    return this.notes.createMindmapFile(root, seed)
  }

  /**
   * 聚合库列表：全局库全部 + 指定（默认全部已授权）vault 的 mindmaps 整树。
   * 文档来源失效（指向的文档已不存在）置 stale；会话/无来源永不失效。
   */
  async listLibrary(vaultRoots?: string[]): Promise<{ global: MindmapLibraryEntry[]; vaults: Record<string, MindmapLibraryEntry[]>; unreadable: string[]; overflow: boolean; defaultVaultRoot: string }> {
    const roots = vaultRoots ?? this.vaultRoots()
    const toEntry = async (entry: WorkbenchMindmapIndexEntry, location: 'global' | 'vault', vaultRoot: string | undefined, duplicates: Set<string>): Promise<MindmapLibraryEntry> => {
      const isConversation = /^https?:\/\//.test(entry.source)
      let stale = false
      // 文档来源才检查失效：会话 URL 是全局身份，不存在「文档被删」；
      // vault 库里的相对路径与非 http 全局条目按文档来源处理。
      if (!isConversation && entry.source && vaultRoot) {
        const info = await stat(join(vaultRoot, entry.source)).catch(() => null)
        stale = !info?.isFile()
      }
      return {
        id: entry.id,
        title: entry.title,
        source: entry.source,
        platform: entry.platform,
        updatedAt: entry.updatedAt,
        markdown: entry.markdown,
        location,
        vaultRoot,
        relativePath: entry.fileSync?.relativePath || '',
        stale,
        duplicate: duplicates.has(entry.id)
      }
    }
    const collect = async (root: string, location: 'global' | 'vault', vaultRoot: string | undefined): Promise<{ entries: MindmapLibraryEntry[]; unreadable: string[]; overflow: boolean }> => {
      const { index, scan } = await this.notes.workbenchIndexQueued(root)
      if (scan.overflow) return { entries: [], unreadable: scan.unreadable, overflow: true }
      const counts = new Map<string, number>()
      for (const file of scan.files) counts.set(file.id, (counts.get(file.id) ?? 0) + 1)
      const duplicates = new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id))
      const entries = await Promise.all(index.mindmaps.map(entry => toEntry(entry, location, vaultRoot, duplicates)))
      entries.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
      return { entries, unreadable: scan.unreadable, overflow: false }
    }
    const global = await collect(this.globalRoot(), 'global', this.globalRoot())
    const vaults: Record<string, MindmapLibraryEntry[]> = {}
    const unreadable: string[] = [...global.unreadable]
    let overflow = global.overflow
    for (const root of roots) {
      if (this.isGlobalRoot(root)) continue
      try {
        const vault = await collect(root, 'vault', root)
        vaults[root] = vault.entries
        unreadable.push(...vault.unreadable)
        overflow = overflow || vault.overflow
      } catch {
        vaults[root] = []
      }
    }
    return { global: global.entries, vaults, unreadable, overflow, defaultVaultRoot: this.globalRoot() }
  }
}
