// 知识库侧边栏槽位容器（redesign 核心：槽位与类型解耦）
//
// 类型切换 = 保活切换：槽位内每种已用过的类型各挂载一份内容实例，
// 切换时只切 display——网页 AI 的会话/草稿、浏览器标签、Agent 会话、
// 导图编辑状态全部原位保留。这是与自由组合「更换类型=置换」的刻意分野。
//
// chrome 注入而非自持：徽章与分栏/关闭按钮注入到各类型内容自己的头部行
//（单行高密度，对齐原型）；本容器负责组装、显隐与最近导图槽位打点。
import { memo, useEffect, useMemo, useState } from 'react'
import { useWorkbenchStore, type KbSlotId, type KbSlotType } from '../../store/workbenchStore'
import WorkbenchAiSidebar from './WorkbenchAiSidebar'
import KbAgentSlotContent from './KbAgentSlotContent'
import KbBrowserSlotContent from './KbBrowserSlotContent'
import KbTerminalSlotContent from './KbTerminalSlotContent'
import WorkbenchMindmapPanel from './WorkbenchMindmapPanel'
import { KbTypeBadge, KbSlotActions } from './KbSidebarSlotChrome'

interface KbSidebarSlotProps {
  slotId: KbSlotId
  type: KbSlotType
  isActive?: boolean
  /** 侧边栏整体可见性（开合总开关）；false 时容器 display:none，内容实例保活 */
  sidebarVisible: boolean
}

const ALL_TYPES: KbSlotType[] = ['ai', 'agent', 'browser', 'mindmap', 'terminal']

function KbSidebarSlotInner({ slotId, type, isActive = true, sidebarVisible }: KbSidebarSlotProps): JSX.Element {
  // 该槽位历史用过的类型集合：切换只增不减，是保活的实现基础
  const [usedTypes, setUsedTypes] = useState<Set<KbSlotType>>(() => new Set([type]))
  if (!usedTypes.has(type)) {
    // render 期间调整 state（React 官方模式）：保证本次渲染内新类型即挂载，
    // 避免 effect 滞后一拍造成切型瞬间空白。
    setUsedTypes((prev) => {
      if (prev.has(type)) return prev
      const next = new Set(prev)
      next.add(type)
      return next
    })
  }

  const badge = useMemo(() => <KbTypeBadge slotId={slotId} type={type} darkChrome={type === 'terminal'} />, [slotId, type])
  const actions = useMemo(() => <KbSlotActions slotId={slotId} darkChrome={type === 'terminal'} />, [slotId, type])

  // focusSlotType 规则 1 的聚焦反馈：命中打点为一圈短暂 ring 高亮后淡出。
  // 消费的是「本槽位最新一次打点」，反复触发可重新点亮。
  const focusFlash = useWorkbenchStore((s) => s.focusFlash)
  const [flashOn, setFlashOn] = useState(false)
  useEffect(() => {
    if (!focusFlash || focusFlash.slotId !== slotId) return
    setFlashOn(true)
    const timer = window.setTimeout(() => setFlashOn(false), 900)
    return () => window.clearTimeout(timer)
  }, [focusFlash, slotId])

  return (
    <div
      className={`h-full min-w-0 flex-1 flex flex-col overflow-hidden relative transition-shadow duration-500 ${
        flashOn ? 'ring-2 ring-primary/70 ring-inset' : 'ring-0 ring-transparent'
      }`}
      data-kb-slot={slotId}
      data-kb-slot-type={type}
      onPointerDownCapture={() => {
        // 最近交互的导图槽位打点：双导图时 focusSlotType/生成路由落在这里
        if (type === 'mindmap') {
          const wb = useWorkbenchStore.getState()
          if (wb.lastMindmapSlot !== slotId) wb.setLastMindmapSlot(slotId)
        }
      }}
    >
      {ALL_TYPES.map((t) => {
        if (!usedTypes.has(t)) return null
        const shown = t === type
        const visible = shown && sidebarVisible && isActive
        return (
          <div
            key={t}
            className="h-full w-full min-h-0 flex flex-col"
            style={{ display: shown ? 'flex' : 'none' }}
          >
            {t === 'ai' && (
              <WorkbenchAiSidebar
                slotId={slotId}
                isActive={isActive}
                headerLeading={badge}
                headerActions={actions}
              />
            )}
            {t === 'agent' && (
              <KbAgentSlotContent
                slotId={slotId}
                isActive={isActive}
                visible={visible}
                headerLeading={badge}
                headerActions={actions}
              />
            )}
            {t === 'browser' && (
              <KbBrowserSlotContent
                slotId={slotId}
                headerLeading={badge}
                headerActions={actions}
              />
            )}
            {t === 'mindmap' && (
              <WorkbenchMindmapPanel
                isVisible={visible}
                headerLeading={badge}
                headerActions={actions}
              />
            )}
            {t === 'terminal' && (
              <KbTerminalSlotContent
                slotId={slotId}
                headerLeading={badge}
                headerActions={actions}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

export default memo(KbSidebarSlotInner)
