import { useCallback, useEffect, useState } from 'react'

const UPDATE_BADGE_HIDDEN_UNTIL_KEY = 'multideck.updateBadge.hiddenUntil'
const UPDATE_BADGE_HIDE_DURATION_MS = 3 * 24 * 60 * 60 * 1000

function readHiddenUntil(now = Date.now()): number {
  try {
    const value = Number(window.localStorage.getItem(UPDATE_BADGE_HIDDEN_UNTIL_KEY))
    return Number.isFinite(value) && value > now ? value : 0
  } catch {
    return 0
  }
}

export function useUpdateBadgeDismissal(): {
  hidden: boolean
  dismissForThreeDays: () => void
  clearDismissal: () => void
} {
  const [hiddenUntil, setHiddenUntil] = useState(readHiddenUntil)

  useEffect(() => {
    if (!hiddenUntil) return
    const remaining = hiddenUntil - Date.now()
    if (remaining <= 0) {
      setHiddenUntil(0)
      return
    }
    const timer = window.setTimeout(() => setHiddenUntil(0), remaining)
    return () => window.clearTimeout(timer)
  }, [hiddenUntil])

  const dismissForThreeDays = useCallback(() => {
    const until = Date.now() + UPDATE_BADGE_HIDE_DURATION_MS
    try {
      window.localStorage.setItem(UPDATE_BADGE_HIDDEN_UNTIL_KEY, String(until))
    } catch (error) {
      console.warn('[Updater] 保存标题栏提醒隐藏状态失败:', error)
    }
    setHiddenUntil(until)
  }, [])

  const clearDismissal = useCallback(() => {
    try {
      window.localStorage.removeItem(UPDATE_BADGE_HIDDEN_UNTIL_KEY)
    } catch (error) {
      console.warn('[Updater] 清除标题栏提醒隐藏状态失败:', error)
    }
    setHiddenUntil(0)
  }, [])

  return {
    hidden: hiddenUntil > Date.now(),
    dismissForThreeDays,
    clearDismissal
  }
}
