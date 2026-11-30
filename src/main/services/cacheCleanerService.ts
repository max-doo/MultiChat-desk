/**
 * 网页缓存清理：只清可再生的 Chromium 缓存，保留登录态。
 *
 * 登录态的真正存放地是 Network（Cookies）、Local Storage、IndexedDB（部分平台的 token），
 * 一概不碰。清理范围：
 * - session.clearCache()：网络缓存（Cache 目录，通常最大头）
 * - session.clearCodeCaches({ urls: [] })：JS 字节码缓存（Code Cache，空数组=全部）
 * - session.clearStorageData({ storages: ['cachestorage'] })：Service Worker 的 CacheStorage
 * 覆盖默认 session（应用自身窗口）与 persist:shared（全部 AI 平台 webview）两套。
 * 手动删除磁盘文件在运行中有损坏风险，因此一律走 session API，不做文件级清理。
 */
import { app, session } from 'electron'
import { readdir, stat } from 'fs/promises'
import { join } from 'path'

/** 统计口径内的缓存目录名（userData 顶层与 Partitions/shared 内）。 */
const CACHE_DIR_NAMES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Service Worker'])

export interface CacheStats {
  /** 缓存占用字节数（统计口径见 CACHE_DIR_NAMES） */
  bytes: number
}

async function dirSize(root: string): Promise<number> {
  let total = 0
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = join(root, entry.name)
    try {
      if (entry.isDirectory()) {
        total += await dirSize(full)
      } else if (entry.isFile()) {
        total += (await stat(full)).size
      }
    } catch {
      // 占用中的文件读不到就跳过，统计口径允许近似
    }
  }
  return total
}

async function measureCacheRoots(): Promise<number> {
  const userData = app.getPath('userData')
  let total = 0
  let topEntries
  try {
    topEntries = await readdir(userData, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of topEntries) {
    if (!entry.isDirectory() || !CACHE_DIR_NAMES.has(entry.name)) continue
    total += await dirSize(join(userData, entry.name))
  }
  // 共享分区（全部 AI 平台 webview）的缓存
  const sharedRoot = join(userData, 'Partitions', 'shared')
  let sharedEntries: import('fs').Dirent[] = []
  try {
    sharedEntries = await readdir(sharedRoot, { withFileTypes: true })
  } catch {
    // 分区目录不存在时按空处理
  }
  for (const entry of sharedEntries) {
    if (!entry.isDirectory() || !CACHE_DIR_NAMES.has(entry.name)) continue
    total += await dirSize(join(sharedRoot, entry.name))
  }
  return total
}

export async function getCacheStats(): Promise<CacheStats> {
  return { bytes: await measureCacheRoots() }
}

export interface CacheClearResult {
  /** 清理后再次测量的剩余缓存字节数 */
  remainingBytes: number
  /** 清理前后测量差值（近似释放量；运行中的浏览器会立即重建少量缓存） */
  freedBytes: number
}

async function clearSessionCaches(target: Electron.Session): Promise<void> {
  await target.clearCache()
  await target.clearCodeCaches({ urls: [] })
  await target.clearStorageData({ storages: ['cachestorage'] })
}

export async function clearWebviewCaches(): Promise<CacheClearResult> {
  const before = await measureCacheRoots()
  await clearSessionCaches(session.defaultSession)
  await clearSessionCaches(session.fromPartition('persist:shared'))
  // 清完后 Chromium 落盘有少许延迟，稍等再测量让数字更接近真实释放量
  await new Promise((resolve) => setTimeout(resolve, 800))
  const remainingBytes = await measureCacheRoots()
  return {
    remainingBytes,
    freedBytes: Math.max(0, before - remainingBytes)
  }
}
