// 文档工作台（WorkbenchPage / Layout）统一宽度计算与窄窗自适应协调器（纯函数，Node 可单测）。
//
// 核心不变量：
// 1. effectiveLeftWidth + WORKBENCH_MIN_EDITOR_WIDTH + effectiveRightWidth + splitters <= windowWidth
//    任何窗口尺寸下，右侧主/副侧边栏及 36px dock 都不被 overflow 裁切，且顶栏与正文严格对齐；
// 2. 偏好值（leftPaneWidth / rightPaneWidth / kbPrimaryWidth）与渲染值（effective*）解耦：
//    窗口缩窄只压缩渲染值，窗口拉宽后自动恢复用户原设定；
// 3. 缩窄让位顺序：编辑区富余 -> 左栏超出 minLeft 的富余 -> 主/副两栏按超出下限的富余等比收缩；
// 4. 低于四栏舒适底线（~1286px）时由方案 A 自动临时收起左栏（互斥保活），保证双侧栏均 >= 300px。

export const WORKBENCH_MIN_EDITOR_WIDTH = 380
export const WORKBENCH_BASE_MIN_LEFT_WIDTH = 260
export const WORKBENCH_MAX_LEFT_WIDTH = 480

export const KB_DOCK_WIDTH = 36
export const KB_PRIMARY_WIDTH_DEFAULT = 360
export const KB_PRIMARY_WIDTH_MIN = 300
export const KB_PRIMARY_WIDTH_MAX = 960

export const KB_SECONDARY_BODY_DEFAULT = 360
export const KB_SECONDARY_BODY_MIN = 300

export const KB_DUAL_BODY_MIN = KB_PRIMARY_WIDTH_MIN + KB_SECONDARY_BODY_MIN
export const KB_DUAL_PANE_MIN = KB_DUAL_BODY_MIN + KB_DOCK_WIDTH
export const KB_DUAL_PANE_DEFAULT =
  KB_PRIMARY_WIDTH_DEFAULT + KB_SECONDARY_BODY_DEFAULT + KB_DOCK_WIDTH

export const RIGHT_PANE_MIN = 300

export const RIGHT_PANE_MAX_TIERS: Array<{ minWindowWidth: number; maxPaneWidth: number }> = [
  { minWindowWidth: 1680, maxPaneWidth: 960 },
  { minWindowWidth: 1440, maxPaneWidth: 640 },
  { minWindowWidth: 1200, maxPaneWidth: 560 },
  { minWindowWidth: 0, maxPaneWidth: 480 }
]

export interface WorkbenchRightPaneMaxInput {
  windowWidth: number
  leftWidth: number
  isLeftCollapsed: boolean
  secondaryExpanded: boolean
  dockVisible: boolean
}

export interface WorkbenchLayoutInput {
  windowWidth: number
  isLeftCollapsed: boolean
  leftPaneWidth: number
  leftPaneMinWidth: number
  sidebarVisible: boolean
  dockVisible: boolean
  secondaryExpanded: boolean
  rightPaneWidth: number
  kbPrimaryWidth: number
}

export interface WorkbenchLayoutResult {
  effectiveLeftWidth: number
  effectiveRightWidth: number
  effectivePrimaryWidth: number
  effectiveSecondaryWidth: number
  effectiveEditorWidth: number
  isTooNarrowForFourColumns: boolean
}

export type NarrowReconcileTrigger =
  | 'init'
  | 'resize'
  | 'secondary-opened'
  | 'secondary-closed'
  | 'left-opened'
  | 'left-closed'

export interface NarrowReconcileState {
  windowWidth: number
  leftPaneMinWidth: number
  isLeftCollapsed: boolean
  leftAutoCollapsed: boolean
  sidebarOpen: boolean
  secondaryOpen: boolean
  secondaryOrderLen: number
  secondaryAutoCollapsed: boolean
}

export interface NarrowReconcilePatch {
  isLeftCollapsed?: boolean
  leftAutoCollapsed?: boolean
  secondaryOpen?: boolean
  secondaryAutoCollapsed?: boolean
}

function clampLeftMin(leftPaneMinWidth: number): number {
  return Math.max(
    WORKBENCH_BASE_MIN_LEFT_WIDTH,
    Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.ceil(leftPaneMinWidth))
  )
}

/** 四栏并排（左栏 + 编辑区 + 主栏 + 副栏 + dock + 分割条）保持各自下限的最小窗口宽 */
export function getFourColumnMinWindowWidth(leftPaneMinWidth: number): number {
  const minLeft = clampLeftMin(leftPaneMinWidth)
  return minLeft + WORKBENCH_MIN_EDITOR_WIDTH + KB_DUAL_PANE_MIN + 10
}

/** 右栏允许的最大宽度（受分档上限与窗口剩余可用预算双重约束，绝不超过可用空间） */
export function getWorkbenchRightPaneMaxWidth({
  windowWidth,
  leftWidth,
  isLeftCollapsed,
  secondaryExpanded,
  dockVisible
}: WorkbenchRightPaneMaxInput): number {
  const winW = Math.max(0, Math.round(windowWidth))
  const splitters = (isLeftCollapsed ? 0 : 5) + 5
  const leftW = isLeftCollapsed ? 0 : Math.max(0, Math.round(leftWidth))
  const minPane = secondaryExpanded
    ? KB_DUAL_PANE_MIN
    : KB_PRIMARY_WIDTH_MIN + (dockVisible ? KB_DOCK_WIDTH : 0)
  const available = Math.max(0, winW - leftW - WORKBENCH_MIN_EDITOR_WIDTH - splitters)

  let tierMax = RIGHT_PANE_MIN
  for (const tier of RIGHT_PANE_MAX_TIERS) {
    if (winW >= tier.minWindowWidth) {
      tierMax = tier.maxPaneWidth
      break
    }
  }
  const tierMaxResolved = secondaryExpanded ? Math.max(minPane, tierMax * 2) : tierMax
  return Math.min(tierMaxResolved, available)
}

/** 统一计算工作台左栏、右栏（主栏+副栏内容+dock）与中栏编辑器的真实渲染宽度 */
export function computeWorkbenchLayout(input: WorkbenchLayoutInput): WorkbenchLayoutResult {
  const winW = Math.max(0, Math.round(input.windowWidth))
  const minLeft = clampLeftMin(input.leftPaneMinWidth)
  const desiredLeft = input.isLeftCollapsed
    ? 0
    : Math.max(minLeft, Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.round(input.leftPaneWidth)))
  const desiredPrimary = Math.max(
    KB_PRIMARY_WIDTH_MIN,
    Math.min(KB_PRIMARY_WIDTH_MAX, Math.round(input.kbPrimaryWidth))
  )
  const dockW = input.sidebarVisible && input.dockVisible ? KB_DOCK_WIDTH : 0
  const splitters = (input.isLeftCollapsed ? 0 : 5) + (input.sidebarVisible ? 5 : 0)
  const isTooNarrowForFourColumns = winW < getFourColumnMinWindowWidth(minLeft)
  const paneBudget = Math.max(0, winW - WORKBENCH_MIN_EDITOR_WIDTH - splitters)

  if (!input.sidebarVisible) {
    const effectiveLeftWidth = input.isLeftCollapsed ? 0 : Math.min(desiredLeft, paneBudget)
    const effectiveEditorWidth = Math.max(0, winW - effectiveLeftWidth - splitters)
    return {
      effectiveLeftWidth,
      effectiveRightWidth: 0,
      effectivePrimaryWidth: desiredPrimary,
      effectiveSecondaryWidth: 0,
      effectiveEditorWidth,
      isTooNarrowForFourColumns
    }
  }

  let desiredRight: number
  if (!input.secondaryExpanded) {
    desiredRight = desiredPrimary + dockW
  } else if (input.rightPaneWidth < KB_DUAL_PANE_MIN) {
    // 兼容历史单栏默认 rightPaneWidth（如 420）：按默认/当前主栏 + 默认副栏 360 + dock 补齐
    desiredRight = Math.max(
      KB_DUAL_PANE_DEFAULT,
      desiredPrimary + KB_SECONDARY_BODY_DEFAULT + dockW
    )
  } else {
    desiredRight = Math.round(input.rightPaneWidth)
  }

  let effectiveLeftWidth: number
  let effectiveRightWidth: number
  if (desiredLeft + desiredRight <= paneBudget) {
    effectiveLeftWidth = desiredLeft
    effectiveRightWidth = desiredRight
  } else {
    const deficit = desiredLeft + desiredRight - paneBudget
    // 阶段 2：编辑器触底 380 后，先回收左栏超出 minLeft 的富余宽度
    const leftSurplus = input.isLeftCollapsed ? 0 : Math.max(0, desiredLeft - minLeft)
    const leftCut = Math.min(deficit, leftSurplus)
    effectiveLeftWidth = Math.min(paneBudget, desiredLeft - leftCut)
    // 阶段 3：右栏吸收剩余缺口，严格不超过视口预算
    effectiveRightWidth = Math.max(0, paneBudget - effectiveLeftWidth)
  }

  let effectivePrimaryWidth: number
  let effectiveSecondaryWidth: number
  if (!input.secondaryExpanded) {
    effectiveSecondaryWidth = 0
    effectivePrimaryWidth = Math.max(0, effectiveRightWidth - dockW)
  } else {
    const bodyBudget = Math.max(0, effectiveRightWidth - dockW)
    const targetPrimary = desiredPrimary
    const targetSecondary = Math.max(KB_SECONDARY_BODY_MIN, desiredRight - dockW - targetPrimary)

    if (bodyBudget >= targetPrimary + targetSecondary) {
      effectivePrimaryWidth = targetPrimary
      effectiveSecondaryWidth = bodyBudget - targetPrimary
    } else if (bodyBudget >= KB_DUAL_BODY_MIN) {
      // 主/副两栏按各自超出下限的富余量等比对称收缩
      const pSurplus = Math.max(0, targetPrimary - KB_PRIMARY_WIDTH_MIN)
      const sSurplus = Math.max(0, targetSecondary - KB_SECONDARY_BODY_MIN)
      const totalSurplus = pSurplus + sSurplus
      const extraAboveMin = bodyBudget - KB_DUAL_BODY_MIN
      effectivePrimaryWidth =
        totalSurplus > 0
          ? KB_PRIMARY_WIDTH_MIN + Math.round(extraAboveMin * (pSurplus / totalSurplus))
          : KB_PRIMARY_WIDTH_MIN
      effectiveSecondaryWidth = bodyBudget - effectivePrimaryWidth
    } else {
      // 极端窄屏兜底：按期望占比分配剩余可用宽度
      const ratio = targetPrimary / Math.max(1, targetPrimary + targetSecondary)
      effectivePrimaryWidth = Math.round(bodyBudget * ratio)
      effectiveSecondaryWidth = bodyBudget - effectivePrimaryWidth
    }
  }

  const effectiveEditorWidth = Math.max(
    0,
    winW - effectiveLeftWidth - effectiveRightWidth - splitters
  )

  return {
    effectiveLeftWidth,
    effectiveRightWidth,
    effectivePrimaryWidth,
    effectiveSecondaryWidth,
    effectiveEditorWidth,
    isTooNarrowForFourColumns
  }
}

/** 方案 A 窄窗自适应与互斥状态转移（纯函数）：低于四栏底线时自动临时收起左栏或与副栏互斥 */
export function planNarrowLayoutReconcile(
  state: NarrowReconcileState,
  trigger: NarrowReconcileTrigger
): NarrowReconcilePatch | null {
  const isTooNarrow = state.windowWidth < getFourColumnMinWindowWidth(state.leftPaneMinWidth)
  const hasSecondary = state.secondaryOrderLen > 0
  const secondaryExpanded = state.sidebarOpen && state.secondaryOpen && hasSecondary

  if (trigger === 'left-opened') {
    if (isTooNarrow && secondaryExpanded) {
      return {
        leftAutoCollapsed: false,
        secondaryOpen: false,
        secondaryAutoCollapsed: true
      }
    }
    return state.leftAutoCollapsed ? { leftAutoCollapsed: false } : null
  }

  if (trigger === 'left-closed') {
    if (state.secondaryAutoCollapsed && state.sidebarOpen && !state.secondaryOpen && hasSecondary) {
      return {
        leftAutoCollapsed: false,
        secondaryOpen: true,
        secondaryAutoCollapsed: false
      }
    }
    return state.leftAutoCollapsed ? { leftAutoCollapsed: false } : null
  }

  if (trigger === 'secondary-closed') {
    if (state.isLeftCollapsed && state.leftAutoCollapsed) {
      return {
        isLeftCollapsed: false,
        leftAutoCollapsed: false
      }
    }
    return null
  }

  // 'init' | 'resize' | 'secondary-opened'
  if (isTooNarrow && secondaryExpanded && !state.isLeftCollapsed) {
    return {
      isLeftCollapsed: true,
      leftAutoCollapsed: true
    }
  }

  if (!isTooNarrow) {
    const patch: NarrowReconcilePatch = {}
    if (state.isLeftCollapsed && state.leftAutoCollapsed) {
      patch.isLeftCollapsed = false
      patch.leftAutoCollapsed = false
    }
    if (state.sidebarOpen && !state.secondaryOpen && hasSecondary && state.secondaryAutoCollapsed) {
      patch.secondaryOpen = true
      patch.secondaryAutoCollapsed = false
    }
    return Object.keys(patch).length > 0 ? patch : null
  }

  if (!secondaryExpanded && state.isLeftCollapsed && state.leftAutoCollapsed) {
    return {
      isLeftCollapsed: false,
      leftAutoCollapsed: false
    }
  }

  return null
}
