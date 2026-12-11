import { session } from 'electron'
import { existsSync } from 'fs'
import { dirname, extname, join } from 'path'
import { hasActiveNativeDownloadContext } from './ImageDownloadService'
import { getBrowserUseService } from './browserUse'
import { getWebviewKind } from '../webviewManager'

/** 为主窗口内的下载解析保存框默认目录；返回 null 表示保持 Electron 默认保存路径。 */
type DefaultDirProvider = (webContents: Electron.WebContents) => string | null
/** 用户在保存框里实际选定目录后的回执（记忆上次选择用）。 */
type ChosenDirRecorder = (dir: string, webContents: Electron.WebContents) => void

let defaultDirProvider: DefaultDirProvider | null = null
let chosenDirRecorder: ChosenDirRecorder | null = null
let registered = false
// 并发下载可能拿到同名建议文件名，先占位，避免多个保存框默认到同一路径。
const reservedPaths = new Set<string>()

const MAX_BASE_NAME = 160
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const reserveKey = (filePath: string): string =>
  process.platform === 'win32' ? filePath.toLowerCase() : filePath

/** 导出共用：BrowserDownloadService 同名文件落盘走同一清洗规则（P1-2） */
export function safeFileName(rawName: string, url: string): string {
  let fromUrl = ''
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || ''
    fromUrl = decodeURIComponent(last)
  } catch {
    // blob:/data: 等无路径 URL 直接忽略
  }

  const leaf = (rawName || fromUrl).split(/[/\\]/).pop()?.trim() || ''
  // eslint-disable-next-line no-control-regex
  const cleaned = leaf.replace(/[<>:"/\\|?*]|[\u0000-\u001F]/g, '_').replace(/[. ]+$/g, '')
  if (!cleaned) return `download-${Date.now()}`

  const ext = extname(cleaned).slice(0, 16)
  const stem = (ext ? cleaned.slice(0, -ext.length) : cleaned).slice(0, MAX_BASE_NAME) || 'download'
  const safeStem = RESERVED_NAME.test(stem) ? `_${stem}` : stem
  return `${safeStem}${ext}`
}

/** 导出共用：BrowserDownloadService 同名自动编号复用同一套占位语义（P1-2） */
export function uniquePath(dir: string, fileName: string): string {
  const available = (candidate: string): boolean =>
    !existsSync(candidate) && !reservedPaths.has(reserveKey(candidate))

  const first = join(dir, fileName)
  if (available(first)) return first

  const ext = extname(fileName)
  const stem = ext ? fileName.slice(0, -ext.length) : fileName
  for (let index = 1; index < 1000; index++) {
    const candidate = join(dir, `${stem} (${index})${ext}`)
    if (available(candidate)) return candidate
  }
  return join(dir, `${stem} (${Date.now()})${ext}`)
}

export function initWorkbenchDownloadService(
  provider: DefaultDirProvider,
  recorder?: ChosenDirRecorder
): void {
  defaultDirProvider = provider
  chosenDirRecorder = recorder ?? null
  if (registered) return
  registered = true

  session.fromPartition('persist:shared').on('will-download', (_event, item, webContents) => {
    try {
      // 只接管 AI 侧 Webview 的下载；主界面自身导出等仍走默认保存框。
      if (!webContents) return
      if (webContents.getType() !== 'webview' && !webContents.hostWebContents) return
      // 浏览器型 webview 的下载由 BrowserDownloadService 接管（P1-2），
      // 本服务仅保留 AI 侧的保存框默认目录。
      if (getWebviewKind(webContents.id) === 'browser') return
      // 生图批量下载由 ImageDownloadService 指定目录，避免两边重复 setSavePath。
      if (hasActiveNativeDownloadContext(webContents.id)) return
      // Agent browser_click 观察窗或受控下载期间跳过默认保存框，由 BrowserUseService 统一拦截/落盘。
      if (getBrowserUseService()?.isDownloadWatchActive(webContents.id)) return

      const defaultDir = defaultDirProvider?.(webContents)
      const suggestedPath =
        defaultDir && existsSync(defaultDir)
          ? uniquePath(defaultDir, safeFileName(item.getFilename(), item.getURL()))
          : null
      if (suggestedPath) {
        // 不调用 setSavePath：保留 Electron 默认保存框，仅把默认目录指向调用方给出的目录。
        item.setSaveDialogOptions({ defaultPath: suggestedPath })
        reservedPaths.add(reserveKey(suggestedPath))
      }
      // 回执监听不能依赖「有默认目录」：首次下载就是靠这次选择建立记忆。
      if (!chosenDirRecorder) return
      item.once('done', (_e, state) => {
        if (suggestedPath) reservedPaths.delete(reserveKey(suggestedPath))
        const finalPath = item.getSavePath()
        // 用户在保存框里改了目录（甚至换了盘）时回执实际目录，供调用方记忆；
        // 取消下载时不回执（savePath 为空，或用户放弃保存）。
        if (finalPath && state !== 'cancelled' && chosenDirRecorder) {
          try {
            chosenDirRecorder(dirname(finalPath), webContents)
          } catch (err) {
            console.warn('[workbench-dl] 记录保存目录失败:', err)
          }
        }
        console.log('[workbench-dl] done file=%s state=%s', finalPath, state)
      })
      if (suggestedPath) {
        console.log(
          '[workbench-dl] save dialog default file=%s url=%s',
          suggestedPath,
          (item.getURL() || '').slice(0, 120)
        )
      }
    } catch (err) {
      console.warn('[workbench-dl] intercept failed:', err)
    }
  })
}
