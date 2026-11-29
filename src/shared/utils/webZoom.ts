// 浏览器面板页面缩放：Chrome 对齐的离散阶梯与方向步进（纯函数，无依赖）
//
// 档位取自 Chrome 缩放表；步进语义对齐 Chrome——
// 100% 以下按 10pp 细步进，100% 及以上按 25pp 粗步进，300%+ 之后每档 x2。

export const WEB_ZOOM_STEPS: readonly number[] = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5
]

export const WEB_ZOOM_MIN = WEB_ZOOM_STEPS[0]
export const WEB_ZOOM_MAX = WEB_ZOOM_STEPS[WEB_ZOOM_STEPS.length - 1]

/** 归一化任意倍率到最近档位（无方向偏好，取距离最近者） */
export function snapZoomFactor(factor: number): number {
  let best = WEB_ZOOM_STEPS[0]
  let bestDist = Infinity
  for (const step of WEB_ZOOM_STEPS) {
    const dist = Math.abs(step - factor)
    if (dist < bestDist - 1e-9) {
      best = step
      bestDist = dist
    }
  }
  return best
}

/** 按方向步进一档；已在边界或方向无空间时返回原档位。未知倍率先归位再步进。 */
export function stepZoomFactor(factor: number, direction: 'in' | 'out'): number {
  const snapped = snapZoomFactor(factor)
  const idx = WEB_ZOOM_STEPS.indexOf(snapped)
  const next = direction === 'in' ? idx + 1 : idx - 1
  if (next < 0 || next >= WEB_ZOOM_STEPS.length) return snapped
  return WEB_ZOOM_STEPS[next]
}

/** 倍率 → 展示百分比整数（0.8 → 80） */
export function zoomFactorToPercent(factor: number): number {
  return Math.round(factor * 100)
}

/** 提取 host（含端口），非 http(s)/解析失败返回空串——跨 host 判定用 */
export function hostOfUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.host.toLowerCase()
  } catch {
    return ''
  }
}
