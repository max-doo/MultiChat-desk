export interface EpubMetadata {
  title: string
  creator: string
  language: string
  publisher: string
  description: string
  identifier: string
  date: string
  rights: string
  subjects: string[]
}

export interface EpubSpineItem {
  index: number
  id: string
  href: string
  mediaType: string
  linear: boolean
  label: string
}

export interface EpubTocItem {
  id: string
  label: string
  href: string
  fragment: string | null
  spineIndex: number
  children: EpubTocItem[]
}

export interface EpubOpenResult {
  sessionToken: string
  mtime: number
  size: number
  version: string
  opfPath: string
  navPath: string | null
  ncxPath: string | null
  encrypted: boolean
  hasFontObfuscation: boolean
  metadata: EpubMetadata
  coverPath: string | null
  coverUrl: string | null
  spine: EpubSpineItem[]
  toc: EpubTocItem[]
  pageProgressionDirection: 'ltr' | 'rtl' | 'default'
}

export interface EpubSearchMatch {
  spineIndex: number
  chapterLabel: string
  href: string
  snippet: string
  matchIndexInChapter: number
}

export interface EpubImageAssetInput {
  entryPath: string
  mediaType: string
  bytes: Uint8Array
}

export interface EpubDraftStageInput {
  sessionToken: string
  chapters?: Array<{ href: string; xhtml: string }>
  addedImages?: EpubImageAssetInput[]
}

export interface EpubTocLabelUpdate {
  href: string
  fragment: string | null
  label: string
}

export interface EpubSavePatch {
  workspaceRoot: string
  relativePath: string
  sessionToken: string
  baseMtime: number
  force?: boolean
  metadata?: Partial<EpubMetadata>
  coverReplacement?: { bytes: Uint8Array; mediaType: string; fileName: string } | null
  chapterUpdates?: Array<{ href: string; xhtml: string }>
  addedImages?: EpubImageAssetInput[]
  tocLabelUpdates?: EpubTocLabelUpdate[]
}

export interface EpubSaveResult {
  written?: boolean
  skipped?: boolean
  conflict?: boolean
  mtime?: number
  size?: number
  diskMtime?: number
  diskSize?: number
  sessionToken?: string
  coverPath?: string | null
  coverUrl?: string | null
  metadata?: EpubMetadata
  toc?: EpubTocItem[]
  spine?: EpubSpineItem[]
}

export type EpubPickImageResult =
  | { canceled: true }
  | {
      canceled: false
      bytes: Uint8Array
      mediaType: string
      fileName: string
      dataUrl: string
    }

export interface EpubReaderSettings {
  fontSize: number
  lineHeight: number
  contentWidth: 'narrow' | 'medium' | 'wide'
  useOriginalStyles: boolean
}

export interface EpubReadingProgress {
  spineIndex: number
  scrollRatio: number
  updatedAt: number
}
