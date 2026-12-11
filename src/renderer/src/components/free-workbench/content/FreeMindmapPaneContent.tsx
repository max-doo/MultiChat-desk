// 自由工作台思维导图面板内容：vault 绑定（ownerId 引用计数）+ MindmapWorkspace 内芯适配。
//
// 设计契约（docs/workbench/mindmap-decoupled-panel-design.md 6.2/6.5/6.6）：
// - vault 初始取布局内第一个 file 面板的工作区（createPaneOfType 侧 findPreferredVaultPath）；
//   头部切换 vault 时以 paneId 为 ownerId 登记/注销 workspaceOwnerAdapter——
//   mindmap 面板扫描 vault 导图依赖 watcher 与扫描缓存，不复用 ownerId 模型
//   会被 isAuthorizedWorkspaceRoot 拒绝（未授权 vault 的直接读写 IPC 拿不到扫描结果）；
// - 生成来源采集：AI 面板来源经 appStore.webviewRefs[paneId] 取引用（与 MainPage 抢占队列同键），
//   休眠面板（hibernatedSnapshot 存在）不提供来源选择——内芯侧按 hibernated 标记置灰；
//   浏览器面板的已打开标签按 store 元数据汇总，生成时复用 webclip 抓取为 TXT；
// - 打开来源：文档优先同 vault 的 file 面板打开（无匹配面板时给瞬态提示）；
//   会话 URL 优先加载进平台匹配的 ai 面板，否则系统浏览器兜底。
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import MindmapWorkspace, { type MindmapWebSource } from '../../MindmapWorkspace'
import type { FreeMindmapPaneState } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../../../store/freeWorkbenchStore'
import { useAppStore } from '../../../store/appStore'
import { getOrCreateFilePaneStore } from '../../../store/workbenchStore'
import { activateWorkspaceOwnerAdapter, releaseWorkspaceOwnerAdapter } from '../workspaceOwnerAdapter'
import { openConversationInLayout } from '../openConversationInLayout'

export interface FreeMindmapPaneContentProps {
  pane: FreeMindmapPaneState
  onPaneStatePatch?: (paneId: string, patch: Partial<Omit<FreeMindmapPaneState, 'id' | 'type'>>) => void
  onDragPointerDown?: (event: React.PointerEvent) => void
}

function normalizeRootCompare(value: string | null | undefined): string {
  return (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function FreeMindmapPaneContent({ pane, onPaneStatePatch, onDragPointerDown }: FreeMindmapPaneContentProps): JSX.Element {
  const vaultPath = pane.vaultPath

  // ── vault ownerId 引用计数：绑定/切换登记，unmount/切换注销 ──
  // 激活是异步授权：扫描首跑必须等授权落地，否则切换瞬间库列表因未授权闪空。
  const [vaultReady, setVaultReady] = useState<string | null>(null)
  useEffect(() => {
    if (!vaultPath) { setVaultReady(null); return }
    setVaultReady(null)
    let alive = true
    void activateWorkspaceOwnerAdapter(vaultPath, pane.id).then(() => {
      if (alive) setVaultReady(vaultPath)
    })
    return () => {
      alive = false
      void releaseWorkspaceOwnerAdapter(vaultPath, pane.id)
    }
  }, [vaultPath, pane.id])

  // ── 布局内 AI 面板来源清单（含休眠标记）──
  const panes = useFreeWorkbenchStore((state) => state.panes)

  // ── 懒自动跟随：未绑定且未被用户手动覆盖时，跟随布局内第一个带工作区的 file/agent 面板绑定一次 ──
  useEffect(() => {
    if (vaultPath || pane.vaultManualOverride || !onPaneStatePatch) return
    for (const item of Object.values(panes)) {
      if (item.id === pane.id) continue
      if ((item.type === 'file' || item.type === 'agent') && 'vaultPath' in item && item.vaultPath) {
        onPaneStatePatch(pane.id, { vaultPath: item.vaultPath })
        return
      }
    }
  }, [vaultPath, pane.vaultManualOverride, panes, pane.id, onPaneStatePatch])
  const models = useAppStore((state) => state.models)
  const aiSources = useMemo(() => {
    return Object.values(panes)
      .filter((item) => item.type === 'ai')
      .map((item) => ({
        paneId: item.id,
        modelId: item.modelId,
        modelName: models.find((entry) => entry.id === item.modelId)?.name || item.modelId,
        hibernated: Boolean(item.hibernatedSnapshot)
      }))
  }, [panes, models])
  const webSources = useMemo<MindmapWebSource[]>(() => {
    const sources: MindmapWebSource[] = []
    for (const item of Object.values(panes)) {
      if (item.type !== 'web') continue
      for (const tab of item.tabs) {
        if (!/^https?:\/\//i.test(tab.url)) continue
        sources.push({
          paneId: item.id,
          tabId: tab.id,
          title: tab.title,
          url: tab.url,
          hibernated: tab.isHibernated
        })
      }
    }
    return sources
  }, [panes])

  // ── 布局内全部工作区根：导图内芯的文档来源枚举覆盖这些 vault（任一工作区的文档均可选） ──
  const extraVaultRoots = useMemo(() => {
    const list: string[] = []
    for (const item of Object.values(panes)) {
      if (item.id === pane.id) continue
      const path = 'vaultPath' in item ? item.vaultPath : null
      if (path && !list.some(existing => normalizeRootCompare(existing) === normalizeRootCompare(path))) {
        list.push(path)
      }
    }
    return list
  }, [panes, pane.id])

  // ── 打开会话 URL：优先布局内平台匹配的 ai 面板加载，否则系统浏览器 ──
  const [hint, setHint] = useState('')
  const showHint = useCallback((message: string): void => {
    setHint(message)
    window.setTimeout(() => setHint((current) => (current === message ? '' : current)), 3200)
  }, [])
  const onOpenConversationUrl = useCallback((url: string): void => {
    const result = openConversationInLayout(url)
    if (result === 'pane-limit') {
      showHint('面板数量已达上限，已在浏览器中打开')
      void window.api.openExternal(url)
    } else if (result === 'browser') {
      void window.api.openExternal(url)
    }
  }, [showHint])

  // ── 打开文档：优先同 vault 的 file 面板打开；无匹配面板时提示 ──
  const onOpenDocument = useCallback((relativePath: string, vaultRoot: string): void => {
    const state = useFreeWorkbenchStore.getState()
    const filePane = selectOrderedPanes(state).find((item) =>
      item.type === 'file' && normalizeRootCompare(item.vaultPath) === normalizeRootCompare(vaultRoot)
    )
    if (!filePane) {
      showHint('布局内没有绑定该工作区的文件面板')
      return
    }
    const storeApi = getOrCreateFilePaneStore(filePane.id)
    void storeApi.getState().openFile(relativePath)
    state.setFocusedPane(filePane.id)
  }, [showHint])

  // ── 活动导图持久化到面板状态（重启恢复）──
  const onActiveMindmapChange = useCallback((id: string | null): void => {
    if (pane.activeMindmapId === id) return
    onPaneStatePatch?.(pane.id, { activeMindmapId: id })
  }, [pane.id, pane.activeMindmapId, onPaneStatePatch])

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {hint ? (
        <div className="px-3 py-1 border-b border-amber-200 bg-amber-50 dark:bg-amber-950/30 text-caption text-amber-700 dark:text-amber-300 shrink-0">
          {hint}
        </div>
      ) : null}
      <MindmapWorkspace
        paneId={pane.id}
        onDragPointerDown={onDragPointerDown}
        vaultRoot={vaultReady}
        aiSources={aiSources}
        webSources={webSources}
        extraVaultRoots={extraVaultRoots}
        onOpenConversationUrl={onOpenConversationUrl}
        onOpenDocument={onOpenDocument}
        activeMindmapId={pane.activeMindmapId}
        onActiveMindmapChange={onActiveMindmapChange}
        libraryOpen={pane.libraryOpen}
        libraryWidth={pane.libraryWidth}
        onLibraryWidthChange={(width) => onPaneStatePatch?.(pane.id, { libraryWidth: width })}
      />
    </div>
  )
}

export default memo(FreeMindmapPaneContent)
