// 地址栏联想（Omnibox）数据 hook（P0-2）：候选采集 + 防抖 + 过期丢弃 + 排名
//
// 数据来源三路：
//   1. 本宿主已打开的标签（binding.reader）；
//   2. 书签（browserBookmarksStore 展开，含起始页快捷方式）；
//   3. 历史（主进程 browser-history:suggest，50ms 防抖，请求序号丢弃过期响应）。
// 排序与去重走 omniboxRanking 的纯函数；UI 层只消费 rows 与补全。
import { useEffect, useMemo, useRef, useState } from 'react'
import { useBrowserBookmarksStore } from '../../../store/browserBookmarksStore'
import type { WebTabStoreBinding } from './webTabStoreContext'
import type { BrowserBookmarkNode } from '../../../../../shared/types/browserBookmarks'
import {
  computeInlineCompletion,
  rankOmniboxSuggestions,
  type OmniboxCandidate,
  type RankedOmniboxCandidate
} from './omniboxRanking'

export const OMNIBOX_MAX_ROWS = 8
const OMNIBOX_DEBOUNCE_MS = 50
const OMNIBOX_HISTORY_FETCH_LIMIT = 12

function collectBookmarkCandidates(nodes: BrowserBookmarkNode[], out: OmniboxCandidate[]): void {
  for (const node of nodes) {
    if (node.kind === 'link') {
      out.push({
        kind: 'bookmark',
        id: `bookmark:${node.id}`,
        url: node.url,
        title: node.title,
        favicon: node.favicon
      })
      continue
    }
    collectBookmarkCandidates(node.children, out)
  }
}

export interface UseOmniboxResult {
  /** 排名后的候选（不含默认动作行——首行由 UI 按当前输入组装） */
  rows: RankedOmniboxCandidate[]
  /** 内联补全的剩余部分（空串表示无可补全），输入变更时同步刷新 */
  inlineCompletion: string
  /** 删除历史候选（Shift+Delete）；非历史候选为空操作 */
  removeHistoryRow: (row: RankedOmniboxCandidate) => void
  /** 查询清空/失焦时重置内部状态（过期响应一并失效） */
  reset: () => void
}

/**
 * @param binding 宿主面板绑定（已打开标签候选来源）
 * @param query 当前输入文本（UI 层受控值；组合输入/粘贴的过滤在补全计算内）
 */
export function useOmnibox(binding: WebTabStoreBinding, query: string): UseOmniboxResult {
  const bookmarkDocument = useBrowserBookmarksStore((state) => state.document)

  // 已打开标签与书签是同步来源，历史经防抖异步合并。
  // historyRows 存原始候选而非排序结果——重排在 useMemo 内统一完成，
  // 避免三个来源时序交叉时的双排序浪费。
  const [historyCandidates, setHistoryCandidates] = useState<OmniboxCandidate[]>([])
  const requestSeqRef = useRef(0)
  const debounceTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const queryTrimmed = query.trim()
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (!queryTrimmed) {
      requestSeqRef.current += 1
      setHistoryCandidates((prev) => (prev.length ? [] : prev))
      return
    }
    const seq = ++requestSeqRef.current
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      void window.api.browserHistory
        .suggest({ query: queryTrimmed, limit: OMNIBOX_HISTORY_FETCH_LIMIT })
        .then((result) => {
          if (!result?.success || requestSeqRef.current !== seq) return
          const items = result.data?.items ?? []
          setHistoryCandidates(
            items.map((item) => ({
              kind: 'history' as const,
              id: `history:${item.id}`,
              historyId: item.id,
              url: item.url,
              title: item.title,
              favicon: item.favicon,
              lastVisitedAt: item.lastVisitedAt
            }))
          )
        })
        .catch(() => undefined)
    }, OMNIBOX_DEBOUNCE_MS)
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }
  }, [query])

  const rows = useMemo(() => {
    const queryTrimmed = query.trim()
    if (!queryTrimmed) return []
    const candidates: OmniboxCandidate[] = []
    // 已打开标签：标题/网址/图标读 store 快照（休眠标签同样参与——切回即唤醒）
    const pane = binding.reader.getPane()
    if (pane) {
      for (const tab of pane.tabs) {
        if (!tab.url) continue
        candidates.push({
          kind: 'open-tab',
          id: `open-tab:${tab.id}`,
          tabId: tab.id,
          url: tab.url,
          title: tab.title,
          favicon: tab.favicon
        })
      }
    }
    if (bookmarkDocument) {
      collectBookmarkCandidates(bookmarkDocument.root.children, candidates)
      for (const shortcut of bookmarkDocument.shortcuts) {
        candidates.push({
          kind: 'bookmark',
          id: `shortcut:${shortcut.id}`,
          url: shortcut.url,
          title: shortcut.title,
          favicon: shortcut.favicon
        })
      }
    }
    candidates.push(...historyCandidates)
    // 行数预算：最多 7 条候选 + 首行默认动作 = 8 行（方案上限）
    return rankOmniboxSuggestions(queryTrimmed, candidates, OMNIBOX_MAX_ROWS - 1)
  }, [query, binding, bookmarkDocument, historyCandidates])

  const inlineCompletion = useMemo(
    () => computeInlineCompletion(query, rows),
    [query, rows]
  )

  const result = useMemo<UseOmniboxResult>(
    () => ({
      rows,
      inlineCompletion,
      removeHistoryRow: (row) => {
        if (row.kind !== 'history' || !row.historyId) return
        void window.api.browserHistory.remove(row.historyId).catch(() => undefined)
        // 本地即时剔除（行随即消失的规格）；服务端删除失败时下次输入自然回源
        setHistoryCandidates((prev) => prev.filter((item) => item.id !== row.id))
      },
      reset: () => {
        requestSeqRef.current += 1
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current)
          debounceTimerRef.current = null
        }
        setHistoryCandidates((prev) => (prev.length ? [] : prev))
      }
    }),
    [rows, inlineCompletion]
  )

  return result
}
