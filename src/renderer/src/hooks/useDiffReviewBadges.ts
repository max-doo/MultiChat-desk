import { useEffect, useRef, useState } from 'react'

/**
 * 文件树审阅 badge 数据源：工作区加载/切换时经 diffReview:list 拉取全量待审阅记录，
 * 订阅 diffReview:changed 事件做防抖增量重拉。
 *
 * 事件载荷不含 workspaceRoot（冻结契约），多工作区窗口无法按归属过滤事件，
 * 因此事件侧采用 300ms 防抖全量重拉（记录创建/重写/消亡均为低频事件，重拉成本有界），
 * 换取跨工作区语义绝对正确。返回工作区相对 posix 路径集合。
 */
export function useDiffReviewBadges(workspaceRoot: string | null | undefined): ReadonlySet<string> {
  const [paths, setPaths] = useState<ReadonlySet<string>>(() => new Set())
  const generationRef = useRef(0)

  useEffect(() => {
    if (!workspaceRoot) {
      setPaths(new Set())
      return
    }
    let alive = true
    const generation = ++generationRef.current

    const refresh = (): void => {
      void window.api.diffReview
        .list(workspaceRoot)
        .then(result => {
          if (!alive || generation !== generationRef.current) return
          if (!result.success) return
          setPaths(new Set((result.data ?? []).map(record => record.filePath)))
        })
        .catch(() => undefined)
    }

    refresh()

    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.api.diffReview.onChanged(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        refresh()
      }, 300)
    })

    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      off()
    }
  }, [workspaceRoot])

  return paths
}
