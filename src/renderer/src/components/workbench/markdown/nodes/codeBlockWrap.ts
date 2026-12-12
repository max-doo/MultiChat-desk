/**
 * 代码块换行强制的纯函数层（Node vitest 可直接测试，零 DOM/Store 依赖）。
 *
 * 背景：超长单行（典型来源是内嵌 base64 图片的 HTML 代码块）在 `white-space: pre-wrap`
 * 下被排成数万 px 高，每次按键整块重排版 + 行号 coordsAtPos 逐行测量构成主要输入延迟。
 * 不换行态走 `white-space: pre` 等行高路径，行号槽回到零测量静态列。
 */

/**
 * 单行超过该字符数的代码块强制不换行（无视用户偏好）。
 *
 * 依据（2026-12-12 CDP 实测，900px 容器 / 120 行普通代码 + 1 行超长行）：
 *   2000 字符 → 高度比 1.1、按键差 0.2ms
 *   20000 字符 → 高度比 2.3、按键差 0.5ms
 *   50000 字符 → 高度比 4.3、按键差 3.3ms
 *   200000 字符 → 高度比 14.2、按键差 11.3ms
 * 阈值取 20000：低于此区间收益不足 0.5ms，不值得覆盖用户的换行偏好。
 */
export const LONG_LINE_NOWRAP_CHARS = 20_000

/** 全文最长单行长度（只扫一遍字符，不分配行数组） */
export function maxLineLengthOf(text: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (current > max) max = current
      current = 0
    } else {
      current += 1
    }
  }
  return current > max ? current : max
}

/** 是否因超长单行强制不换行 */
export function shouldForceNoWrap(text: string): boolean {
  return maxLineLengthOf(text) > LONG_LINE_NOWRAP_CHARS
}
