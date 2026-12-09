// 浏览器面板站点权限共享契约（docs/workbench/browser-chrome-parity-dev-plan.md P1-1）
// 数据由主进程 BrowserSitePermissionService 持久化（browser-site-permissions.json），
// 按「源 origin + 权限」记忆用户决定；AI 平台面板不经本通道（保持默认全部允许）。

/** 需要询问用户的权限类型；其余权限主进程直接放行/拒绝，不产生记录 */
export type BrowserSitePermission =
  | 'media'
  | 'geolocation'
  | 'notifications'
  | 'clipboard-read'
  | 'openExternal'

export type BrowserSitePermissionDecision = 'allow' | 'deny'

/** 主进程 → 渲染层：权限询问请求事件载荷（browser-permissions:request） */
export interface BrowserPermissionRequest {
  requestId: string
  wcId: number
  origin: string
  permission: BrowserSitePermission
  /** media 权限的具体设备类型（audio/video）；openExternal 时为待打开的协议串 */
  mediaTypes?: string[]
  detail?: string
}

/** 某源已保存的权限决定快照（站点设置面板数据源） */
export interface BrowserSitePermissionEntry {
  origin: string
  permission: BrowserSitePermission
  decision: BrowserSitePermissionDecision
  updatedAt: number
}
