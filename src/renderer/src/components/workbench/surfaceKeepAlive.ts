/**
 * 工作台标签保活——缓存策略与失效（文件切换性能优化 2.7）。
 *
 * 职责边界：本模块只做「哪些文件视图留在视图栈里」的纯计算，
 * 门控 store 的创建/连接生命周期由调用方（WorkbenchEditor）注入与管理。
 * 全部数值常量集中在此——上限调为 0 即整体关闭保活（回退预案）。
 */

/** 隐藏视图保活上限（当前文件不计入）；调为 0 即整体关闭保活 */
export const SURFACE_KEEPALIVE_HIDDEN_LIMIT = 4
/** docx 编辑会话代价最高：隐藏保活最多 2 个 */
export const SURFACE_KEEPALIVE_DOCX_LIMIT = 2
/** 超过该体积的 xlsx 家族文件最多保活 1 个 */
export const SURFACE_KEEPALIVE_LARGE_XLSX_BYTES = 2 * 1024 * 1024
export const SURFACE_KEEPALIVE_LARGE_XLSX_LIMIT = 1
/** 灰度阶段：Markdown 隐藏视图只保活小文档，避免多个富文本内核同时驻留 */
export const SURFACE_KEEPALIVE_MD_BYTES_LIMIT = 256 * 1024
export const SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT = 1
/** 顶层块数超过该值的 Markdown 不保活（灰度阈值；如实测内存可控再放宽） */
export const SURFACE_KEEPALIVE_MD_BLOCK_LIMIT = 1000
/** 超过该体积的 HTML 不保活（常含大图 Base64，避免隐藏 iframe 长期占用解码位图内存） */
export const SURFACE_KEEPALIVE_LARGE_HTML_BYTES = 5 * 1024 * 1024

export interface SurfaceCacheEntry<ApiT> {
  filePath: string
  /** 门控 store 实例；null 表示保活关闭、按旧行为每次重建 */
  api: ApiT | null
}

interface EntryMeta<ApiT> extends SurfaceCacheEntry<ApiT> {
  /** 成为隐藏视图的次序（淘汰 tie-break；活动视图不参与） */
  hiddenOrder: number
}

export interface SurfaceSyncInputs {
  /** 当前应处于活动状态的文件路径（网页标签/新标签页激活时为 null） */
  activeSurfacePath: string | null
  openTabPaths: string[]
  mruTabOrder: string[]
  /** 保活是否启用（仅 legacy 文档工作台；自由工作台文件面板恒 false） */
  keepAliveEnabled: boolean
  /** 读取某隐藏视图的冻结快照（判断 category/size/dirty 用；无快照返回 null） */
  readFrozen: (api: unknown) => {
    activeFileCategory: string | null
    activeFileSize: number | null
    isDirty: boolean
  } | null
  /** 读取某隐藏视图 markdown 内核的顶层块数；无内核（源码模式/非 md）返回 null */
  readMarkdownBlockCount: (api: unknown) => number | null
}

/**
 * 同步视图栈条目。返回的数组中活动文件在对应位置，隐藏项保持插入序。
 * 副作用只有两类：为活动文件创建缺失条目、为应失效/淘汰的条目删除条目——
 * 两者均幂等，可在渲染期执行（条目的销毁清理由 React 卸载承担）。
 */
export function syncSurfaceEntries<ApiT>(
  cache: Map<string, EntryMeta<ApiT>>,
  inputs: SurfaceSyncInputs,
  createApi: (filePath: string) => ApiT
): Array<SurfaceCacheEntry<ApiT>> {
  const { activeSurfacePath, keepAliveEnabled } = inputs
  let hiddenSeq = 0
  for (const entry of cache.values()) {
    hiddenSeq = Math.max(hiddenSeq, entry.hiddenOrder)
  }

  // 活动文件必须有条目：缺失即创建（或保活关闭时的裸条目）
  if (activeSurfacePath && !cache.has(activeSurfacePath)) {
    cache.set(activeSurfacePath, {
      filePath: activeSurfacePath,
      api: keepAliveEnabled ? createApi(activeSurfacePath) : null,
      hiddenOrder: 0
    })
  }

  const openTabSet = new Set(inputs.openTabPaths)
  const hiddenDocx: Array<{ filePath: string; hiddenOrder: number }> = []
  const hiddenMarkdown: Array<{ filePath: string; hiddenOrder: number }> = []
  const hiddenLargeXlsx: Array<{ filePath: string; hiddenOrder: number }> = []
  const hiddenAll: Array<{ filePath: string; hiddenOrder: number }> = []

  for (const [key, entry] of cache) {
    const isActive = key === activeSurfacePath
    const wasHidden = entry.hiddenOrder > 0
    if (isActive) {
      entry.hiddenOrder = 0
      continue
    }
    if (!wasHidden) {
      hiddenSeq += 1
      entry.hiddenOrder = hiddenSeq
    }

    // —— 立即失效：标签关闭/预览替换、隐藏时仍有未落盘改动 ——
    const frozen = entry.api ? inputs.readFrozen(entry.api) : null
    if (!openTabSet.has(key)) {
      cache.delete(key)
      continue
    }
    if (frozen && frozen.isDirty) {
      if (import.meta.env.DEV) {
        console.warn(`[surfaceKeepAlive] 隐藏视图离开时仍处于 dirty（${key}），不保活`)
      }
      cache.delete(key)
      continue
    }
    if (!keepAliveEnabled || !entry.api) {
      cache.delete(key)
      continue
    }

    // —— 类别与体积限制 ——
    const category = frozen?.activeFileCategory ?? null
    const size = frozen?.activeFileSize ?? null
    let eligible = true
    if (category === 'markdown') {
      // 灰度阶段只保活小 Markdown：内核在册时按真实块数，源码模式按文件体积近似。
      // 大文档继续走重建路径，优先控制驻留内存和隐藏编辑器副作用。
      const blocks = inputs.readMarkdownBlockCount(entry.api)
      if ((size ?? 0) > SURFACE_KEEPALIVE_MD_BYTES_LIMIT) eligible = false
      else if (blocks !== null && blocks > SURFACE_KEEPALIVE_MD_BLOCK_LIMIT) eligible = false
    } else if (
      category === 'code' &&
      /\.(html|htm)$/i.test(key) &&
      (size ?? 0) > SURFACE_KEEPALIVE_LARGE_HTML_BYTES
    ) {
      eligible = false
    }
    if (!eligible) {
      cache.delete(key)
      continue
    }

    const meta = { filePath: key, hiddenOrder: entry.hiddenOrder }
    hiddenAll.push(meta)
    if (category === 'markdown') hiddenMarkdown.push(meta)
    if (category === 'document' && /\.docx$/i.test(key)) hiddenDocx.push(meta)
    if (
      category === 'document' &&
      /\.(xlsx|xlsm|xltx)$/i.test(key) &&
      (size ?? 0) > SURFACE_KEEPALIVE_LARGE_XLSX_BYTES
    ) {
      hiddenLargeXlsx.push(meta)
    }
  }

  // —— 淘汰：总量上限按 mruTabOrder（最久未用先出），类别上限按隐藏次序 ——
  const mruRank = new Map(inputs.mruTabOrder.map((path, index) => [path, index]))
  if (hiddenAll.length > SURFACE_KEEPALIVE_HIDDEN_LIMIT) {
    const sorted = [...hiddenAll].sort((a, b) => {
      const rankA = mruRank.get(a.filePath) ?? Number.MAX_SAFE_INTEGER
      const rankB = mruRank.get(b.filePath) ?? Number.MAX_SAFE_INTEGER
      if (rankA !== rankB) return rankB - rankA // rank 越大越久未用
      return a.hiddenOrder - b.hiddenOrder
    })
    for (const victim of sorted.slice(0, hiddenAll.length - SURFACE_KEEPALIVE_HIDDEN_LIMIT)) {
      cache.delete(victim.filePath)
    }
  }
  const dropByCount = (group: Array<{ filePath: string; hiddenOrder: number }>, limit: number): void => {
    if (group.length <= limit) return
    const sorted = [...group].sort((a, b) => a.hiddenOrder - b.hiddenOrder)
    for (const victim of sorted.slice(0, group.length - limit)) {
      cache.delete(victim.filePath)
    }
  }
  dropByCount(hiddenDocx, SURFACE_KEEPALIVE_DOCX_LIMIT)
  dropByCount(hiddenMarkdown, SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT)
  dropByCount(hiddenLargeXlsx, SURFACE_KEEPALIVE_LARGE_XLSX_LIMIT)

  const out: Array<SurfaceCacheEntry<ApiT>> = []
  for (const entry of cache.values()) {
    out.push({ filePath: entry.filePath, api: entry.api })
  }
  return out
}
