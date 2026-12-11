// 自由工作台页面：零重载渲染池 + Zen 快捷键 + 关闭确认收口
// 顶部胶囊在 Layout.tsx 标题栏中央挂载（free_workbench 模式），本页只承载主画布。
import { useEffect } from 'react'
import ConfirmModal from '../components/ConfirmModal'
import FreePanePool from '../components/free-workbench/runtime/FreePanePool'
import FreeUnifiedBar from '../components/free-workbench/chrome/FreeUnifiedBar'
import { FREE_PANE_TYPE_META, getFreePaneTitle } from '../components/free-workbench/freePaneConstants'
import { closeAgentPaneStore } from '../components/free-workbench/content/FreeAgentPaneContent'
import { touchWorkspaceOwnerAdapter } from '../components/free-workbench/workspaceOwnerAdapter'
import { disposeFilePaneStore } from '../store/workbenchStore'
import { useFreeWorkbenchStore } from '../store/freeWorkbenchStore'
import { useAppStore } from '../store/appStore'
import { matchBrowserShortcut } from '../../../shared/utils/browserShortcuts'
import { consumeGovernorHibernatedTab, getWebTabHandle } from '../services/webviewResourceGovernor'
import {
  getBrowserUsePaneWcId,
  waitForBrowserUsePaneWcId,
  waitForNextBrowserUsePaneWcId
} from '../services/browserUseBridge'

interface FreeWorkbenchPageProps {
  isActive: boolean
}

function FreeWorkbenchPage({ isActive }: FreeWorkbenchPageProps): JSX.Element {
  const init = useFreeWorkbenchStore((s) => s.init)
  const confirmRequest = useFreeWorkbenchStore((s) => s.confirmRequest)
  const setConfirmRequest = useFreeWorkbenchStore((s) => s.setConfirmRequest)

  useEffect(() => {
    void init()
  }, [init])

  // browseruse:create-pane 仲裁应答（契约第三节）：main 侧面板创建请求在自由工作台落地。
  // 语义决策：
  // - 仅 productMode === 'free_workbench' 时受理（其他模式静默不答）。
  //   仲裁只能有一方应答：文档工作台模式下由 WorkbenchPage 落地到侧边浏览器槽位，
  //   两边同时应答时先到者生效，错误应答会抢占成功路径。
  // - 创建走最小路径：diff 识别 addPane('web') 产生的新面板 id（store 无回返值的既有形态）。
  //   契约措辞 type='browser' 即 web 面板——FreePaneType 无 browser 成员，
  //   browser/ai 的区分在 webview 登记层（registerWebviewType/browseruse 注册表）。
  // - 初始 url：载荷携带时导航首标签（tab 有 url 才会挂载实体 webview，随后产生 wcId）；
  //   未携带则面板保持默认起始页（无 webview 可等），立即回执仅含 paneId（契约允许 wcId 可选）。
  // - wcId 等待超时（6s，小于 main 侧 8s 仲裁上限）回执 error 并附 paneId，main 可决定清理。
  // 监听全程挂载（页面隐藏期间也应答），不随 isActive 卸载——按 productMode 路由而非前台态。
  useEffect(() => {
    const unsubscribe = window.api.onBrowserUseCreatePane(({ requestId, url }) => {
      const reply = (payload: { paneId?: string; wcId?: number; error?: string }): void => {
        void window.api
          .browserUsePaneCreated({ requestId, ...payload })
          .catch(() => undefined)
      }
      if (useAppStore.getState().productMode !== 'free_workbench') return
      const state = useFreeWorkbenchStore.getState()
      const beforeIds = new Set(Object.keys(state.panes))
      state.addPane('web')
      const after = useFreeWorkbenchStore.getState()
      const newPaneId = Object.keys(after.panes).find((id) => !beforeIds.has(id))
      if (!newPaneId) {
        reply({ error: '面板创建失败：布局不可用或已达面板数量上限' })
        return
      }
      const pane = after.panes[newPaneId]
      const initialUrl = typeof url === 'string' ? url.trim() : ''
      if (!initialUrl) {
        // 起始页形态：无实体 webview，无 wcId 可等，直接回执面板身份
        reply({ paneId: newPaneId })
        return
      }
      if (pane?.type === 'web' && pane.tabs[0]) {
        after.webNavigateTab(newPaneId, pane.tabs[0].id, initialUrl, 'agent')
      }
      void waitForBrowserUsePaneWcId(newPaneId, 6000).then((wcId) => {
        if (wcId === null) {
          reply({ paneId: newPaneId, error: 'webview 就绪超时' })
        } else {
          reply({ paneId: newPaneId, wcId })
        }
      })
    })
    return unsubscribe
  }, [])

  // browseruse:open-ai-pane 仲裁应答：在自由工作台打开或同平台多开前台 AI 面板
  useEffect(() => {
    const unsubscribe = window.api.onBrowserUseOpenAiPane(({ requestId, platform, newPane }) => {
      const reply = (payload: { paneId?: string; wcId?: number; reused?: boolean; error?: string }): void => {
        void window.api
          .browserUseAiPaneOpened({ requestId, ...payload })
          .catch(() => undefined)
      }
      if (useAppStore.getState().productMode !== 'free_workbench') return
      const appState = useAppStore.getState()
      if (!appState.models.some((m) => m.id === platform)) {
        reply({ error: `未找到平台配置: ${platform}` })
        return
      }
      const state = useFreeWorkbenchStore.getState()
      if (!newPane) {
        const existing = Object.values(state.panes).find((p) => p.type === 'ai' && p.modelId === platform)
        if (existing) {
          state.setFocusedPane(existing.id)
          const ref = appState.webviewRefs.get(existing.id)
          if (ref && typeof ref.isHibernated === 'function' && ref.isHibernated()) {
            const wcPromise = waitForNextBrowserUsePaneWcId(existing.id, 8000)
            void ref.resume()
            void wcPromise.then((wcId) => {
              if (wcId === null) {
                reply({ paneId: existing.id, error: 'AI 面板唤醒超时' })
              } else {
                reply({ paneId: existing.id, wcId, reused: true })
              }
            })
            return
          }
          const readyWcId = getBrowserUsePaneWcId(existing.id)
          if (readyWcId !== undefined) {
            reply({ paneId: existing.id, wcId: readyWcId, reused: true })
            return
          }
          void waitForBrowserUsePaneWcId(existing.id, 8000).then((wcId) => {
            if (wcId === null) {
              reply({ paneId: existing.id, error: 'AI 面板 webview 就绪超时' })
            } else {
              reply({ paneId: existing.id, wcId, reused: true })
            }
          })
          return
        }
      }

      const beforeIds = new Set(Object.keys(state.panes))
      state.addPane('ai', platform)
      const after = useFreeWorkbenchStore.getState()
      const newPaneId = Object.keys(after.panes).find((id) => !beforeIds.has(id))
      if (!newPaneId) {
        reply({ error: 'AI 面板创建失败：布局不可用或已达面板数量上限' })
        return
      }
      void waitForBrowserUsePaneWcId(newPaneId, 8000).then((wcId) => {
        if (wcId === null) {
          reply({ paneId: newPaneId, error: 'AI 面板 webview 就绪超时' })
        } else {
          reply({ paneId: newPaneId, wcId, reused: false })
        }
      })
    })
    return unsubscribe
  }, [])

  // 回页自动唤醒：页面隐藏期间被 Governor 休眠（内存压力/容量淘汰）的面板恢复活跃。
  // 覆盖范围刻意收窄——ai 面板与 web 面板「当前活跃标签」：
  // 温备标签/预休眠还原面板（forceSleepOnce 名单）不在其列，前者属内存收敛的既定取舍
  // （LRU 救援链会在用户真正用到时唤醒），后者按设计必须等用户显式点击。
  // resume 幂等（未休眠即返回），isActive 每次翻正跑一遍无副作用。
  useEffect(() => {
    if (!isActive) return
    const fw = useFreeWorkbenchStore.getState()
    for (const pane of Object.values(fw.panes)) {
      if (pane.type === 'ai') {
        if (fw.forceSleepOncePaneIds.includes(pane.id)) continue
        const ref = useAppStore.getState().webviewRefs.get(pane.id)
        if (ref && typeof ref.isHibernated === 'function' && ref.isHibernated()) {
          void ref.resume()
        }
      } else if (pane.type === 'web' && pane.activeTabId) {
        const handle = getWebTabHandle(pane.id, pane.activeTabId)
        if (handle && handle.isHibernated()) {
          // 活跃标签回页唤醒即用户意图：消费 Governor 强休标记，
          // 避免后续 LRU 救援链因残留标记而持续拒绝救援该标签
          consumeGovernorHibernatedTab(pane.id, pane.activeTabId)
          void handle.resume()
        }
      }
    }
    // 批量唤醒可能使活跃数超上限，唤醒后补一轮容量裁决（可见面板豁免，
    // 只淘汰其他非豁免单位；活动任务期间 enforce 内部自动跳过）
    void useAppStore.getState().enforceWebviewCapacity()
  }, [isActive])

  // 聚焦联动：file 面板获得焦点时刷新 vault owner 活跃时间（下载落盘路由依据，6.2）。
  // 经 zustand subscribe 监听 activeFocusedPaneId 变化，仅 file 类型且已绑定 vault 时触发。
  useEffect(() => {
    let lastKey = ''
    const check = (): void => {
      const state = useFreeWorkbenchStore.getState()
      const focusedId = state.activeFocusedPaneId
      if (!focusedId) return
      const pane = state.panes[focusedId]
      if (!pane || pane.type !== 'file' || !pane.vaultPath) return
      const key = `${focusedId}::${pane.vaultPath}`
      if (key === lastKey) return
      lastKey = key
      void touchWorkspaceOwnerAdapter(pane.vaultPath, focusedId)
    }
    check()
    return useFreeWorkbenchStore.subscribe((state, prev) => {
      if (
        state.activeFocusedPaneId !== prev.activeFocusedPaneId ||
        state.panes !== prev.panes
      ) {
        check()
      }
    })
  }, [])

  // Zen 临时最大化：Ctrl+Shift+M 切换焦点面板，Esc 还原；不改变持久化树
  useEffect(() => {
    if (!isActive) return
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const inEditable = Boolean(
        // 合成事件或可访问性事件可能以 window/document 为 target，二者没有 closest；
        // 仅真实元素 target 才做可编辑区判断
        target instanceof Element &&
          target.closest('input, textarea, [contenteditable="true"]')
      )
      if (event.key === 'Escape') {
        const state = useFreeWorkbenchStore.getState()
        if (state.confirmRequest) return
        if (state.maximizedPaneId) {
          event.preventDefault()
          state.clearMaximize()
        }
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'M' || event.key === 'm')) {
        if (inEditable) return
        event.preventDefault()
        const state = useFreeWorkbenchStore.getState()
        if (state.maximizedPaneId) {
          state.clearMaximize()
          return
        }
        const focusId = state.activeFocusedPaneId
        const fallbackId = focusId && state.panes[focusId] ? focusId : Object.keys(state.panes)[0]
        if (fallbackId) state.toggleMaximize(fallbackId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive])

  // 焦点快捷键路由（P0-1 宿主通道）：浏览器快捷键全集统一匹配后路由至最后聚焦的 web 面板——
  // - matchBrowserShortcut(…, 'host') 一条规则覆盖 Ctrl+T/W/Tab/1…9/L/R/F5/D/F12/zoom/Ctrl+F 等，
  //   与 webview 内按键（主进程保留键 + guest 页面优先键）共用同一命令执行链；
  // - file 面板自身已按 isFocused 门控实现 Ctrl+S/W/F/N/O（WorkbenchEditor/WorkbenchTabBar），
  //   本层只处理 web 面板，避免与 file 双触发；
  // - ai 面板的 Ctrl+F 走 WebviewFindBar 既有通道，不在本层拦截；
  // - 分发收敛为单一 free-web-command 自定义事件（替代旧的 zoom/close-tab/open-find 三事件），
  //   FreeWebPaneContent 的 useBrowserCommands 按 paneId 认领执行。
  useEffect(() => {
    if (!isActive) return
    const onKeyDownCapture = (event: KeyboardEvent): void => {
      const state = useFreeWorkbenchStore.getState()
      if (state.confirmRequest) return
      const focusId = state.activeFocusedPaneId
      if (!focusId) return
      const pane = state.panes[focusId]
      if (!pane || pane.type !== 'web') return
      const command = matchBrowserShortcut(
        {
          key: event.key,
          code: event.code,
          control: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey
        },
        'host'
      )
      if (!command) return
      event.preventDefault()
      event.stopPropagation()
      // 按住 F5/Ctrl+R 不连续刷新（与 guest 页面优先通道的 repeat 过滤对齐）
      if (event.repeat && command.type === 'reload') return
      window.dispatchEvent(
        new CustomEvent('free-web-command', { detail: { paneId: focusId, command } })
      )
    }
    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [isActive])

  const confirmMeta = (() => {
    if (!confirmRequest) return null
    const state = useFreeWorkbenchStore.getState()
    if (confirmRequest.kind === 'closePane') {
      const pane = state.panes[confirmRequest.id]
      if (!pane) return null
      const isHot = pane.type === 'ai' && useAppStore.getState().isFreePaneHot(pane.id)
      return {
        title: '关闭窗口',
        message: isHot
          ? `「${getFreePaneTitle(pane)}」正在生成回复或同步会话地址。关闭前会先把已生成的内容保存到历史记录，其余 AI 窗口不受影响。`
          : `确定关闭「${getFreePaneTitle(pane)}」吗？关闭后当前窗口内的临时状态将不会保留。`,
        confirmText: '确认关闭',
        onConfirm: async () => {
          // 局部抢救脱钩（3.2(2)）：先抢救落盘并将该 paneId 标记 detached，
          // 再冲刷销毁类型化 store、移出布局；其余面板继续采集不受影响。
          if (pane.type === 'ai') {
            await useAppStore.getState().detachFreePane(pane.id).catch(() => undefined)
          }
          // 关闭清理链路：先冲刷销毁类型化 store（owner 引用计数/写租约/pin 均由其内部释放），
          // 再从布局树移除面板；随后组件 unmount 的兜底 dispose 因实例已摘除而自然空转。
          if (pane.type === 'file') {
            disposeFilePaneStore(pane.id)
          } else if (pane.type === 'agent') {
            closeAgentPaneStore(pane.id)
          }
          useFreeWorkbenchStore.getState().closePane(confirmRequest.id)
        }
      }
    }
    if (confirmRequest.kind === 'changePaneType') {
      // 更换类型（右键菜单）：原位内容置换，二次确认后走与关闭一致的清理链——
      // 热区抢救（store 内数据层自救幂等）→ 类型化 store 冲刷销毁 → changePaneType 置换。
      // 目标类型无面板时（并发关闭/已置换）安全落空，changePaneType 内部重读校验。
      const pane = state.panes[confirmRequest.id]
      const targetType = confirmRequest.targetType
      if (!pane || !targetType || pane.type === targetType) return null
      const isHot = pane.type === 'ai' && useAppStore.getState().isFreePaneHot(pane.id)
      const targetLabel = FREE_PANE_TYPE_META[targetType].label
      return {
        title: '更换类型',
        message: isHot
          ? `「${getFreePaneTitle(pane)}」正在生成回复或同步会话地址。更换为${targetLabel}面板前会先把已生成的内容保存到历史记录，但当前窗口内的其他临时状态（对话页、标签、绑定等）将不会保留。`
          : `确定把「${getFreePaneTitle(pane)}」更换为${targetLabel}面板吗？更换后当前窗口内的临时状态将不会保留。`,
        confirmText: '确认更换',
        onConfirm: async () => {
          if (pane.type === 'ai') {
            await useAppStore.getState().detachFreePane(pane.id).catch(() => undefined)
          }
          if (pane.type === 'file') {
            disposeFilePaneStore(pane.id)
          } else if (pane.type === 'agent') {
            closeAgentPaneStore(pane.id)
          }
          void useFreeWorkbenchStore.getState().changePaneType(confirmRequest.id, targetType)
        }
      }
    }
    const preset = state.presets.find((p) => p.id === confirmRequest.id)
    if (!preset) return null
    return {
      title: '删除布局配置',
      message: `确定删除「${preset.name}」吗？`,
      confirmText: '确认删除',
      onConfirm: () => {
        useFreeWorkbenchStore.getState().deletePreset(confirmRequest.id)
      }
    }
  })()

  return (
    <div className="h-full w-full flex flex-col px-1 pt-0 pb-2 overflow-hidden">
      <FreePanePool />
      <FreeUnifiedBar />
      {confirmRequest && confirmMeta && (
        <ConfirmModal
          isOpen={true}
          title={confirmMeta.title}
          message={confirmMeta.message}
          confirmText={confirmMeta.confirmText}
          type="danger"
          onConfirm={() => {
            confirmMeta.onConfirm()
            setConfirmRequest(null)
          }}
          onCancel={() => setConfirmRequest(null)}
        />
      )}
    </div>
  )
}

export default FreeWorkbenchPage
