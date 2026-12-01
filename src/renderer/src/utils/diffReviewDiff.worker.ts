/// <reference lib="webworker" />
/**
 * Agent Diff Review 行级 diff 的 Web Worker 入口。
 * 一次请求携带 fm/body 两段文本，worker 内分别计算结构化行级 diff 后回传。
 * 总行数超过 4,000 时由主线程派发，携带 seq 供乱序丢弃。
 */

import {
  diffLinesStructured,
  type StructuredDiffWorkerResponse
} from './diffLinesStructured'

export interface DiffReviewDiffWorkerRequest {
  seq: number
  baseFmText: string
  currFmText: string
  baseBodyText: string
  currBodyText: string
}

export interface DiffReviewDiffWorkerResponse {
  seq: number
  fm: Omit<StructuredDiffWorkerResponse, 'seq'>
  body: Omit<StructuredDiffWorkerResponse, 'seq'>
}

self.onmessage = (event: MessageEvent<DiffReviewDiffWorkerRequest>): void => {
  const request = event.data
  try {
    const fmResult = diffLinesStructured(request.baseFmText, request.currFmText)
    const bodyResult = diffLinesStructured(request.baseBodyText, request.currBodyText)
    const response: DiffReviewDiffWorkerResponse = {
      seq: request.seq,
      fm: { ops: fmResult.ops, truncated: fmResult.truncated },
      body: { ops: bodyResult.ops, truncated: bodyResult.truncated }
    }
    self.postMessage(response)
  } catch {
    // Diff 内部异常统一回传 truncated，主线程降级为无投影，
    // 避免回调残留与 seq 悬挂。
    self.postMessage({
      seq: request.seq,
      fm: { ops: [], truncated: true },
      body: { ops: [], truncated: true }
    } satisfies DiffReviewDiffWorkerResponse)
  }
}
