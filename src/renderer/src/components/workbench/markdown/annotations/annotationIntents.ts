/**
 * 批注 UI intent 轻量总线（模块级单例）。
 *
 * 依据：工作台同时只有一个富文本实例（对齐 Lexical 版 activeEditor 单例语义），
 * bridge 随编辑器生命周期重建，intent 是瞬时信号而非状态——用 ref 监听器转发，
 * 不走 zustand/过多订阅基建（最小充分复杂度）。多编辑器并存时后挂载者覆盖前者的
 * 监听器，与装配缝 last-mounted-wins 语义一致。
 */
import type { AnnotationBridgeIntent } from './annotationBridge'

let intentListener: ((intent: AnnotationBridgeIntent) => void) | null = null

/** bridge 装配侧调用：转发 UI intent 到当前宿主 */
export function emitAnnotationUiIntent(intent: AnnotationBridgeIntent): void {
  intentListener?.(intent)
}

/** AnnotationUiHost 订阅 intent；返回退订函数 */
export function subscribeAnnotationUiIntents(
  listener: (intent: AnnotationBridgeIntent) => void
): () => void {
  intentListener = listener
  return () => {
    if (intentListener === listener) intentListener = null
  }
}