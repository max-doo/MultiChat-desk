// 知识库侧边栏「浏览器」类型内容（redesign）
//
// 复用自由工作台 web 栈下层件（FreeWebTabStrip/FreeWebTabView/useWebTabLRU），
// 状态落在 workbenchStore 槽位切片（kbBrowserSlotStore 适配）：
// 多标签 + LRU 温备 + 缩放记忆 + 外链面板内导航全套继承；
// 与自由面板的能力差只有两处刻意裁剪：无面板最大化（槽位无 Zen 语义）、
// 无 Ctrl+W/F 焦点路由（知识库无 free 的焦点分发基建）。
//
// 实现形态（编辑区网页标签 redesign）：除标签条以外的全部浏览器界面
// 已抽为共享组件 KbBrowserSurface，本组件只负责槽位专属的绑定/pane 组装
// 与标签条注入（含「移到编辑区」菜单项接线）。
import {
  memo,
  useCallback,
  useEffect,
  useMemo
} from 'react'
import type { FreeWebPaneState, FreeWebTab } from '../../../../shared/types/freeWorkbench'
import type { KbSlotId } from '../../store/workbenchStore'
import { useWorkbenchStore } from '../../store/workbenchStore'
import FreeWebTabStrip from '../free/web/FreeWebTabStrip'
import { createKbBrowserBinding, ensureKbBrowserSeeded, kbBrowserPaneKey } from './kbBrowserSlotStore'
import KbBrowserSurface from './KbBrowserSurface'

interface KbBrowserSlotContentProps {
  slotId: KbSlotId
  /** 槽位 chrome 注入：类型徽章（标签条最左侧） */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（标签条右侧操作位） */
  headerActions?: React.ReactNode
}

function KbBrowserSlotContentInner({
  slotId,
  headerLeading,
  headerActions
}: KbBrowserSlotContentProps): JSX.Element {
  const snapshot = useWorkbenchStore((s) => s.slotBrowser[slotId])

  // 首次转浏览器类型播种空白起始页（幂等，strict-mode 双调用安全）
  useEffect(() => {
    ensureKbBrowserSeeded(slotId)
  }, [slotId])

  // binding 引用固定：slotId 不变即稳定，LRU/标签视图的 effect 不反复重跑
  const binding = useMemo(() => createKbBrowserBinding(slotId), [slotId])
  const paneId = useMemo(() => kbBrowserPaneKey(slotId), [slotId])

  // FreeWebPaneState 形状适配：type:'web' 仅类型系统需要，内容即快照本身
  const pane = useMemo<FreeWebPaneState>(
    () => ({
      id: paneId,
      type: 'web',
      tabs: snapshot?.tabs ?? [],
      activeTabId: snapshot?.activeTabId ?? ''
    }),
    [paneId, snapshot]
  )

  // 「移到编辑区」：用同一网址在编辑区新开网页标签；
  // 槽位还有多个标签时关闭源标签，只剩这一个时把它导航回起始页（槽位不被关闭）。
  // 网页会重新加载，登录态因共享 Session 保留，页面内未提交的状态不保留。
  const handleMoveToEditor = useCallback(
    (tab: FreeWebTab): void => {
      const url = tab.url
      if (!url) return
      useWorkbenchStore.getState().openWebTab(url)
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      if (paneNow.tabs.length > 1) {
        binding.actions.webCloseTab(tab.id)
      } else {
        binding.actions.webNavigateTab(tab.id, '', 'user')
      }
    },
    [binding]
  )

  return (
    <KbBrowserSurface
      paneId={paneId}
      binding={binding}
      pane={pane}
      surfaceVisible={true}
      compactStartPage={true}
      renderTabStrip={({ favicons, audibleTabs, getTabHandle, onTabFaviconError }) => (
        <FreeWebTabStrip
          paneId={paneId}
          pane={pane}
          favicons={favicons}
          audibleTabs={audibleTabs}
          onTabFaviconError={onTabFaviconError}
          headerLeading={headerLeading}
          headerActions={headerActions}
          kbCompactHeader={true}
          getTabHandle={getTabHandle}
          onMoveToEditor={handleMoveToEditor}
        />
      )}
    />
  )
}

const KbBrowserSlotContent = memo(KbBrowserSlotContentInner)
export default KbBrowserSlotContent
