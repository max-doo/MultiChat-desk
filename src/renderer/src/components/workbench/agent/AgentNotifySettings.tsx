import { useEffect, useState } from 'react'

/**
 * Agent 完成系统通知开关（设置 > 通用 > Agent 任务通知）。
 * 开启（默认）：Agent 任务收尾（含出错）且窗口不在前台时，发出系统通知，点击通知回到主窗口。
 * 用户主动暂停的任务视为已知晓，不打扰。
 * 状态经 agent:get-notify-config / agent:set-notify-enabled 直读 electron-store，全局单例无跨窗同步问题。
 */
export function AgentNotifySettings(): JSX.Element {
  const [enabled, setEnabled] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.api?.agentGetNotifyConfig?.().then((res) => {
      if (res.success && res.data !== undefined) setEnabled(res.data.enabled)
    })
  }, [])

  const handleChange = async (next: boolean): Promise<void> => {
    setError(null)
    const result = await window.api.agentSetNotifyEnabled(next)
    if (!result.success) {
      setError(result.error || '无法更新完成通知设置')
      return
    }
    setEnabled(next)
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body font-medium text-text-primary">窗口不在前台时通知</div>
          <div className="mt-0.5 text-caption text-text-secondary">
            Agent 任务结束、出错或需要确认且窗口不在前台时弹出系统通知，点击通知回到应用
          </div>
        </div>
        <label className="relative inline-flex shrink-0 cursor-pointer items-center">
          <input
            type="checkbox"
            aria-label="窗口不在前台时通知"
            checked={enabled}
            onChange={(e) => {
              void handleChange(e.target.checked)
            }}
            className="peer sr-only"
          />
          <div className="h-5 w-9 rounded-full bg-gray-200 transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-white peer-focus:outline-none dark:bg-gray-700" />
        </label>
      </div>
      {error && (
        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-label text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}
    </div>
  )
}
