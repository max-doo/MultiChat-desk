// 站点设置弹层（P1-1）：地址栏输入框左侧的站点设置入口与权限管理面板
//
// 规格（docs/workbench/browser-chrome-parity-dev-plan.md）：
// - 当前网站存在已保存权限决定时，输入框左侧显示站点设置图标；
// - 弹层列出该网站已决定的权限，每项允许/禁止切换，底部「重置权限」；
// - 修改设置后出现「重新加载」按钮，方便立即生效。
//
// 可见性刷新：listOrigin 查询结果缓存于本地 state，借助 browserPermissionBus
// 在 respond/set/reset 任何一处落盘后同步失效重查。
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserSitePermission, BrowserSitePermissionEntry } from '../../../../../shared/types/browserPermissions'
import { AppIcon } from '../../icons/AppIcon'
import { emitBrowserPermissionChanged, subscribeBrowserPermissionChanged } from './browserPermissionBus'

function originOf(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.origin
  } catch {
    return ''
  }
}

function permissionName(permission: BrowserSitePermission): string {
  switch (permission) {
    case 'media':
      return '摄像头和麦克风'
    case 'geolocation':
      return '位置信息'
    case 'notifications':
      return '通知'
    case 'clipboard-read':
      return '剪贴板'
    case 'openExternal':
      return '外部协议'
    default:
      return '其他权限'
  }
}

interface BrowserSiteInfoButtonProps {
  /** 当前活跃标签的 url（空则整体不渲染） */
  url: string | undefined
  /** 重新加载当前标签（弹层内「重新加载」按钮） */
  onReload: () => void
}

function BrowserSiteInfoButtonInner({ url, onReload }: BrowserSiteInfoButtonProps): JSX.Element | null {
  const origin = url ? originOf(url) : ''
  const [entries, setEntries] = useState<BrowserSitePermissionEntry[] | null>(null)
  const [open, setOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const anchorRect = open ? btnRef.current?.getBoundingClientRect() ?? null : null
  const querySeqRef = useRef(0)

  const queryEntries = useCallback((targetOrigin: string): void => {
    if (!targetOrigin) {
      setEntries(null)
      return
    }
    querySeqRef.current += 1
    const seq = querySeqRef.current
    void window.api.browserPermissions
      .listOrigin(targetOrigin)
      .then((result) => {
        if (seq !== querySeqRef.current) return
        setEntries(result?.success && Array.isArray(result.data) ? result.data : [])
      })
      .catch(() => {
        if (seq !== querySeqRef.current) return
        setEntries([])
      })
  }, [])

  // 标签切换 / 导航后按新 origin 重查
  useEffect(() => {
    setDirty(false)
    queryEntries(origin)
  }, [origin, queryEntries])

  // 任一写入点落盘后同步刷新（respond / set / reset 均经总线广播）
  useEffect(() => {
    return subscribeBrowserPermissionChanged((changed) => {
      if (!origin) return
      if (changed === null || changed === origin) queryEntries(origin)
    })
  }, [origin, queryEntries])

  // 点击外部 / Esc 关闭
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!popoverRef.current?.contains(target) && !btnRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const applyDecision = useCallback(
    (permission: BrowserSitePermission, decision: 'allow' | 'deny'): void => {
      if (!origin) return
      // 乐观更新，失败时下一次总线/重查自愈
      setEntries((prev) =>
        prev
          ? prev.map((item) =>
              item.permission === permission ? { ...item, decision, updatedAt: Date.now() } : item
            )
          : prev
      )
      setDirty(true)
      void window.api.browserPermissions
        .set(origin, permission, decision)
        .then(() => emitBrowserPermissionChanged(origin))
        .catch(() => undefined)
    },
    [origin]
  )

  const resetAll = useCallback((): void => {
    if (!origin) return
    setEntries([])
    setDirty(true)
    setOpen(false)
    void window.api.browserPermissions
      .resetOrigin(origin)
      .then(() => emitBrowserPermissionChanged(origin))
      .catch(() => undefined)
  }, [origin])

  // 站点无任何已保存决定时不显示入口（按钮整体消失）
  if (!origin || entries === null || entries.length === 0) return null

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="网站权限设置"
        className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-colors ${
          open
            ? 'text-primary bg-primary-fill/10'
            : 'text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10'
        }`}
      >
        <AppIcon name="tune" size={15} />
      </button>

      {open && anchorRect &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              top: anchorRect.bottom + 6,
              left: Math.max(8, Math.min(window.innerWidth - 260 - 8, anchorRect.left)),
              width: 260
            }}
            className="fixed z-popover liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-left"
          >
            <div className="px-3 pt-1.5 pb-1 text-label font-medium text-gray-500 dark:text-gray-400">
              网站权限
            </div>
            {(entries ?? []).map((item) => (
              <div key={item.permission} className="flex items-center gap-2 px-3 py-1.5">
                <span className="flex-1 text-body text-gray-700 dark:text-gray-200">
                  {permissionName(item.permission)}
                </span>
                <div className="flex items-center rounded-md bg-black/[0.04] dark:bg-white/[0.06] p-0.5">
                  {(['allow', 'deny'] as const).map((decision) => (
                    <button
                      key={decision}
                      type="button"
                      onClick={() => applyDecision(item.permission, decision)}
                      className={`h-6 px-2 rounded text-label transition-colors ${
                        item.decision === decision
                          ? decision === 'allow'
                            ? 'bg-primary-fill text-white'
                            : 'bg-gray-500 text-white dark:bg-gray-400 dark:text-gray-900'
                          : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                      }`}
                    >
                      {decision === 'allow' ? '允许' : '禁止'}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="mt-1 border-t border-black/[0.06] dark:border-white/[0.08] px-3 pt-1.5 pb-1 flex items-center justify-between">
              <button
                type="button"
                onClick={resetAll}
                className="h-7 px-2 rounded-md text-label text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                重置权限
              </button>
              {dirty && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    setDirty(false)
                    onReload()
                  }}
                  className="h-7 px-2.5 rounded-md text-label font-medium text-white bg-primary-fill hover:bg-primary-fill/90 transition-colors"
                >
                  重新加载
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

const BrowserSiteInfoButton = memo(BrowserSiteInfoButtonInner)
export default BrowserSiteInfoButton
