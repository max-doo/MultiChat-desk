import { describe, expect, it } from 'vitest'
import {
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_DEFAULT,
  KB_PRIMARY_WIDTH_MIN,
  KB_SECONDARY_BODY_MIN,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  WORKBENCH_MIN_EDITOR_WIDTH,
  computeWorkbenchLayout,
  getFourColumnMinWindowWidth,
  getWorkbenchRightPaneMaxWidth,
  planNarrowLayoutReconcile
} from './workbenchLayoutWidth'

describe('workbenchLayoutWidth', () => {
  it('computes four-column min window width from dynamic left min width', () => {
    expect(getFourColumnMinWindowWidth(260)).toBe(1286)
    expect(getFourColumnMinWindowWidth(285)).toBe(1311)
    expect(getFourColumnMinWindowWidth(200)).toBe(1286)
  })

  it('keeps desired sizes intact on wide windows (1600 / 1440)', () => {
    const res1600 = computeWorkbenchLayout({
      windowWidth: 1600,
      isLeftCollapsed: false,
      leftPaneWidth: 280,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 780,
      kbPrimaryWidth: 380
    })
    expect(res1600.effectiveLeftWidth).toBe(280)
    expect(res1600.effectiveRightWidth).toBe(780)
    expect(res1600.effectivePrimaryWidth).toBe(380)
    expect(res1600.effectiveSecondaryWidth).toBe(780 - KB_DOCK_WIDTH - 380)
    expect(res1600.effectiveEditorWidth).toBe(1600 - 280 - 780 - 10)
    expect(res1600.isTooNarrowForFourColumns).toBe(false)

    const res1440 = computeWorkbenchLayout({
      windowWidth: 1440,
      isLeftCollapsed: false,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 756,
      kbPrimaryWidth: 360
    })
    expect(res1440.effectiveRightWidth).toBe(756)
    expect(res1440.effectivePrimaryWidth).toBe(360)
    expect(res1440.effectiveSecondaryWidth).toBe(360)
    expect(res1440.effectiveEditorWidth).toBe(1440 - 260 - 756 - 10)
  })

  it('never overflows at 1406px even when left and primary were widened', () => {
    const res = computeWorkbenchLayout({
      windowWidth: 1406,
      isLeftCollapsed: false,
      leftPaneWidth: 320,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 820,
      kbPrimaryWidth: 420
    })
    // total budget: 1406 - 380 - 10 = 1016; left surplus 60 reclaimed first -> left = 260, right = 756
    expect(res.effectiveLeftWidth).toBe(260)
    expect(res.effectiveRightWidth).toBe(756)
    expect(res.effectiveEditorWidth).toBe(WORKBENCH_MIN_EDITOR_WIDTH)
    expect(res.effectiveLeftWidth + res.effectiveEditorWidth + res.effectiveRightWidth + 10).toBe(1406)
    // symmetric compression on primary & secondary
    expect(res.effectivePrimaryWidth).toBeGreaterThanOrEqual(340)
    expect(res.effectiveSecondaryWidth).toBeGreaterThanOrEqual(340)
    expect(res.effectivePrimaryWidth + res.effectiveSecondaryWidth + KB_DOCK_WIDTH).toBe(res.effectiveRightWidth)
  })

  it('hits exact 4-column boundary cleanly at 1286 vs 1285 and 1311 vs 1310', () => {
    const at1286 = computeWorkbenchLayout({
      windowWidth: 1286,
      isLeftCollapsed: false,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 756,
      kbPrimaryWidth: 360
    })
    expect(at1286.isTooNarrowForFourColumns).toBe(false)
    expect(at1286.effectivePrimaryWidth).toBe(300)
    expect(at1286.effectiveSecondaryWidth).toBe(300)
    expect(at1286.effectiveEditorWidth).toBe(380)

    const at1285 = computeWorkbenchLayout({
      windowWidth: 1285,
      isLeftCollapsed: false,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 756,
      kbPrimaryWidth: 360
    })
    expect(at1285.isTooNarrowForFourColumns).toBe(true)

    expect(
      computeWorkbenchLayout({
        windowWidth: 1311,
        isLeftCollapsed: false,
        leftPaneWidth: 285,
        leftPaneMinWidth: 285,
        sidebarVisible: true,
        dockVisible: true,
        secondaryExpanded: true,
        rightPaneWidth: 756,
        kbPrimaryWidth: 360
      }).isTooNarrowForFourColumns
    ).toBe(false)

    expect(
      computeWorkbenchLayout({
        windowWidth: 1310,
        isLeftCollapsed: false,
        leftPaneWidth: 285,
        leftPaneMinWidth: 285,
        sidebarVisible: true,
        dockVisible: true,
        secondaryExpanded: true,
        rightPaneWidth: 756,
        kbPrimaryWidth: 360
      }).isTooNarrowForFourColumns
    ).toBe(true)
  })

  it('gives both sidebars >= 339px at 1100px and >= 380px at 1200px when left pane is collapsed', () => {
    const at1200 = computeWorkbenchLayout({
      windowWidth: 1200,
      isLeftCollapsed: true,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 800,
      kbPrimaryWidth: 360
    })
    expect(at1200.effectiveLeftWidth).toBe(0)
    expect(at1200.effectiveRightWidth).toBe(800)
    expect(at1200.effectivePrimaryWidth).toBe(360)
    expect(at1200.effectiveSecondaryWidth).toBe(800 - 36 - 360)
    expect(at1200.effectiveEditorWidth).toBe(1200 - 800 - 5)

    const at1100 = computeWorkbenchLayout({
      windowWidth: 1100,
      isLeftCollapsed: true,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 756,
      kbPrimaryWidth: 360
    })
    expect(at1100.effectiveLeftWidth).toBe(0)
    expect(at1100.effectiveEditorWidth).toBe(380)
    expect(at1100.effectiveRightWidth).toBe(1100 - 380 - 5) // 715
    expect(at1100.effectivePrimaryWidth).toBeGreaterThanOrEqual(339)
    expect(at1100.effectiveSecondaryWidth).toBeGreaterThanOrEqual(339)
    expect(at1100.effectivePrimaryWidth + at1100.effectiveSecondaryWidth + 36).toBe(715)
  })

  it('prevents single-pane (collapsed secondary) overflow when kbPrimaryWidth=560 at 1100px', () => {
    const res = computeWorkbenchLayout({
      windowWidth: 1100,
      isLeftCollapsed: false,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: false,
      rightPaneWidth: 420,
      kbPrimaryWidth: 560
    })
    // budget = 1100 - 380 - 10 = 710; left = 260; right = 450; primary = 450 - 36 = 414
    expect(res.effectiveLeftWidth).toBe(260)
    expect(res.effectiveRightWidth).toBe(450)
    expect(res.effectivePrimaryWidth).toBe(414)
    expect(res.effectiveSecondaryWidth).toBe(0)
    expect(res.effectiveEditorWidth).toBe(380)
  })

  it('promotes legacy small rightPaneWidth (420) when secondary is expanded', () => {
    const res = computeWorkbenchLayout({
      windowWidth: 1500,
      isLeftCollapsed: false,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 420,
      kbPrimaryWidth: KB_PRIMARY_WIDTH_DEFAULT
    })
    expect(res.effectiveRightWidth).toBe(756)
    expect(res.effectivePrimaryWidth).toBe(360)
    expect(res.effectiveSecondaryWidth).toBe(360)
  })

  it('handles extreme viewport (< 1021px with left collapsed) proportionally without overflow', () => {
    const res = computeWorkbenchLayout({
      windowWidth: 900,
      isLeftCollapsed: true,
      leftPaneWidth: 260,
      leftPaneMinWidth: 260,
      sidebarVisible: true,
      dockVisible: true,
      secondaryExpanded: true,
      rightPaneWidth: 756,
      kbPrimaryWidth: 360
    })
    expect(res.effectiveEditorWidth).toBe(380)
    expect(res.effectiveRightWidth).toBe(900 - 380 - 5) // 515
    expect(res.effectivePrimaryWidth + res.effectiveSecondaryWidth + KB_DOCK_WIDTH).toBe(515)
    expect(res.effectivePrimaryWidth).toBeLessThan(KB_PRIMARY_WIDTH_MIN)
    expect(res.effectiveSecondaryWidth).toBeLessThan(KB_SECONDARY_BODY_MIN)
  })

  it('caps getWorkbenchRightPaneMaxWidth strictly within available window budget', () => {
    const maxW = getWorkbenchRightPaneMaxWidth({
      windowWidth: 1100,
      leftWidth: WORKBENCH_BASE_MIN_LEFT_WIDTH,
      isLeftCollapsed: false,
      secondaryExpanded: true,
      dockVisible: true
    })
    expect(maxW).toBe(1100 - 260 - 380 - 10)
  })
})

describe('planNarrowLayoutReconcile (Scheme A)', () => {
  const base = {
    windowWidth: 1400,
    leftPaneMinWidth: 260,
    isLeftCollapsed: false,
    leftAutoCollapsed: false,
    sidebarOpen: true,
    secondaryOpen: true,
    secondaryOrderLen: 1,
    secondaryAutoCollapsed: false
  }

  it('auto-collapses left pane when shrinking below threshold with secondary open and restores when widened', () => {
    const collapsed = planNarrowLayoutReconcile({ ...base, windowWidth: 1200 }, 'resize')
    expect(collapsed).toEqual({ isLeftCollapsed: true, leftAutoCollapsed: true })

    const restored = planNarrowLayoutReconcile(
      { ...base, windowWidth: 1320, ...collapsed },
      'resize'
    )
    expect(restored).toEqual({ isLeftCollapsed: false, leftAutoCollapsed: false })
  })

  it('does not auto-restore if left pane was manually collapsed', () => {
    const res = planNarrowLayoutReconcile(
      { ...base, windowWidth: 1440, isLeftCollapsed: true, leftAutoCollapsed: false },
      'resize'
    )
    expect(res).toBeNull()
  })

  it('enforces mutual exclusion on manual left-opened while narrow, and restores secondary on widen or left-closed', () => {
    const onLeftOpen = planNarrowLayoutReconcile(
      { ...base, windowWidth: 1200, isLeftCollapsed: false, leftAutoCollapsed: true },
      'left-opened'
    )
    expect(onLeftOpen).toEqual({
      leftAutoCollapsed: false,
      secondaryOpen: false,
      secondaryAutoCollapsed: true
    })

    const onWiden = planNarrowLayoutReconcile(
      {
        ...base,
        windowWidth: 1350,
        isLeftCollapsed: false,
        leftAutoCollapsed: false,
        secondaryOpen: false,
        secondaryAutoCollapsed: true
      },
      'resize'
    )
    expect(onWiden).toEqual({
      secondaryOpen: true,
      secondaryAutoCollapsed: false
    })

    const onLeftClose = planNarrowLayoutReconcile(
      {
        ...base,
        windowWidth: 1200,
        isLeftCollapsed: true,
        leftAutoCollapsed: false,
        secondaryOpen: false,
        secondaryAutoCollapsed: true
      },
      'left-closed'
    )
    expect(onLeftClose).toEqual({
      leftAutoCollapsed: false,
      secondaryOpen: true,
      secondaryAutoCollapsed: false
    })
  })

  it('restores auto-collapsed left pane immediately when secondary is closed even while still narrow', () => {
    const res = planNarrowLayoutReconcile(
      {
        ...base,
        windowWidth: 1200,
        isLeftCollapsed: true,
        leftAutoCollapsed: true,
        secondaryOpen: false
      },
      'secondary-closed'
    )
    expect(res).toEqual({
      isLeftCollapsed: false,
      leftAutoCollapsed: false
    })
  })
})
