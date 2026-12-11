/**
 * 在自由工作台布局内打开会话 URL（导图来源 chip 等场景的共享路由）：
 * 1. 已有平台匹配的 ai 面板：live 的直接导航，休眠的更新快照后唤醒；
 * 2. 无匹配面板：新建对应平台的 ai 面板，用休眠快照通道把目标会话作为初始页面
 *    （dom-ready 后自动唤醒加载）；
 * 3. 平台不在模型目录或面板数量达上限：退化系统浏览器。
 * 不默认跳系统浏览器——来源会话的采集/追问能力只在 ai 面板里成立。
 * 该 helper 只应在自由工作台上下文调用；布局未初始化（legacy 窗口）时按无匹配处理。
 */
import { useAppStore } from '../../store/appStore'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../../store/freeWorkbenchStore'

export type OpenConversationInLayoutResult = 'opened' | 'browser' | 'pane-limit'

export function openConversationInLayout(url: string): OpenConversationInLayoutResult {
  const hostOf = (value: string): string => {
    try { return new URL(value).host.replace(/^www\./, '') } catch { return '' }
  }
  const host = hostOf(url)
  const appStoreState = useAppStore.getState()
  const state = useFreeWorkbenchStore.getState()
  const hostMatches = (modelUrl: string): boolean => !!host && hostOf(modelUrl) === host
  const aiPane = selectOrderedPanes(state).find((item) => {
    if (item.type !== 'ai') return false
    const model = appStoreState.models.find((entry) => entry.id === item.modelId)
    return model ? hostMatches(model.url) : false
  })
  if (aiPane && aiPane.type === 'ai') {
    const ref = appStoreState.webviewRefs.get(aiPane.id)
    if (aiPane.hibernatedSnapshot) {
      // 休眠面板：更新快照 URL 后直接唤醒，resume 会按快照加载目标会话。
      state.commitAiHibernatedSnapshot(aiPane.id, { url, draft: aiPane.hibernatedSnapshot.draft || '' })
      void ref?.resume()
    } else if (ref) {
      ref.loadURL(url)
    } else {
      // 面板存在但 webview 尚未挂载（卡片重挂载的瞬态）：短轮询等待 ref 注册后加载，
      // 超时兜底快照通道（休眠卡片重挂载时 dom-ready 自动唤醒会读取快照）。
      void (async (): Promise<void> => {
        for (let attempt = 0; attempt < 20; attempt++) {
          const retryRef = useAppStore.getState().webviewRefs.get(aiPane.id)
          if (retryRef) {
            retryRef.loadURL(url)
            return
          }
          await new Promise(resolve => window.setTimeout(resolve, 100))
        }
        useFreeWorkbenchStore.getState().commitAiHibernatedSnapshot(aiPane.id, { url, draft: '' })
      })()
    }
    state.setFocusedPane(aiPane.id)
    return 'opened'
  }
  // 布局内没有平台匹配的 ai 面板：新建一个对应平台的 ai 面板。
  const model = appStoreState.models.find((entry) => hostMatches(entry.url))
  if (!model || !state.layout) return 'browser'
  const before = new Set(Object.keys(state.panes))
  state.addPane('ai', model.id)
  const after = useFreeWorkbenchStore.getState()
  const createdId = Object.keys(after.panes).find((id) => !before.has(id))
  if (!createdId) return 'pane-limit'
  after.commitAiHibernatedSnapshot(createdId, { url, draft: '' })
  return 'opened'
}
