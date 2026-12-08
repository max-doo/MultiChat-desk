import { clipboard, ClipboardItem, nativeImage } from 'electron'

/**
 * Electron 45 将主进程 `clipboard` 切换为 W3C 异步模型（`readText`/`writeText` 返回 Promise，
 * `read`/`write` 读写 `ClipboardItem[]`，旧 `readHTML`/`readImage`/`writeImage` 已移除）。
 * 统一经此模块兼容文本、HTML 与位图读写，避免各域文件散落 Blob/ClipboardItem 样板代码。
 */

export function readClipboardText(): Promise<string> {
  return clipboard.readText()
}

export function writeClipboardText(text: string): Promise<void> {
  return clipboard.writeText(text)
}

export function clearClipboard(): void {
  clipboard.clear()
}

export async function readClipboardHTML(): Promise<string> {
  try {
    const items = await clipboard.read()
    for (const item of items) {
      if (!item.types.includes('text/html')) continue
      const blob = await item.getType('text/html')
      return await blob.text()
    }
  } catch {
    // 剪贴板为空或当前内容不含 HTML 时降级为空串
  }
  return ''
}

export async function readClipboardImage(): Promise<Electron.NativeImage> {
  try {
    const items = await clipboard.read()
    for (const item of items) {
      const mimeType = item.types.includes('image/png')
        ? 'image/png'
        : item.types.find((t) => t.startsWith('image/'))
      if (!mimeType) continue
      const blob = await item.getType(mimeType)
      if (!(blob instanceof Blob)) continue
      const buf = Buffer.from(await blob.arrayBuffer())
      return nativeImage.createFromBuffer(buf)
    }
  } catch {
    // 读取失败时按空图处理，由调用方提示剪贴板无图片
  }
  return nativeImage.createEmpty()
}

export async function writeClipboardImage(image: Electron.NativeImage): Promise<void> {
  if (image.isEmpty()) return
  const png = image.toPNG()
  await clipboard.write([
    new ClipboardItem({
      'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' })
    })
  ])
}

export async function writeClipboardData(data: {
  text?: string
  html?: string
  image?: Electron.NativeImage
}): Promise<void> {
  const entries: Record<string, Blob | string> = {}
  if (typeof data.text === 'string') {
    entries['text/plain'] = new Blob([data.text], { type: 'text/plain' })
  }
  if (typeof data.html === 'string') {
    entries['text/html'] = new Blob([data.html], { type: 'text/html' })
  }
  if (data.image && !data.image.isEmpty()) {
    entries['image/png'] = new Blob([new Uint8Array(data.image.toPNG())], { type: 'image/png' })
  }
  if (Object.keys(entries).length > 0) {
    await clipboard.write([new ClipboardItem(entries)])
  }
}
