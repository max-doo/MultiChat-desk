// 站点权限询问气泡（P1-1）与认领 hook
//
// 交互语义（docs/workbench/browser-chrome-parity-dev-plan.md）：
// - 地址栏左下方弹出，宽约 300px；「域名 + 请求使用xx」一行说明，禁止/允许两个按钮；
// - 同一标签多个请求排队逐个显示；气泡归属于发起标签，切走隐藏切回出现；
// - 用户选择按「源+权限」记忆（主进程 respond 落盘），本期无「仅这一次」。
//
// 认领模型：主进程对 persist:shared 全局广播 browser-permissions:request，
// 持有对应 wcId 的宿主（自由面板 / 侧边槽位 / 编辑区三处同一实现）认领进自己的
// 按 tabId 排队表。wcId → tabId 映射由 dom-ready 链路登记，权限请求可能早到，
// 因此未命中映射的请求延迟重试一次，仍不命中则放弃（主进程侧跨源导航/销毁兜底）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BrowserPermissionRequest, BrowserSitePermission } from '../../../../../shared/types/browserPermissions'
import { emitBrowserPermissionChanged } from './browserPermissionBus'

/** 权限类型的中文说明（气泡单行文案的后半段） */
function permissionLabel(permission: BrowserSitePermission, mediaTypes?: string[]): string {
  switch (permission) {
    case 'media': {
      const video = mediaTypes?.includes('video') === true
      const audio = mediaTypes?.includes('audio') === true
      if (video && audio) return '使用你的摄像头和麦克风'
      if (video) return '使用你的摄像头'
      return '使用你的麦克风'
    }
    case 'geolocation':
      return '使用你的位置信息'
    case 'notifications':
      return '向你发送通知'
    case 'clipboard-read':
      return '读取剪贴板内容'
    case 'openExternal':
      return '打开外部应用'
    default:
      return '使用额外权限'
  }
}

function hostOfOrigin(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

interface QueuedMap {
  [tabId: string]: BrowserPermissionRequest[]
}

/**
 * 宿主级权限认领 hook：维护按 tabId 排队的请求表，返回当前活跃标签的队首请求与应答函数。
 * 切走时隐藏是渲染侧的责任（只对活跃标签渲染），队列本身不随切换清理——切回时继续显示。
 */
export function useBrowserPermissionQueue(
  wcIdToTabRef: React.RefObject<Map<number, string>>,
  activeTabId: string | undefined
): {
  activeRequest: BrowserPermissionRequest | null
  answer: (allow: boolean) => void
} {
  const [queues, setQueues] = useState<QueuedMap>({})
  const queuesRef = useRef<QueuedMap>({})
  queuesRef.current = queues
  const retryTimerRef = useRef<number | null>(null)

  const pushRequest = useCallback((tabId: string, request: BrowserPermissionRequest): void => {
    setQueues((prev) => {
      const existing = prev[tabId] ?? []
      // 同标签同权限去重（主进程已按 wcId+origin+permission 去重，这里防御重复投递）
      if (existing.some((item) => item.permission === request.permission && item.origin === request.origin)) {
        return prev
      }
      return { ...prev, [tabId]: [...existing, request] }
    })
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.onBrowserPermissionRequest((request) => {
      const tabId = wcIdToTabRef.current?.get(request.wcId)
      if (tabId) {
        pushRequest(tabId, request)
        return
      }
      // dom-ready 登记竞态：权限请求可能先于 wcId 映射建立到达，延迟重试一次
      if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null
        const retryTabId = wcIdToTabRef.current?.get(request.wcId)
        if (retryTabId) pushRequest(retryTabId, request)
      }, 600)
    })
    return () => {
      unsubscribe()
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    }
  }, [wcIdToTabRef, pushRequest])

  const activeRequest = useMemo(
    () => (activeTabId ? queues[activeTabId]?.[0] ?? null : null),
    [queues, activeTabId]
  )

  const answer = useCallback(
    (allow: boolean): void => {
      const tabId = activeTabId
      const request = tabId ? queuesRef.current[tabId]?.[0] : undefined
      if (!request) return
      // 先出队立即反馈界面，回执失败时主进程侧已按选择落盘或请求已失效，无需补偿
      setQueues((prev) => {
        if (!tabId) return prev
        const current = prev[tabId] ?? []
        const next = { ...prev }
        const rest = current.filter((item) => item.requestId !== request.requestId)
        if (rest.length > 0) {
          next[tabId] = rest
        } else {
          delete next[tabId]
        }
        return next
      })
      void window.api.browserPermissions
        .respond(request.requestId, allow)
        .then((result) => {
          if (result?.success) emitBrowserPermissionChanged(request.origin)
        })
        .catch(() => undefined)
    },
    [activeTabId]
  )

  return { activeRequest, answer }
}

/** 气泡本体：宿主在内容区左上角绝对定位渲染（地址栏左下方） */
export function BrowserPermissionPrompt({
  request,
  onAnswer
}: {
  request: BrowserPermissionRequest
  onAnswer: (allow: boolean) => void
}): JSX.Element {
  const label = permissionLabel(request.permission, request.mediaTypes)
  return (
    <div className="absolute left-3 top-2 z-30 w-[300px] rounded-xl liquid-glass-menu shadow-lg border border-black/[0.06] dark:border-white/10 px-3.5 py-3 select-none">
      <div className="text-body text-gray-800 dark:text-gray-100 leading-snug break-all">
        <span className="font-medium">{hostOfOrigin(request.origin)}</span>
        <span> 请求{label}</span>
        {request.permission === 'openExternal' && request.detail ? (
          <div className="mt-1 text-label text-gray-500 dark:text-gray-400 break-all line-clamp-2">{request.detail}</div>
        ) : null}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onAnswer(false)}
          className="h-7 px-3 rounded-md text-label text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        >
          禁止
        </button>
        <button
          type="button"
          onClick={() => onAnswer(true)}
          className="h-7 px-3 rounded-md text-label font-medium text-white bg-primary-fill hover:bg-primary-fill/90 transition-colors"
        >
          允许
        </button>
      </div>
    </div>
  )
}
