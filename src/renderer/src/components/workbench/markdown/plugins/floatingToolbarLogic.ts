/**
 * 浮动格式工具栏纯逻辑层（内核无关/最小结构类型，headless 可测）—— w2_ser 第三阶段。
 *
 * 对照原版 `WorkbenchFloatingToolbarPlugin.tsx` 的判定语义：
 * - 仅在存在非折叠的文本选区（非代码块内）时出现；
 * - 选区文本仅含换行时视为无文本（`selectionText.replace(/\n/g, '') === ''` 剔除）；
 * - 定位：选区上方 10px 缺口，贴顶翻到选区下方，左右 clamp 到 scroller 内。
 */

// —————————————————————————————— 显隐判定 ——————————————————————————————

export interface FloatingToolbarVisibilityInput {
  /** 门面选区文本（跨块以 \n 连接）；无有效选区时为 null */
  selectionText: string | null
  /** 选区是否塌陷为光标 */
  selectionEmpty: boolean
  /** 选区锚点所在块是否为代码块 */
  inCodeBlock: boolean
  /** IME 组合输入中（原版 editor.isComposing 语义） */
  composing: boolean
}

/**
 * 浮动工具栏是否应出现（原版 isText 语义逐条移植）：
 * 非代码块内 + 非塌陷选区 + 选区有可见文本（仅换行不算）。
 */
export function shouldShowFloatingToolbar(input: FloatingToolbarVisibilityInput): boolean {
  if (input.composing) return false
  if (input.selectionText === null) return false
  if (input.selectionEmpty) return false
  if (input.inCodeBlock) return false
  if (input.selectionText === '') return false
  if (input.selectionText.replace(/\n/g, '') === '') return false
  return true
}

// —————————————————————————————— 定位计算 ——————————————————————————————

export interface RectLike {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface FloatingToolbarPosition {
  /** 相对 anchorElem 的位移（未做视口内 clamp 前的原始计算结果已含翻转/clamp） */
  left: number
  top: number
  visible: boolean
}

const VERTICAL_GAP = 10
const HORIZONTAL_OFFSET = 5

/**
 * 浮动工具栏定位（原版 FloatingToolbar.updatePosition 逐条移植）：
 * - 默认在选区上方 10px；选区贴近 scroller 顶部时翻到选区下方；
 * - 左右 clamp 在 scroller 内（留 5px 边距）；
 * - 返回相对 anchorElem 的 translate 坐标。
 */
export function computeFloatingToolbarPosition(
  targetRect: RectLike,
  popupRect: RectLike,
  anchorRect: RectLike,
  scrollerRect: RectLike
): FloatingToolbarPosition {
  let top = targetRect.top - popupRect.height - VERTICAL_GAP
  let left = targetRect.left - HORIZONTAL_OFFSET

  if (top < scrollerRect.top) {
    top += popupRect.height + targetRect.height + VERTICAL_GAP * 2
  }
  if (left + popupRect.width > scrollerRect.right) {
    left = scrollerRect.right - popupRect.width - HORIZONTAL_OFFSET
  }
  if (left < scrollerRect.left) {
    left = scrollerRect.left + HORIZONTAL_OFFSET
  }

  return {
    left: left - anchorRect.left,
    top: top - anchorRect.top,
    visible: true
  }
}

// —————————————————————————————— 标注 intent 通道 ——————————————————————————————

/**
 * 标注创建 intent 事件名（对齐批注桥设计 §9 第 6 条的 intent 契约）。
 * 浮动工具栏是编辑器树内部件拿不到装配层挂载的 bridge 实例，
 * 参照同仓 MC_LINK_EDIT_EVENT 的既定模式走 DOM CustomEvent 通道：
 * 本插件在编辑器根 DOM 分发（cancelable），装配层在批注桥挂载时于根 DOM 监听并调
 * `bridge.createAnnotationFromSelection()`——与链接编辑事件的接线形态一致。
 */
export const MC_ANNOTATION_INTENT_EVENT = 'mc:annotation-intent'

/**
 * 请求从当前选区创建批注（编辑器根 DOM 事件通道）。
 * 返回 true 表示事件已被消费（默认 preventDefault）；桥未接线时静默无操作（返回 false）。
 */
export function requestAnnotationFromSelection(editorRoot: HTMLElement | null | undefined): boolean {
  if (!editorRoot) return false
  const event = new CustomEvent(MC_ANNOTATION_INTENT_EVENT, { cancelable: true })
  return !editorRoot.dispatchEvent(event) || event.defaultPrevented
}
