// 编辑器防抖/序列化冲刷回调的多槽注册表。
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 6.1：
// 所有 flusher（Markdown/Source/HTML/Annotation）从全局单槽改为
// Map<key, FlusherFn>，key = `${paneId}::${absPath}`。
//
// 旧调用语义等价于 `legacy-workbench::<activeFile>`：pane store 的
// setXxxFlusher 动作在写入 pane 状态时同步维护本注册表，
// key 永远按「注册时该 pane 的当前活动文件」解析，与旧单槽语义一致。
//
// 用途：跨面板整体冲刷（应用退出、窗口关闭、统一落盘）时，
// 需要遍历全部面板的全部已注册编辑器缓冲，而不是只冲刷某个 pane 的活动文件。

export const LEGACY_FILE_PANE_ID = 'legacy-workbench'

export type MarkdownLikeFlusher = () => void
export type HtmlEditFlusherFn = () => Promise<string>
export interface AnnotationFlushOutcome {
  saved: boolean
  error?: string
}
export type AnnotationFlusherFn = () => Promise<AnnotationFlushOutcome>

export interface RegisteredFlusherEntry {
  kind: 'markdown' | 'source' | 'html' | 'annotation'
  key: string
  paneId: string
  /** `${normalizedRoot}/${relativePath}` 形式的跨面板文档键 */
  docKey: string
  flushMarkdownLike?: MarkdownLikeFlusher
  flushHtml?: HtmlEditFlusherFn
  flushAnnotation?: AnnotationFlusherFn
}

const flusherSlots = new Map<string, RegisteredFlusherEntry>()

export function buildFlusherKey(paneId: string, docKey: string): string {
  return `${paneId}::${docKey}`
}

function upsertEntry(
  paneId: string,
  docKey: string,
  kind: RegisteredFlusherEntry['kind'],
  patch: Partial<RegisteredFlusherEntry>
): void {
  const key = buildFlusherKey(paneId, docKey)
  const prev = flusherSlots.get(key)
  const next: RegisteredFlusherEntry = {
    kind,
    key,
    paneId,
    docKey,
    ...(prev ?? {}),
    ...patch
  }
  // 所有回调槽均为空时视为注销
  if (!next.flushMarkdownLike && !next.flushHtml && !next.flushAnnotation) {
    flusherSlots.delete(key)
    return
  }
  flusherSlots.set(key, next)
}

export function registerMarkdownLikeFlusher(
  paneId: string,
  docKey: string,
  kind: 'markdown' | 'source',
  flusher: MarkdownLikeFlusher | null
): void {
  upsertEntry(paneId, docKey, kind, { flushMarkdownLike: flusher ?? undefined })
}

export function registerHtmlEditFlusher(
  paneId: string,
  docKey: string,
  flusher: HtmlEditFlusherFn | null
): void {
  upsertEntry(paneId, docKey, 'html', { flushHtml: flusher ?? undefined })
}

export function registerAnnotationFlusher(
  paneId: string,
  docKey: string,
  flusher: AnnotationFlusherFn | null
): void {
  upsertEntry(paneId, docKey, 'annotation', { flushAnnotation: flusher ?? undefined })
}

/** 面板销毁时整体摘除其全部槽位，避免泄漏已卸载组件的闭包 */
export function unregisterPaneFlushers(paneId: string): void {
  for (const [key, entry] of flusherSlots) {
    if (entry.paneId === paneId) flusherSlots.delete(key)
  }
}

export function listRegisteredFlushers(): RegisteredFlusherEntry[] {
  return [...flusherSlots.values()]
}

/**
 * 冲刷全部面板的 Markdown/Source 防抖缓冲（同步）。
 * 供应用退出/窗口关闭前调用，等价于对每个 pane 执行 flushActiveEditorSync。
 */
export function flushAllEditorSyncBuffers(): void {
  for (const entry of flusherSlots.values()) {
    if (!entry.flushMarkdownLike) continue
    try {
      entry.flushMarkdownLike()
    } catch {
      // 单个面板冲刷失败不阻断其余面板落盘
    }
  }
}

/**
 * 冲刷全部 HTML 可视化编辑缓冲并返回可序列化 HTML（按 key 映射）。
 * 失败条目记入 errors，不中断其余条目。
 */
export async function flushAllHtmlEditBuffers(): Promise<{
  htmlByKey: Map<string, string>
  errors: Array<{ key: string; error: string }>
}> {
  const htmlByKey = new Map<string, string>()
  const errors: Array<{ key: string; error: string }> = []
  for (const entry of flusherSlots.values()) {
    if (!entry.flushHtml) continue
    try {
      htmlByKey.set(entry.key, await entry.flushHtml())
    } catch (err) {
      errors.push({ key: entry.key, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return { htmlByKey, errors }
}

/**
 * 冲刷全部文档标注对账；任一条目失败即汇总返回 saved:false（首个错误）。
 */
export async function flushAllAnnotationBuffers(): Promise<AnnotationFlushOutcome> {
  for (const entry of flusherSlots.values()) {
    if (!entry.flushAnnotation) continue
    try {
      const result = await entry.flushAnnotation()
      if (!result.saved) return result
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : '标注同步失败' }
    }
  }
  return { saved: true }
}
