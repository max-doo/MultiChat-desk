/**
 * window.desktop 桥装配：genoffice vendored 代码经此访问系统能力。
 *
 * MultiChat 侧能力映射：
 * - 字体度量/别名 → genoffice:* IPC（主进程 font-metrics vendored）
 * - 拼写检查 → Electron session 原生 spellchecker（workbench 渲染进程宿主）
 * - 图片/链接文件拾取 → v1 未接线（no-op，Ribbon 入口需后续接系统对话框）
 * - 文档字节写盘 → 不经桥：保存链在宿主编辑器内直连 officeedit:write
 *
 * vendored 使用点大量为可选链调用，未实现的字段保持 undefined 即优雅降级。
 */
import { setFontMetricsProvider } from '../../../../../vendor/genoffice-docs/font-resolve'
import {
  installSpellEngine,
  spellIsMisspelled as spellIsMisspelledImpl,
  spellSuggestions as spellSuggestionsImpl,
  spellIgnoreWord as spellIgnoreWordImpl,
  spellResetIgnored as spellResetIgnoredImpl,
  spellAddWord as spellAddWordImpl,
  spellLanguages as spellLanguagesImpl,
} from './spell-engine'

interface MetricsPayload {
  success: boolean
  data?: unknown
  error?: string
}

let installed = false

export function installDesktopBridge(): void {
  if (installed) return
  installed = true
  // 拼写引擎后台预热：词典加载完毕前 isMisspelled 保守 false，就绪事件驱动编辑器全量重扫
  installSpellEngine()

  // 字体度量不走桥对象：font-resolve 提供专门的注入缝（test seam 同样是注入点）。
  // 上游 docs:font-metrics 的 per-family 调用形状与 vendored prefetchFaces 一致。
  setFontMetricsProvider(async (family) => {
    try {
      const res = (await window.api.genofficeFontMetrics(family)) as MetricsPayload
      return res.success ? ((res.data ?? null) as never) : null
    } catch {
      return null
    }
  })

  const bridge: Record<string, unknown> = {
    // 声明字体的本地化别名表（genoffice#2449 同款机制：答案落地后文档重新排版）
    fontAliases: async (names: readonly string[]) => {
      try {
        const res = await window.api.genofficeFontAliases([...names])
        return res.success ? (res.data ?? {}) : {}
      } catch {
        return {}
      }
    },
    // 系统区域设置：影响纸张默认与连字符语言；失败回退 navigator.language
    getSystemLocale: async () => {
      try {
        return navigator.language || 'zh-CN'
      } catch {
        return 'zh-CN'
      }
    },
    // UI 语言固定 zh（boot.ts 决策）；订阅立即不触发
    onLanguageChanged: () => undefined,
    // 拼写判定走 nspell 引擎（spell-engine.ts）——Electron/Chromium 原生拼写链
    // 在无系统拼写 API 的 Windows 上完全失效，详见引擎模块头注释
    spellIsMisspelled: (word: string) => {
      try {
        return spellIsMisspelledImpl(word)
      } catch {
        return false
      }
    },
    spellLanguages: async () => ({ active: [], available: [] }),
    spellSetLanguages: () => undefined,
    // 最近文件/标签页概念在 workbench 中不存在
    getRecentFiles: async () => [],
    listDocsTabs: async () => [],
    // 密码加密管线 v1 不参与：loadFile 的 discardStalePasswordIntents 经此安全落地
    docPasswordIntentRevision: async () => 0,
    discardDocPasswordIntents: async () => undefined,
    // 崩溃恢复副本：workbench 的 officeedit:write 已含原子写+备份，此处降级为空操作
    writeRecoveryCopy: async () => undefined,
    // 插图：原生文件对话框拾取图片字节（主进程 genoffice:pick-image）
    pickImage: async () => {
      try {
        const res = (await window.api.genofficePickImage()) as MetricsPayload
        return res.success ? (res.data ?? null) : null
      } catch {
        return null
      }
    },
  }

  // ---- 保存链实例注册表：每个 EditorShell 按文档相对路径注册自己的写盘配置 ----
  // vendor file-actions 的保存管线经 window.desktop.saveDocx 落地；buffer 为上游全套序列化字节，
  // 写盘统一走 officeedit:write（baseMtime 冲突检测 + 原子写 + 备份）。
  const saveInstances = new Map<string, SaveBridgeInstance>()

  // vendor 返回形状：{ ok, path?, error?, reason?, dataUrl? }（见 file-actions save 管线）
  bridge.saveDocx = async (savedPath: string, buffer: ArrayBuffer, _auto: boolean) => {
    const inst = saveInstances.get(savedPath)
    if (!inst) return { ok: false, error: 'no registered editor for this path' }
    const bytes = new Uint8Array(buffer)
    // 保存验证链：写盘前重解析校验输出——结构性坏档在落盘前拦截
    try {
      const { parseDocxOffThread } = await import('../../../../../vendor/genoffice-docs/parse-off-thread')
      const reparsed = await parseDocxOffThread(bytes)
      if (!reparsed || !Array.isArray(reparsed.blocks) || reparsed.blocks.length === 0) {
        return { ok: false, error: '输出未能通过重解析校验' }
      }
    } catch (err) {
      return { ok: false, error: `输出重解析失败：${err instanceof Error ? err.message : String(err)}` }
    }
    const force = inst.forceNextWrite
    inst.forceNextWrite = false
    try {
      const res = await window.api.officeEditWrite({
        workspaceRoot: inst.workspaceRoot,
        relativePath: savedPath,
        bytes,
        baseMtime: inst.baseMtime,
        force,
      })
      if (!res.success || !res.data) {
        inst.report({ kind: 'error', error: res.error ?? 'unknown' })
        return { ok: false, error: res.error ?? 'write failed' }
      }
      const data = res.data
      if ('conflict' in data && data.conflict) {
        inst.report({ kind: 'conflict', diskMtime: data.diskMtime, diskSize: data.diskSize })
        // upstream 对外部修改只静默失败：宿主冲突弹窗接管
        return { ok: false, error: 'external-modified', reason: 'external-modified' }
      }
      if ('written' in data && data.written) {
        inst.baseMtime = data.mtime
        inst.report({ kind: 'written', mtime: data.mtime, skipped: data.skipped === true })
        return { ok: true, path: savedPath }
      }
      inst.report({ kind: 'error', error: 'unexpected write result' })
      return { ok: false, error: 'unexpected write result' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      inst.report({ kind: 'error', error: message })
      return { ok: false, error: message }
    }
  }

  // ---- 打印/导出链：vendor file-actions 的打印导出全部经此落地 ----
  const api = () => window.api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const enumeratePrinters = async () => {
    try {
      const res = (await api().genofficePrinters?.()) as MetricsPayload | undefined
      return res?.success ? (res.data ?? []) : []
    } catch {
      return []
    }
  }
  Object.assign(bridge, {
    printers: enumeratePrinters,
    // PrintDialog 走上游命名 listPrinters：同一实现的双名兼容（vendor 两处命名并存）
    listPrinters: enumeratePrinters,
    print: async (scale?: number, job?: unknown, paper?: unknown) => {
      try {
        const res = (await api().genofficePrint?.(scale, job, paper)) as never
        return res ?? { ok: false, error: 'print ipc unavailable' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    printPdfBuffer: async (pageWidthTwips: number, pageHeightTwips: number, scale?: number, links?: unknown) => {
      try {
        const res = (await api().genofficePrintPdfBuffer?.(pageWidthTwips, pageHeightTwips, scale, links)) as never
        return res ?? { ok: false, error: 'print ipc unavailable' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    exportPdf: async (defaultName: string, w: number, h: number, outPath?: string, scale?: number, links?: unknown) => {
      try {
        return (await api().genofficeExportPdf?.(defaultName, w, h, outPath, scale, links)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    exportHtml: async (defaultName: string, html: string, outPath?: string) => {
      try {
        return (await api().genofficeExportHtml?.(defaultName, html, outPath)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    exportMarkdown: async (defaultName: string, markdown: string, images: unknown, outPath?: string) => {
      try {
        return (await api().genofficeExportMarkdown?.(defaultName, markdown, images, outPath)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    pickExportImagesTarget: async () => {
      try {
        return (await api().genofficePickExportImagesTarget?.()) as never
      } catch {
        return null
      }
    },
    takeExportPdf: async (pdfPath: string) => {
      try {
        return (await api().genofficeTakeExportPdf?.(pdfPath)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    // 导出 PDF 管线末端：pdf-lib 合并分页 buffer + 内部链接重写 + 保存对话框
    saveMergedPdf: async (fileName: string, parts: string[], outPath?: string, links?: unknown) => {
      try {
        return (await api().genofficeSaveMergedPdf?.(fileName, parts, outPath, links)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    // 样式管理器：对照文档读取（IPC 返回 base64，上游契约是 dataUrl——在此转换）
    organizerOpen: async () => {
      try {
        const res = (await api().genofficeOrganizerOpen?.()) as
          | { success: boolean; data?: { name: string; path: string; base64?: string; needsPassword?: boolean } | null; error?: string }
          | undefined
        if (!res?.success || !res.data) return null
        if ('needsPassword' in res.data && res.data.needsPassword) return { needsPassword: true }
        if (!res.data.base64) return null
        return {
          name: res.data.name,
          path: res.data.path,
          dataUrl: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${res.data.base64}`,
        }
      } catch {
        return null
      }
    },
    organizerSave: async (filePath: string, data: ArrayBuffer) => {
      try {
        return (await api().genofficeOrganizerSave?.(filePath, new Uint8Array(data))) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    writeExportImage: async (dir: string, fileName: string, pngBase64: string) => {
      try {
        return (await api().genofficeWriteExportImage?.(dir, fileName, pngBase64)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    // 保存模板属 genoffice 应用语义（模板库），workbench 无此概念——死端但可诊断
    saveTemplate: async () => ({ ok: false, error: '模板库在 workbench 中不可用' }),
    // ---- 邮件合并 ----
    pickMergeDataSource: async () => {
      try {
        return (await api().genofficeMergeDataSource?.()) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    writeMergeOutput: async (request: unknown) => {
      try {
        return (await api().genofficeMergeOutput?.(request)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    // ---- 拼写支持（会话 spellchecker + 内存忽略表）----
    spellIgnoreWord: (word: string) => {
      try {
        spellIgnoreWordImpl(word)
      } catch {
        /* 引擎失败静默 */
      }
      return Promise.resolve()
    },
    spellResetIgnored: async () => {
      try {
        spellResetIgnoredImpl()
      } catch {
        // 忽略表复位失败不阻断本地 forgetIgnoredWords 链路
      }
    },
    spellAddWord: (word: string) => {
      try {
        spellAddWordImpl(word)
      } catch {
        /* 同上 */
      }
      return Promise.resolve()
    },
    spellLanguages: async () => {
      // 诚实报告：当前仅英文词典随包分发（nspell）
      return spellLanguagesImpl()
    },
    spellSetLanguages: () => {
      // 单词典实现：语言切换暂无第二语言可切
    },
    spellSuggestions: (word: string) => {
      try {
        return spellSuggestionsImpl(word)
      } catch {
        return []
      }
    },
    // ---- 文件拾取（主题/链接/插入文件）----
    pickTheme: async () => {
      try {
        const res = (await api().genofficePickTheme?.()) as MetricsPayload | undefined
        return res?.success ? (res.data ?? null) : null
      } catch {
        return null
      }
    },
    saveTheme: async (defaultName: string, xml: string) => {
      try {
        return (await api().genofficeSaveTheme?.(defaultName, xml)) as never
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    // 主题库列表/删除：vendored saved-themes.ts 为非可选链调用，缺了会直接抛
    listThemes: async () => {
      try {
        const res = (await api().genofficeListThemes?.()) as MetricsPayload | undefined
        return res?.success && Array.isArray(res.data) ? (res.data as never) : []
      } catch {
        return []
      }
    },
    deleteTheme: async (name: string) => {
      try {
        const res = (await api().genofficeDeleteTheme?.(name)) as MetricsPayload | undefined
        return Boolean(res?.success && res.data)
      } catch {
        return false
      }
    },
    pickDocx: async () => {
      try {
        const res = (await api().genofficePickDocx?.()) as MetricsPayload | undefined
        return res?.success ? (res.data ?? null) : null
      } catch {
        return null
      }
    },
    pickLinkFile: async () => {
      try {
        const res = (await api().genofficePickLinkFile?.()) as MetricsPayload | undefined
        return res?.success ? (res.data ?? null) : null
      } catch {
        return null
      }
    },
    readLinkSource: async (path: string) => {
      try {
        return (await api().genofficeReadFileBytes?.(path)) as never
      } catch {
        return null
      }
    },
    saveImageAs: async (src: string) => {
      try {
        await api().genofficeSaveImageAs?.(src)
      } catch {
        // 用户取消或写盘失败：右键菜单链路无状态上报，静默
      }
    },
    // 图片复制到剪贴板：必须主进程原生剪贴板写双格式（image+html 带尺寸/对齐元信息），
    // navigator.clipboard 写不出 html flavor，粘贴回来会丢版式
    copyImageToClipboard: async (dataUrl: string, meta: string) => {
      try {
        const res = (await api().genofficeCopyImageToClipboard?.(dataUrl, meta)) as MetricsPayload | undefined
        return Boolean(res?.success && res.data)
      } catch {
        return false
      }
    },
    // 比较/合并结果文档：上游开在独立 tab；workbench 模型里落为 workspace 根目录的
    // 真实文件并打开——用户可见、可改名、可删除，文档树自然收录（对比 Word 的
    // "比较结果"新文档语义：一份不带保存位置的副本）
    openResultTab: async (data: Uint8Array) => {
      try {
        const storeMod = await import('../../../../store/workbenchStore')
        const store = storeMod.useWorkbenchStore.getState()
        const root = store.workspacePath
        if (!root) return
        const stem = '比较结果'
        // 避让命名：比较结果.docx、比较结果 2.docx……同名现存时 officeedit 冲突检测
        // （baseMtime 0 与现存文件 mtime 必漂移）自然充当存在性探测
        for (let serial = 0; serial <= 99; serial++) {
          const candidate = serial === 0 ? `${stem}.docx` : `${stem} ${serial + 1}.docx`
          const res = (await window.api.officeEditWrite({
            workspaceRoot: root,
            relativePath: candidate,
            bytes: data instanceof Uint8Array ? data : new Uint8Array(data),
            baseMtime: 0,
            force: false,
          })) as { success: boolean; data?: { written?: boolean; conflict?: boolean; mtime?: number }; error?: string }
          if (res.success && res.data && 'written' in res.data && res.data.written) {
            await storeMod.useWorkbenchStore.getState().openFile(candidate, { forcePermanent: true })
            return
          }
          // 冲突 = 文件已存在：换下一个序号
          if (res.success && res.data && 'conflict' in res.data && res.data.conflict) continue
          return
        }
      } catch {
        // 失败静默：上游该路径同样无错误 UI，status 行已由调用方写明
      }
    },
    // 系统区域（纸张默认/连字符语言）：覆盖早期 navigator.language 回退，与上游一致
    getSystemLocale: async () => {
      try {
        const res = (await api().genofficeSystemLocale?.()) as MetricsPayload | undefined
        if (res?.success && typeof res.data === 'string') return res.data
      } catch {
        // fall through
      }
      return navigator.language || 'zh-CN'
    },
    // 链接编辑对话框「打开源」：Word 域链接指向的本地文件用系统默认应用打开。
    // 文档上下文从 workbench store 现取（activeFilePath 即当前编辑文档的相对路径）——
    // 链接对话框只在编辑会话内可达，该取值总是指向正确文档。
    openLinkSource: async (source: string) => {
      try {
        const storeMod = await import('../../../../store/workbenchStore')
        const store = storeMod.useWorkbenchStore.getState()
        const workspaceRoot = store.workspacePath
        const relativePath = store.activeFilePath
        if (!workspaceRoot || !relativePath) return false
        const res = (await api().genofficeOpenLinkSource?.({ source, workspaceRoot, relativePath })) as MetricsPayload | undefined
        return Boolean(res?.success && res.data)
      } catch {
        return false
      }
    },
  })

  // ---- Save As / 另存副本：workbench 文档身份固定于当前文件，上游对话框语义不引入。
  // 正常保存不可达（filePath 恒非空，走 saveDocx）；这里只兜住「打开失败回退的
  // 无路径空白文档」一角——返回诚实错误让上游 toast 呈现，而不是 TypeError 静默吞掉。
  // 文案按唯一可达场景写实：该文档没有可写回的磁盘文件（原件打不开），保存必然失败
  const saveCopyRefused = '无法保存：原文档无法打开，编辑内容没有可写回的文件'
  Object.assign(bridge, {
    saveDocxAs: async () => ({ ok: false, error: saveCopyRefused }),
    saveDocxNew: async () => ({ ok: false, error: saveCopyRefused }),
    // MCP 驱动的 explicitTarget 路径宿主无任何调用方，同样兜底防 TypeError
    saveDocxTo: async () => ({ ok: false, error: saveCopyRefused }),
  })

  // ---- 原生菜单/窗口模型在 workbench 不存在：事件订阅为惰性空实现，窗口操作为合理降级 ----
  const inertOff = () => undefined
  Object.assign(bridge, {
    onMenuCommand: () => inertOff,
    onPastePlain: () => inertOff,
    armContextMenu: () => undefined,
    // 粘贴链接（Paste link）依赖主进程级的跨文档剪贴板令牌交换，宿主不引入：
    // 提供空实现使粘贴链路安静退化为"无链接来源"，其余粘贴路径不受影响。
    offerLinkSource: () => undefined,
    onLinkSourceMark: () => inertOff,
    claimLinkSource: async () => null,
    onContextMenuRequest: () => inertOff,
    onViewImage: () => inertOff,
    onRenamedDocx: () => inertOff,
    onOpenDocx: () => inertOff,
    onCloseCheck: () => inertOff,
    onCloseSaveRequest: () => inertOff,
    confirmDocumentReplace: async () => true,
    reportCommandState: () => undefined,
    detachedWindowCount: async () => 0,
    onDetachedWindowsChanged: () => inertOff,
    arrangeAllWindows: () => undefined,
    gatherWindows: () => undefined,
    openNewTab: () => undefined,
    focusDocsTab: () => undefined,
  })

  // ---- 保存桥实例注册（供 EditorShell 生命周期使用）----
  bridgeRegister.save = (path: string, inst: SaveBridgeInstance) => {
    saveInstances.set(path, inst)
    return () => {
      if (saveInstances.get(path) === inst) saveInstances.delete(path)
    }
  }

  // 注意：vendor 侧 window-desktop.d.ts 声明 desktop 为 any；此处不写全局类型，
  // 以免把 vendor 树拉进宿主类型检查时降级其宽松性（vendor 由 tsconfig.vendor-docs.json 独立检查）。
  const w = window as unknown as { desktop?: Record<string, unknown> }
  w.desktop = { ...(w.desktop ?? {}), ...bridge }
}

export interface SaveBridgeInstance {
  workspaceRoot: string
  /** 可变：每次写盘成功后刷新磁盘指纹基线 */
  baseMtime: number
  /** 宿主"保留我的修改"裁决：下一次写盘跳过 mtime 检测 */
  forceNextWrite: boolean
  /** 写盘结果回流（written/conflict/error） */
  report: (event: SaveBridgeReport) => void
}

export type SaveBridgeReport =
  | { kind: 'written'; mtime: number; skipped: boolean }
  | { kind: 'conflict'; diskMtime: number; diskSize: number }
  | { kind: 'error'; error: string }

interface SaveBridgeRegistry {
  save?: (path: string, inst: SaveBridgeInstance) => () => void
}

const bridgeRegister: SaveBridgeRegistry = {}

/** EditorShell 挂载时注册自己的保存配置；返回注销函数 */
export function registerSaveBridge(path: string, inst: SaveBridgeInstance): () => void {
  installDesktopBridge()
  return bridgeRegister.save?.(path, inst) ?? (() => undefined)
}
