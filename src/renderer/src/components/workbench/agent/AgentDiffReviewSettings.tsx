import { useEffect, useState } from 'react'

/**
 * Agent 变更审阅开关（设置 > 权限与安全 > 变更审阅）。
 * 开启（默认）：Agent 对文档的修改以 diff 形式留待审阅，可逐处接受/拒绝。
 * 关闭：修改直接生效、不再留审阅痕迹（"默认全部接受"）——关闭瞬间存量待审阅记录被清空。
 * 状态经 diffReview:get-enabled / diffReview:set-enabled 直读 electron-store，全局单例无跨窗同步问题。
 */
export function AgentDiffReviewSettings(): JSX.Element {
  const [enabled, setEnabled] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.api?.diffReview?.getEnabled?.().then((res) => {
      if (res.success && res.data !== undefined) setEnabled(res.data)
    })
  }, [])

  const handleChange = async (next: boolean): Promise<void> => {
    setError(null)
    const result = await window.api.diffReview.setEnabled(next)
    if (!result.success) {
      setError(result.error || '无法更新变更审阅设置')
      return
    }
    setEnabled(next)
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body font-medium text-fg-primary">审阅 Agent 对文档的修改</div>
          <div className="mt-0.5 text-caption text-fg-muted">
            关闭后修改直接生效，不再逐处审阅
          </div>
        </div>
        <label className="relative inline-flex shrink-0 cursor-pointer items-center">
          <input
            type="checkbox"
            aria-label="审阅 Agent 对文档的修改"
            checked={enabled}
            onChange={(e) => {
              void handleChange(e.target.checked)
            }}
            className="peer sr-only"
          />
          <div className="h-5 w-9 rounded-full bg-surface-active transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-border-strong after:bg-on-fill after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-on-fill peer-focus:outline-none" />
        </label>
      </div>
      {error && (
        <div className="mt-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-label text-danger">
          {error}
        </div>
      )}
    </div>
  )
}
