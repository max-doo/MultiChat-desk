// 知识库侧边栏「浏览器」面板内容（主/副双栏 redesign）
//
// 复用自由工作台 web 栈下层件（FreeWebTabStrip/FreeWebTabView/useWebTabLRU），
// 状态落在 workbenchStore 面板切片（kbBrowserPanelStore 适配）：
// 多标签 + LRU 温备 + 缩放记忆 + 外链面板内导航全套继承；
// 快捷键经 KbBrowserSurface 根节点 onKeyDown 宿主通道处理（P0-1），
// 与自由面板的能力差只剩刻意裁剪：无面板最大化、无缩放弹层全屏按钮。
//
// 面板实例模型下组件不再接收槽位 chrome 注入：主栏统一 chrome 由
// 面板实例模型下的 chrome 注入位：类型徽章/分栏/关闭按钮由 KbSidebarPanelsHost 经 headerLeading/headerActions 注入
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  type ReactNode
} from 'react'
import type { FreeWebPaneState, FreeWebTab } from '../../../../../../shared/types/freeWorkbench'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import FreeWebTabStrip from '../../../free/web/FreeWebTabStrip'
import { createKbBrowserBinding, ensureKbBrowserSeeded, kbBrowserPaneKey } from './kbBrowserPanelStore'
import { moveEditorWebTabToKbBrowser, moveKbBrowserTabToEditor } from '../../kbBrowserTabMove'
import KbBrowserSurface from '../../KbBrowserSurface'

interface KbBrowserPanelContentProps {
  panelId: string
  /** 面板可见性（位置态派生）：注销隐藏实例的 browser-use 目标登记，
   *  Agent 无法在后台操作用户看不到的页面；webview 本身保持挂载保活 */
  visible: boolean
  /** 头部左侧注入位（主栏=类型徽章） */
  headerLeading?: ReactNode
  /** 头部右侧注入位（主栏=分栏/折叠，副栏=关闭面板） */
  headerActions?: ReactNode
}

function KbBrowserPanelContentInner({ panelId, visible, headerLeading, headerActions }: KbBrowserPanelContentProps): JSX.Element {
  const snapshot = useWorkbenchStore((s) => s.panelBrowser[panelId])

  // 面板首次创建时播种空白起始页（幂等，strict-mode 双调用安全）
  useEffect(() => {
    ensureKbBrowserSeeded(panelId)
  }, [panelId])

  // binding 引用固定：panelId 不变即稳定，LRU/标签视图的 effect 不反复重跑
  const binding = useMemo(() => createKbBrowserBinding(panelId), [panelId])
  const paneId = useMemo(() => kbBrowserPaneKey(panelId), [panelId])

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

  // 「移到编辑区」（右键菜单/拖拽落位同一编排）：用同一网址在编辑区新开网页标签，
  // 标题/图标/缩放随快照延续；面板还有多个标签时关闭源标签，
  // 只剩这一个时把它导航回起始页（面板不被关闭）。
  const handleMoveToEditor = useCallback(
    (tab: FreeWebTab): void => {
      moveKbBrowserTabToEditor(tab.id)
    },
    []
  )

  // 反向移动：编辑区网页标签拖进本面板标签条（与「移到侧边栏」菜单同一编排），
  // insertIndex 由标签条按落点半区换算
  const handleEditorWebTabDrop = useCallback(
    (editorTabPath: string, insertIndex: number): void => {
      moveEditorWebTabToKbBrowser(editorTabPath, panelId, insertIndex)
    },
    [panelId]
  )

  return (
    <KbBrowserSurface
      paneId={paneId}
      binding={binding}
      pane={pane}
      surfaceVisible={visible}
      compactStartPage={true}
      renderTabStrip={({ favicons, audibleTabs, loadingTabs, getTabHandle, onTabFaviconError }) => (
        <FreeWebTabStrip
          paneId={paneId}
          pane={pane}
          favicons={favicons}
          audibleTabs={audibleTabs}
          loadingTabs={loadingTabs}
          onTabFaviconError={onTabFaviconError}
          kbCompactHeader={true}
          getTabHandle={getTabHandle}
          onMoveToEditor={handleMoveToEditor}
          onEditorWebTabDrop={handleEditorWebTabDrop}
          headerLeading={headerLeading}
          headerActions={headerActions}
        />
      )}
    />
  )
}

const KbBrowserPanelContent = memo(KbBrowserPanelContentInner)
export default KbBrowserPanelContent
