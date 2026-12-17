/**
 * 数据备份与跨机迁移契约。
 *
 * 归档格式、合并语义与路径盘点见 docs/design/data-backup-migration-plan.md；
 * 本文件只承载 preload / main / renderer 三方共用的类型与单一白名单常量表，
 * 导出、预览、恢复三处必须共用同一份白名单，禁止各自维护。
 */

/**
 * electron-store 可迁移配置键白名单（逐键覆盖恢复）。
 * 排除机器/路径相关键（工作区路径、窗口尺寸、会话指针等），见方案「配置键白名单」节。
 */
export const BACKUP_CONFIG_WHITELIST = [
  // 主界面
  'appearanceTheme',
  'appearanceGradientEnabled',
  'displayMode',
  'models',
  'productMode',
  'productModeConfig',
  'productModeConfigVersion',
  'taskAssignmentSlots',
  'taskAssignmentDisplayMode',
  'debateSlots',
  'multiAiSlots',
  'multiAiDisplayMode',
  'quickModelId',
  'quickSidebarModelId',
  'quickSidebarWidth',
  'mindmapPlatformId',
  'apiConfig',
  // 自由工作台
  'freeWorkbenchPresets',
  'freeWorkbenchActivePresetId',
  'freeWorkbenchLive',
  'freeWorkbenchDeletedBuiltinPresetIds',
  'freeWorkbenchWebSearchEngine',
  // 工作台外观
  'workbench_contentWidth',
  'workbench_editorMode',
  'workbench_fileSort',
  'workbench_isAiSidebar2Open',
  'workbench_isLeftCollapsed',
  'workbench_isRightCollapsed',
  'workbench_leftPaneWidth',
  'workbench_rightPaneWidth',
  'workbench_rightPane',
  'workbench_sidebarModelId',
  'workbench_sidebar2ModelId',
  'workbench_markdownBgTheme',
  'workbench_docxBgTheme',
  'workbench_pptxBgTheme',
  'workbench_pdfBgTheme',
  'workbench_readerThemeAutoVersion',
  'workbench_imageBackgroundTheme',
  // Agent 偏好
  'agent_active_model',
  'agent_active_provider',
  'agent_permission_mode',
  'agent_thinking_level',
  'agent_extra_skill_dirs',
  // 系统
  'selectors',
  'selectionToolbarEnabled'
] as const

export type BackupConfigKey = (typeof BACKUP_CONFIG_WHITELIST)[number]

/** apiConfig 里允许迁移的子键；剥离后仅含无凭据、无机器状态的部分。 */
export const BACKUP_API_CONFIG_KEYS = ['systemPrompt', 'lastWebviewSummaryPlatform', 'taskSplitPlatform'] as const

export const BACKUP_FORMAT_VERSION = 1
export const BACKUP_FILE_EXTENSION = 'multideck-backup'

export interface BackupManifestEntry {
  sha256: string
  size: number
}

export interface BackupManifest {
  formatVersion: number
  app: 'MultiDeck'
  exportedAt: string
  appVersion: string
  /** 归档相对路径（POSIX）→ 内容指纹 */
  files: Record<string, BackupManifestEntry>
}

/** 资产分组（预览与恢复开关按组粒度）。 */
export type BackupAssetGroup =
  | 'history'
  | 'notes'
  | 'prompts'
  | 'vault'
  | 'agentSessions'
  | 'agentTasks'
  | 'agentFiles'
  | 'agentSettings'
  | 'config'

export interface BackupGroupCounts {
  added: number
  unchanged: number
  conflicts: number
}

export interface BackupPreview {
  file: string
  manifest: {
    exportedAt: string
    appVersion: string
    entryCount: number
    totalBytes: number
  }
  groups: Record<BackupAssetGroup, BackupGroupCounts>
  /** 将覆盖的配置键数量（语义是恢复为备份值，不做键级冲突交互）。 */
  configKeys: number
  /** 会话目录单元数（jsonl + file-changes 作为整体计数）。 */
  sessionUnits: { total: number }
}

/** 恢复执行选项：覆盖类开关按组勾选。 */
export interface BackupRestoreOptions {
  /** 以备份覆盖同 ID 冲突的历史与笔记（默认保留本机）。 */
  overwriteRecords?: boolean
  /** 知识库普通文件冲突时以备份覆盖（默认保留双方改名副本）。 */
  overwriteVault?: boolean
  /** Agent 会话目录单元冲突时以备份覆盖。 */
  overwriteAgentSessions?: boolean
  /** Agent 任务/产出文件冲突时以备份覆盖。 */
  overwriteAgentFiles?: boolean
  /** Agent settings/skills 冲突时以备份覆盖。 */
  overwriteAgentSettings?: boolean
  /** 恢复前备份：true 备份将被覆盖的文件与配置；false 用户明确跳过。 */
  preRestoreBackup: boolean
}

export interface BackupRestoreResult {
  /** 各组实际落盘计数。 */
  groups: Partial<Record<BackupAssetGroup, BackupGroupCounts>>
  /** 覆盖的配置键数。 */
  configKeysWritten: number
  /** 保留双方的改名副本（vault 相对路径）。 */
  renamedCopies: string[]
  /** 批注合并超过单文件上限、降级保留本机的文件（vault 相对路径）。 */
  annotationFallbacks: string[]
  /** 恢复前备份位置；用户跳过则为 null。 */
  preRestoreBackupPath: string | null
  /** 发生部分失败（如个别文件无法写入）时的逐条说明。 */
  warnings: string[]
}

export interface BackupExportResult {
  filePath: string
  entryCount: number
  totalBytes: number
}
