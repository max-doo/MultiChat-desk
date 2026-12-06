// 浏览器标签快照的共享纯函数变换（编辑区网页标签与侧边浏览器槽位共用）
//
// 归并自 kbBrowserSlotStore 适配层的逐条语义注释（对齐 freeWorkbenchStore.web* 通道）：
// 显式导航弃休眠快照；跨 host 导航或重定向重置缩放与图标；回到起始页同步清空
// 标题与图标（起始页无实体 webview，元数据回流通道无人覆写，不清则残留旧名称）。
// 全部纯函数：无变化返回原对象，方便调用方用引用相等判断是否写状态。
import type { KbBrowserTabSnapshot } from '../../store/workbenchStore'
import { hostOfUrl } from '../../../../shared/utils/webZoom'

/** 导航到目标网址（trim 由调用方保证或在此执行均可，函数内部再兜底一次） */
export function navigateSnapshot(tab: KbBrowserTabSnapshot, url: string): KbBrowserTabSnapshot {
  const trimmed = url.trim()
  const sameUrl = tab.url === trimmed
  if (sameUrl && !tab.isHibernated) return tab
  const hostChanged = trimmed.length > 0 && hostOfUrl(trimmed) !== hostOfUrl(tab.url)
  const isResetToStart = trimmed.length === 0
  return {
    ...tab,
    url: trimmed,
    isHibernated: false,
    hibernatedSnapshot: null,
    ...(isResetToStart ? { title: '', favicon: undefined } : {}),
    ...(hostChanged ? { zoomFactor: 1, favicon: undefined } : {})
  }
}

/** 页面元数据回流（did-navigate/title 更新）：重定向落定跨 host 同样重置缩放与图标 */
export function applySnapshotMeta(
  tab: KbBrowserTabSnapshot,
  meta: { url?: string; title?: string; favicon?: string | null }
): KbBrowserTabSnapshot {
  const nextUrl = typeof meta.url === 'string' ? meta.url : tab.url
  const title = typeof meta.title === 'string' ? meta.title : tab.title
  const favicon =
    meta.favicon === null
      ? undefined
      : typeof meta.favicon === 'string'
        ? meta.favicon
        : tab.favicon
  const hostChanged =
    typeof meta.url === 'string' && meta.url !== tab.url && hostOfUrl(meta.url) !== hostOfUrl(tab.url)
  const nextFavicon = hostChanged ? undefined : favicon
  if (nextUrl === tab.url && title === tab.title && nextFavicon === tab.favicon && !hostChanged) {
    return tab
  }
  return {
    ...tab,
    url: nextUrl,
    title,
    favicon: nextFavicon,
    ...(hostChanged ? { zoomFactor: 1 } : {})
  }
}

/** 缩放倍率写入 */
export function applySnapshotZoom(tab: KbBrowserTabSnapshot, zoomFactor: number): KbBrowserTabSnapshot {
  if ((tab.zoomFactor ?? 1) === zoomFactor) return tab
  return { ...tab, zoomFactor }
}

/** 休眠状态与快照写入（snapshot 缺省表示沿用既有值） */
export function applySnapshotHibernation(
  tab: KbBrowserTabSnapshot,
  hibernated: boolean,
  snapshot?: { url: string; scrollY?: number } | null
): KbBrowserTabSnapshot {
  const nextSnapshot = snapshot === undefined ? (tab.hibernatedSnapshot ?? null) : snapshot
  if (tab.isHibernated === hibernated && tab.hibernatedSnapshot === nextSnapshot) return tab
  return { ...tab, isHibernated: hibernated, hibernatedSnapshot: nextSnapshot }
}
