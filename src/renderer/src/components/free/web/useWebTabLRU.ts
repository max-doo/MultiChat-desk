// 浏览器面板标签 LRU 温备生命周期管理（设计文档 7.1 第二行，纯 renderer 实现）
//
// 策略：单 web 面板内仅「当前活跃标签 + 最近 2 个温备标签」持有实体 <webview>，
// 其余标签真卸载（React 不渲染 webview），只保留 url/title/scrollY 元数据快照。
// 温备标签即最近两个活跃过的标签，经 activeTrack 的短数组维护（A→B→C 来回切不重载）。
//
// 卸载流程（防抖 + 复核）：
//   标签退出实驻集合 → 延迟 EVICT_DELAY_MS → 复核仍非实驻且未休眠 →
//   调用该标签 FreeWebTabView 暴露的 suspend()（写入 store 快照 + 导航 about:blank）→
//   store 标记 isHibernated → 渲染层随之卸载 webview。
// 防抖意义：快速来回切换时避免刚回到标签又被进行中的 suspend 撕毁页面。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FreeWebPaneState } from '../../../../../shared/types/freeWorkbench'
import {
  isGovernorHibernatedTab,
  registerWebTab,
  unregisterWebTab
} from '../../../services/webviewResourceGovernor'
import { useAppStore } from '../../../store/appStore'
import type { FreeWebTabViewHandle } from './FreeWebTabView'
import { useWebTabStoreBinding, type WebTabStoreBinding } from './webTabStoreContext'

const EVICT_DELAY_MS = 1200
/** 温备容量：活跃标签之外保留的最近活跃标签数（每面板最多 active+2 个实体 webview） */
const WARM_TAB_COUNT = 2

export interface WebTabLruResult {
  /** 实驻标签 id 集合（活跃 + 最近温备），仅供上层逻辑参考/调试 */
  liveIds: string[]
  /** 标签当前是否应渲染实体 <webview>（含 suspend 进行中的宽限期） */
  shouldMountTab: (tabId: string) => boolean
  /** 注册/注销标签实例句柄（供 suspend/resume 调用） */
  registerTabHandle: (tabId: string, handle: FreeWebTabViewHandle | null) => void
  /** 读取标签实例句柄（地址栏前进/后退/刷新用） */
  getTabHandle: (tabId: string) => FreeWebTabViewHandle | undefined
}

/**
 * bindingOverride：知识库槽位等宿主在 Provider 之外消费本 hook 时显式传入。
 * （React context 只向下传播——hook 与 Provider 同层时永远解析到 fallback，
 * 驱逐复核读不到 pane 即 abort，LRU 静默失效。）
 */
export function useWebTabLRU(pane: FreeWebPaneState, bindingOverride?: WebTabStoreBinding): WebTabLruResult {
  const contextBinding = useWebTabStoreBinding(pane.id)
  const binding = bindingOverride ?? contextBinding
  const handlesRef = useRef(new Map<string, FreeWebTabViewHandle>())
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  // 温备标签 = 最近两个活跃过的标签。用 React 官方「render 期间调整 state」模式追踪激活变迁：
  // 保证本次渲染内 liveIds 即包含正确的温备标签（effect 里再推进会滞后一个提交，
  // 导致温备标签被误排进卸载队列）。
  const [activeTrack, setActiveTrack] = useState<{ current: string | null; warm: string[] }>({
    current: pane.activeTabId,
    warm: []
  })
  if (activeTrack.current !== pane.activeTabId) {
    const warm = pane.activeTabId
      ? [activeTrack.current, ...activeTrack.warm]
          .filter((id): id is string => Boolean(id) && id !== pane.activeTabId)
          .slice(0, WARM_TAB_COUNT)
      : activeTrack.warm
    setActiveTrack({ current: pane.activeTabId, warm })
  }
  const warmTabIds = useMemo(() => {
    const ids: string[] = []
    for (const id of activeTrack.warm) {
      if (ids.length >= WARM_TAB_COUNT) break
      if (id === pane.activeTabId) continue
      if (!pane.tabs.some((t) => t.id === id)) continue
      ids.push(id)
    }
    return ids
  }, [activeTrack.warm, pane.activeTabId, pane.tabs])
  // 镜像到 ref，供卸载定时器复核时读取最新温备
  const warmTabIdsRef = useRef<string[]>(warmTabIds)
  warmTabIdsRef.current = warmTabIds

  const liveIds = useMemo(() => {
    const ids: string[] = []
    if (pane.activeTabId) ids.push(pane.activeTabId)
    for (const id of warmTabIds) {
      if (!ids.includes(id)) ids.push(id)
    }
    return ids
  }, [pane.activeTabId, warmTabIds])

  useEffect(() => {
    // 救援：实驻且已休眠的标签若实例仍挂载且已休眠（防抖窗口内被 suspend 撕到一半），就地唤醒。
    // isAutoResumePending 为 true 说明是新挂载实例，其唤醒由首个 dom-ready 自动驱动，不重复介入
    // （未附着的 webview 上直接 loadURL 会抛错，造成唤醒撕裂）。
    // Governor 内存压力强休的温备标签不被动救援——唤醒等于撤销刚执行的内存收敛；
    // 仅当用户显式点击激活该标签时（webActivateTab 消费强休标记）才恢复唤醒。
    for (const tabId of liveIds) {
      const tab = pane.tabs.find((t) => t.id === tabId)
      if (!tab?.isHibernated) continue
      const isActive = pane.activeTabId === tabId
      if (!isActive && isGovernorHibernatedTab(pane.id, tabId)) continue
      const handle = handlesRef.current.get(tabId)
      if (handle && handle.isHibernated() && !handle.isAutoResumePending()) {
        void handle.resume()
      }
    }

    // 为退出实驻集合、仍持有 webview（未休眠）的标签安排防抖卸载
    const scheduleEvict = (tabId: string): void => {
      if (timersRef.current.has(tabId)) return
      const timer = setTimeout(() => {
        timersRef.current.delete(tabId)
        const latestPane = binding.reader.getPane()
        if (!latestPane) return
        const latestTab = latestPane.tabs.find((t) => t.id === tabId)
        if (!latestTab || latestTab.isHibernated || !latestTab.url) return
        // 复核实驻集合：活跃或最近温备均豁免
        const stillLive =
          latestPane.activeTabId === tabId || warmTabIdsRef.current.includes(tabId)
        if (stillLive) return
        const handle = handlesRef.current.get(tabId)
        if (!handle) {
          // 实例不在（异常情况），直接落元数据保证可恢复
          binding.actions.webSetTabHibernation(tabId, true, {
            url: latestTab.url,
            scrollY: latestTab.hibernatedSnapshot?.scrollY
          })
          return
        }
        // 音频播放中豁免：休眠会中断后台播放（音乐/视频场景），推迟一个防抖周期后复核，
        // 播放结束后的下一轮复核自然回收——不引入额外状态监听
        if (handle.isAudible()) {
          scheduleEvict(tabId)
          return
        }
        // suspend 内含若干 executeJavaScript，页面忙循环时可能悬挂；
        // 超时兜底直接落快照（宁可丢滚动位置，也不让 webview 常驻泄漏）
        const suspendWithTimeout = Promise.race([
          handle.suspend(),
          new Promise<{ success: boolean; error?: string }>((resolve) =>
            setTimeout(() => resolve({ success: false, error: 'suspend timeout' }), 2500)
          )
        ])
        void suspendWithTimeout.then((result) => {
          const afterPane = binding.reader.getPane()
          if (!afterPane) return
          const afterTab = afterPane.tabs.find((t) => t.id === tabId)
          if (!afterTab || afterTab.isHibernated) return
          if (result?.success) return
          // suspend 失败（如渲染进程已崩）：保底落快照，宁可丢滚动也不丢页面入口
          binding.actions.webSetTabHibernation(tabId, true, {
            url: afterTab.url || latestTab.url,
            scrollY: afterTab.hibernatedSnapshot?.scrollY
          })
        })
      }, EVICT_DELAY_MS)
      timersRef.current.set(tabId, timer)
    }
    for (const tab of pane.tabs) {
      if (!tab.url || tab.isHibernated || liveIds.includes(tab.id)) continue
      if (!handlesRef.current.has(tab.id)) continue
      scheduleEvict(tab.id)
    }

    // 活跃变更收尾：取消重回实驻集合标签的待决卸载，再推进温备指针
    for (const tabId of liveIds) {
      const timer = timersRef.current.get(tabId)
      if (timer) {
        clearTimeout(timer)
        timersRef.current.delete(tabId)
      }
    }
  }, [liveIds, pane.id, pane.activeTabId, pane.tabs, binding])

  // 面板卸载/关闭时清理全部待决定时器
  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const stableRegisterTabHandle = useCallback(
    (tabId: string, handle: FreeWebTabViewHandle | null): void => {
      if (handle) {
        handlesRef.current.set(tabId, handle)
        // Governor 配额治理登记（7.1 统一配额池：web 标签不走 WebviewCard/webviewRefs 通道）
        registerWebTab(pane.id, tabId, handle)
      } else {
        handlesRef.current.delete(tabId)
        unregisterWebTab(pane.id, tabId)
      }
    },
    [pane.id]
  )

  const stableGetTabHandle = useCallback((tabId: string): FreeWebTabViewHandle | undefined => {
    return handlesRef.current.get(tabId)
  }, [])

  return {
    liveIds,
    shouldMountTab: (tabId) => {
      const tab = pane.tabs.find((t) => t.id === tabId)
      if (!tab || !tab.url) return false
      // 休眠标签在实驻集合中需要挂载以执行唤醒；非实驻已休眠标签真卸载
      if (liveIds.includes(tabId)) return true
      if (tab.isHibernated) return false
      // 未休眠非实驻：仅 suspend 进行中的宽限期（实例仍存在）保留挂载
      return handlesRef.current.has(tabId)
    },
    // 稳定引用仅为下游 memo 收益（FreeWebTabStrip 的 getTabHandle prop）；
    // 宿主侧 ref 回调仍是内联箭头、useImperativeHandle 句柄随渲染重建，
    // churn 无害：同一 commit 内摘除即重登记，注册表不会出现空窗期。
    registerTabHandle: stableRegisterTabHandle,
    // 右键菜单/地址栏消费：稳定引用供 FreeWebTabStrip memo 生效（本方法即主要受益点）
    getTabHandle: stableGetTabHandle
  }
}

/** 标签活跃打点（LRU 裁决依据）：切到该标签即刷新活跃时间 */
export function touchWebTabActivity(paneId: string, tabId: string): void {
  useAppStore.getState().activeWebviewTimes.set(`${paneId}::${tabId}`, Date.now())
}
