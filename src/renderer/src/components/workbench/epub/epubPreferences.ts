import type { EpubReaderSettings, EpubReadingProgress } from '../../../../../shared/types/epub'

const SETTINGS_KEY = 'multideck:epub-reader-settings'
const PROGRESS_KEY = 'multideck:epub-reading-progress'
const MAX_PROGRESS_RECORDS = 100

export const DEFAULT_EPUB_READER_SETTINGS: EpubReaderSettings = {
  fontSize: 17,
  lineHeight: 1.75,
  contentWidth: 'medium',
  useOriginalStyles: false
}

export function loadEpubReaderSettings(): EpubReaderSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_EPUB_READER_SETTINGS
    const parsed = JSON.parse(raw) as Partial<EpubReaderSettings>
    const fontSize =
      typeof parsed.fontSize === 'number' && parsed.fontSize >= 14 && parsed.fontSize <= 26
        ? parsed.fontSize
        : DEFAULT_EPUB_READER_SETTINGS.fontSize
    const lineHeight =
      typeof parsed.lineHeight === 'number' && parsed.lineHeight >= 1.4 && parsed.lineHeight <= 2.2
        ? parsed.lineHeight
        : DEFAULT_EPUB_READER_SETTINGS.lineHeight
    const contentWidth =
      parsed.contentWidth === 'narrow' || parsed.contentWidth === 'medium' || parsed.contentWidth === 'wide'
        ? parsed.contentWidth
        : DEFAULT_EPUB_READER_SETTINGS.contentWidth
    return {
      fontSize,
      lineHeight,
      contentWidth,
      useOriginalStyles: parsed.useOriginalStyles === true
    }
  } catch {
    return DEFAULT_EPUB_READER_SETTINGS
  }
}

export function saveEpubReaderSettings(settings: EpubReaderSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // 忽略存储配额错误
  }
}

function progressStorageKey(workspacePath: string, relativePath: string): string {
  const ws = workspacePath.replace(/\\/g, '/').toLowerCase()
  const rel = relativePath.replace(/\\/g, '/').toLowerCase()
  return `${ws}::${rel}`
}

export function loadEpubReadingProgress(
  workspacePath: string,
  relativePath: string
): EpubReadingProgress | null {
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, EpubReadingProgress>
    const hit = map[progressStorageKey(workspacePath, relativePath)]
    if (!hit || typeof hit.spineIndex !== 'number') return null
    return {
      spineIndex: Math.max(0, Math.floor(hit.spineIndex)),
      scrollRatio: typeof hit.scrollRatio === 'number' ? Math.min(1, Math.max(0, hit.scrollRatio)) : 0,
      updatedAt: typeof hit.updatedAt === 'number' ? hit.updatedAt : Date.now()
    }
  } catch {
    return null
  }
}

export function saveEpubReadingProgress(
  workspacePath: string,
  relativePath: string,
  progress: EpubReadingProgress
): void {
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY)
    const map: Record<string, EpubReadingProgress> = raw ? (JSON.parse(raw) as Record<string, EpubReadingProgress>) : {}
    map[progressStorageKey(workspacePath, relativePath)] = progress
    const entries = Object.entries(map)
    if (entries.length > MAX_PROGRESS_RECORDS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      const trimmed = Object.fromEntries(entries.slice(0, MAX_PROGRESS_RECORDS))
      window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(trimmed))
      return
    }
    window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(map))
  } catch {
    // 忽略存储配额错误
  }
}
