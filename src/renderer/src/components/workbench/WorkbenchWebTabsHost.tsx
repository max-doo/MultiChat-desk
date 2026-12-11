// 编辑区网页标签宿主（编辑区浏览器标签 redesign）
//
// 一个网页就是编辑区标签栏里的一个标签：宿主以 absolute inset-0 覆盖在编辑器容器上，
// 活动标签是网页标签时显示网页（共享 KbBrowserSurface，含地址栏），否则 display:none
// 隐藏但保持挂载——与侧边栏收起时的网页保活同一思路，切回时不重新加载。
//
// 宿主统一承担两项运行时维护（编辑区的激活/关闭主要从标签栏进 store，不经适配器）：
// 1. editorWebActiveId 变化时在 activeWebviewTimes 打点，并消费 Governor 强休标记
//   （对齐 free/kb 适配器 webActivateTab 的既有语义）；
// 2. 网页标签集合收缩时清理被移除标签的打点与强休标记——这两个内存表
//   若只进不出会随开关标签长期累积（freeWorkbenchStore.webCloseTab 同款教训）。
//
// 仅在 legacy 文档工作台挂载（WorkbenchPage 中栏容器内）；自由组合文件面板不出现。
import { memo, useEffect, useMemo, useRef } from 'react'
import type { FreeWebPaneState } from '../../../../shared/types/freeWorkbench'
import {
  useWorkbenchStore,
  EDITOR_BROWSER_PANE_KEY,
  isWebTabPath,
  webTabIdOf
} from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import {
  consumeGovernorHibernatedTab,
  dropGovernorHibernatedMark
} from '../../services/webviewResourceGovernor'
import KbBrowserSurface from './KbBrowserSurface'
import { createEditorBrowserBinding } from './workbenchWebTabStore'
import { triggerWorkbenchMru } from './workbenchMruDriver'
import type { BrowserCommandHostHandlers } from '../pane-surfaces/web/useBrowserCommands'

function WorkbenchWebTabsHostInner(): JSX.Element | null {
  const supportsWebTabs = useWorkbenchStore((s) => s.supportsWebTabs)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const openTabs = useWorkbenchStore((s) => s.openTabs)
  const editorWebTabs = useWorkbenchStore((s) => s.editorWebTabs)
  const editorWebActiveId = useWorkbenchStore((s) => s.editorWebActiveId)
  const activeTabPath = useWorkbenchStore((s) => s.activeTabPath)

  // binding 引用固定：内部全部经 getState 读最新值，可常驻
  const binding = useMemo(() => createEditorBrowserBinding(), [])

  // pane 视图：按 openTabs 中网页标签的排列顺序组装（标签栏拖动排序即网页顺序）
  const tabs = useMemo(
    () =>
      openTabs
        .filter((t) => isWebTabPath(t.path))
        .map((t) => editorWebTabs[webTabIdOf(t.path)])
        .filter((t): t is NonNullable<typeof t> => Boolean(t)),
    [openTabs, editorWebTabs]
  )
  const pane = useMemo<FreeWebPaneState>(
    () => ({
      id: EDITOR_BROWSER_PANE_KEY,
      type: 'web',
      tabs,
      activeTabId: editorWebActiveId ?? ''
    }),
    [tabs, editorWebActiveId]
  )

  const hasWebTabs = tabs.length > 0
  const surfaceVisible = isWebTabPath(activeTabPath)

  // ── 运行时维护 1：最近激活网页变化时打点 LRU 活跃时间 + 消费 Governor 强休标记 ──
  useEffect(() => {
    if (!editorWebActiveId) return
    useAppStore.getState().activeWebviewTimes.set(`${EDITOR_BROWSER_PANE_KEY}::${editorWebActiveId}`, Date.now())
    consumeGovernorHibernatedTab(EDITOR_BROWSER_PANE_KEY, editorWebActiveId)
  }, [editorWebActiveId])

  // ── 运行时维护 2：网页标签集合收缩时回收打点与强休标记 ──
  const prevTabIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const prev = prevTabIdsRef.current
    const next = new Set(tabs.map((t) => t.id))
    for (const tabId of prev) {
      if (!next.has(tabId)) {
        useAppStore.getState().activeWebviewTimes.delete(`${EDITOR_BROWSER_PANE_KEY}::${tabId}`)
        dropGovernorHibernatedMark(EDITOR_BROWSER_PANE_KEY, tabId)
      }
    }
    prevTabIdsRef.current = next
  }, [tabs])

  // 宿主整体卸载时清掉全部打点：编辑区网页随宿主消亡，残留活跃时间没有后续消费者
  useEffect(() => {
    return () => {
      const times = useAppStore.getState().activeWebviewTimes
      for (const key of times.keys()) {
        if (key.startsWith(`${EDITOR_BROWSER_PANE_KEY}::`)) times.delete(key)
      }
    }
  }, [])

  if (!supportsWebTabs || !workspacePath || !hasWebTabs) return null

  // 编辑区宿主命令覆盖（P0-1，方案按键表的「编辑区网页标签」列）：
  // - Ctrl+T：默认 webAddTab() 走 openWebTab('') 锚定当前标签右侧（webaddTab 适配器实现）；
  // - Ctrl+W：关闭编辑区当前网页标签（纯 closeTab，网页无脏态确认）；
  // - Ctrl+Tab/Shift+Tab：沿用编辑区最近使用切换——先把焦点从 webview 移回宿主，
  //   否则 MRU 弹窗收不到后续方向键与松开 Ctrl 的 keyup（webview 按键不冒泡宿主）；
  // - Ctrl+1…9：编辑区没有这一语义（方案明示不处理），显式空操作覆盖默认顺序切换。
  const commandHostHandlers: BrowserCommandHostHandlers = {
    closeTab: () => {
      const state = useWorkbenchStore.getState()
      if (!state.activeTabPath || !isWebTabPath(state.activeTabPath)) return
      void state.closeTab(state.activeTabPath)
    },
    nextTab: (command) => {
      // Ctrl+PgDn 编辑区不处理（方案按键表）；仅 Ctrl+Tab 族走最近使用切换
      if (command.via === 'page') return
      blurWebviewFocus()
      triggerWorkbenchMru(false)
    },
    prevTab: (command) => {
      if (command.via === 'page') return
      blurWebviewFocus()
      triggerWorkbenchMru(true)
    },
    selectTab: () => {
      // 编辑区不处理 Ctrl+1…9（方案按键表）
    }
  }

  return (
    <div
      className="absolute inset-0 z-10 bg-white dark:bg-gray-900"
      style={{ display: surfaceVisible ? undefined : 'none' }}
      data-editor-web-host={EDITOR_BROWSER_PANE_KEY}
    >
      <KbBrowserSurface
        paneId={EDITOR_BROWSER_PANE_KEY}
        binding={binding}
        pane={pane}
        surfaceVisible={surfaceVisible}
        compactStartPage={false}
        commandHostHandlers={commandHostHandlers}
        onLoadingTabsChange={handleLoadingTabsChange}
        onAudibleTabsChange={handleAudibleTabsChange}
      />
    </div>
  )
}

// 加载/发声集桥接：KbBrowserSurface 的运行时投影写入 workbenchStore，
// 供 WorkbenchTabBar 渲染转圈与喇叭（P0-6/P0-7）；浅比较在 store 侧完成。
const handleLoadingTabsChange = (map: Record<string, boolean>): void => {
  useWorkbenchStore.getState().setEditorWebLoading(map)
}
const handleAudibleTabsChange = (map: Record<string, boolean>): void => {
  useWorkbenchStore.getState().setEditorWebAudible(map)
}

/**
 * 把焦点从聚焦中的 webview 移回宿主文档：webview 的 blur() 会让 Chromium
 * 把焦点交还宿主进程，此后 keydown/keyup 正常派发到 window 监听。
 */
function blurWebviewFocus(): void {
  const active = document.activeElement
  if (active && active.tagName === 'WEBVIEW') {
    const el = active as HTMLElement
    el.blur()
  }
  if (document.body) document.body.focus()
}

const WorkbenchWebTabsHost = memo(WorkbenchWebTabsHostInner)
export default WorkbenchWebTabsHost
