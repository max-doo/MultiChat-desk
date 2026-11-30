// 自由工作台 Agent 面板内容：按 paneId 实例化会话 store，即插即用。
//
// 接线约定（主控统一接入 FreePaneHost 时使用）：
// - pane 状态中的 vaultPath/sessionId/activeDocContextEnabled 由本组件经
//   onPaneStatePatch 回调同步回 freeWorkbenchStore（本阶段 store 为只读消费，
//   持久化写回留给主控接线）；
// - 文档感知数据源默认从 freeWorkbenchStore + 2b-file 的 pane store 注册表推导：
//   同 vaultPath 文件面板的 activeTabPath 参与感知，跨区（normalizePath 不等）
//   一律注入 null——胶囊右侧文档段随之隐藏，prompt 也绝不注入跨区文档；
// - fileTree/文件面板尚未挂载时快照为空，Agent 的 @ 候选与文档段优雅降级。

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  AgentSessionStoreProvider,
  disposeAgentSessionStore,
  getAgentSessionStore,
  type AgentWorkspaceSnapshot
} from '../../../store/agentSessionStore'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { getWorkbenchPaneStore } from '../../../store/workbenchStore'
import type { FreeAgentPaneState } from '../../../../../shared/types/freeWorkbench'
import AgentCard from '../../workbench/AgentCard'
import ConfirmModal from '../../ConfirmModal'
import { normalizePath } from '../../workbench/agent/filePathUtils'

export interface FreeAgentPanePatch {
  vaultPath?: string | null
  sessionId?: string | null
  activeDocContextEnabled?: boolean
  permissionMode?: FreeAgentPaneState['permissionMode']
  modelId?: string
  providerId?: string
  thinkingLevel?: string
  draft?: string
}

export interface FreeAgentPaneContentProps {
  pane: FreeAgentPaneState
  /** 面板状态回写适配器（vault 独立切换/会话绑定/草稿与开关持久化），由主控接到 freeWorkbenchStore */
  onPaneStatePatch?: (paneId: string, patch: FreeAgentPanePatch) => void
  /** 顶栏操作区（关闭/拖拽把手由 FreePaneHost chrome 注入）；默认空占位避免误渲染 legacy 折叠按钮 */
  headerActions?: React.ReactNode
  /** 透传给 AgentCard：隐藏模型切换下拉（agent 面板与网页 AI 按类型分离，不允许下拉切网页 AI） */
  hideModelSwitcher?: boolean
  /** 顶栏空白区拖拽/双击钩子（FreePaneHost 注入的面板排布热区） */
  onHeaderPointerDown?: (event: React.PointerEvent) => void
  onHeaderDoubleClick?: (event: React.MouseEvent) => void
}

const EMPTY_FILE_TREE: AgentWorkspaceSnapshot['fileTree'] = []

/** 同 vault 文件面板的文档快照选择器结果（null = 无同区文档） */
interface FilePaneDocSlice {
  vaultPath: string | null
  activeFilePath: string | null
  activeFileCategory: string | null
  isDirty: boolean
  fileTree: AgentWorkspaceSnapshot['fileTree']
}

function readFilePaneDocSlice(filePaneId: string): FilePaneDocSlice | null {
  const api = getWorkbenchPaneStore(filePaneId)
  if (!api) return null
  const state = api.getState()
  return {
    vaultPath: state.workspacePath,
    activeFilePath: state.activeFilePath,
    activeFileCategory: state.activeFileCategory,
    isDirty: state.isDirty,
    fileTree: state.fileTree
  }
}

/**
 * 面板主体（不含 store Provider）：承载 vault 绑定、文档快照注入、
 * pin 生命周期与工作区切换确认。复用 AgentCard 渲染全部会话/工具/权限交互。
 */
function FreeAgentPaneBody({
  pane,
  onPaneStatePatch,
  headerActions,
  hideModelSwitcher,
  onHeaderPointerDown,
  onHeaderDoubleClick
}: FreeAgentPaneContentProps): JSX.Element {
  const instanceKey = pane.id
  const [pendingVaultSwitch, setPendingVaultSwitch] = useState<string | null>(null)
  // 会话恢复只执行一次：preset 持久化的 sessionId 在面板首次挂载时恢复
  const resumeAttemptedRef = useRef<string | null>(null)
  const activatedWorkspaceRef = useRef<string | null>(null)
  // 草稿恢复只执行一次：preset 持久化的 draft 回填 composer
  const draftRestoredRef = useRef(false)

  // ---- 初始化/同步实例工作区绑定 ----
  useEffect(() => {
    const store = getAgentSessionStore(instanceKey, {
      boundWorkspacePath: pane.vaultPath,
      pinSessions: true
    }).getState()
    store.setBoundWorkspacePath(pane.vaultPath)
  }, [instanceKey, pane.vaultPath])

  // ---- pane 状态 → 实例初始同步：文档感知开关/权限模式/草稿（仅挂载时一次） ----
  useEffect(() => {
    const store = getAgentSessionStore(instanceKey).getState()
    if (store.activeDocContextEnabled !== pane.activeDocContextEnabled) {
      store.setActiveDocContextEnabled(pane.activeDocContextEnabled)
    }
    if (pane.permissionMode && store.permissionMode !== pane.permissionMode) {
      void store.setPermissionMode(pane.permissionMode)
    }
    if (!draftRestoredRef.current && pane.draft && !store.composerInput) {
      draftRestoredRef.current = true
      store.setComposerInput(pane.draft)
    }
    // 仅首次挂载同步一次；后续以实例状态为准（回写方向见下方 subscribe）
  }, [instanceKey])

  // ---- 新建面板 vault 兜底：无继承工作区时回落默认 vault（一次性） ----
  useEffect(() => {
    if (pane.vaultPath) return
    let cancelled = false
    void window.api.workbench.getDefaultWorkspace().then((res) => {
      if (cancelled || !res.success || !res.data?.path) return
      const store = getAgentSessionStore(instanceKey).getState()
      if (store.boundWorkspacePath) return
      store.setBoundWorkspacePath(res.data.path)
      onPaneStatePatch?.(pane.id, { vaultPath: res.data.path })
    }).catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [instanceKey, pane.id, pane.vaultPath, onPaneStatePatch])

  // ---- 主进程工作区登记：面板按 paneId 持有 vault owner（引用计数防误回收） ----
  useEffect(() => {
    const vault = pane.vaultPath
    if (!vault) return
    const ownerId = pane.id
    void window.api.workbench.activateWorkspaceOwner(vault, ownerId).catch(() => undefined)
    activatedWorkspaceRef.current = vault
    return () => {
      if (activatedWorkspaceRef.current === vault) {
        activatedWorkspaceRef.current = null
        void window.api.workbench.releaseWorkspaceOwner(vault, ownerId).catch(() => undefined)
      }
    }
  }, [pane.id, pane.vaultPath])

  // ---- 文档快照注入：同 vault 文件面板的 activeTab；跨区严格 null ----
  const filePanes = useFreeWorkbenchStore((s) => s.panes)
  const docSnapshot = useMemo<AgentWorkspaceSnapshot | null>(() => {
    const agentVault = pane.vaultPath
    if (!agentVault) {
      return { workspacePath: null, fileTree: EMPTY_FILE_TREE, activeFilePath: null, isDirty: false }
    }
    for (const candidate of Object.values(filePanes)) {
      if (candidate.type !== 'file' || !candidate.vaultPath) continue
      if (normalizePath(candidate.vaultPath) !== normalizePath(agentVault)) continue
      const slice = readFilePaneDocSlice(candidate.id)
      if (!slice) {
        return {
          workspacePath: candidate.vaultPath,
          fileTree: EMPTY_FILE_TREE,
          activeFilePath: candidate.activeTabPath,
          activeFileCategory: null,
          isDirty: false
        }
      }
      return {
        workspacePath: slice.vaultPath ?? candidate.vaultPath,
        fileTree: slice.fileTree,
        activeFilePath: slice.activeFilePath ?? candidate.activeTabPath,
        activeFileCategory: slice.activeFileCategory,
        isDirty: slice.isDirty
      }
    }
    // 布局中没有同 vault 文件面板：无文档可感知（跨区文档严格隔离）
    return {
      workspacePath: agentVault,
      fileTree: EMPTY_FILE_TREE,
      activeFilePath: null,
      activeFileCategory: null,
      isDirty: false
    }
  }, [filePanes, pane.vaultPath])

  // 文件面板 store 内部状态（activeFilePath/isDirty）不在 freeWorkbenchStore 里，
  // 需要按 vault 订阅对应 pane 实例，保证文档段与脏标记实时刷新。
  const filePaneStoreState = useFilePaneStoreSubscription(filePanes, pane.vaultPath)

  useEffect(() => {
    const store = getAgentSessionStore(instanceKey).getState()
    const merged: AgentWorkspaceSnapshot | null = docSnapshot
      ? {
          ...docSnapshot,
          activeFilePath: filePaneStoreState?.activeFilePath ?? docSnapshot.activeFilePath,
          activeFileCategory: filePaneStoreState?.activeFileCategory ?? docSnapshot.activeFileCategory,
          isDirty: filePaneStoreState?.isDirty ?? docSnapshot.isDirty,
          fileTree: filePaneStoreState?.fileTree ?? docSnapshot.fileTree
        }
      : null
    store.setWorkspaceSnapshot(merged)
  }, [instanceKey, docSnapshot, filePaneStoreState])

  // ---- 会话恢复：preset 记录的 sessionId 在首次挂载时恢复（幂等一次） ----
  useEffect(() => {
    if (!pane.sessionId || resumeAttemptedRef.current === pane.sessionId) return
    resumeAttemptedRef.current = pane.sessionId
    const store = getAgentSessionStore(instanceKey).getState()
    if (store.currentSessionId === pane.sessionId) return
    void store.resumeSession(pane.sessionId)
  }, [instanceKey, pane.sessionId])

  // ---- 会话/开关状态回写适配（持久化落点由主控接到 freeWorkbenchStore） ----
  useEffect(() => {
    if (!onPaneStatePatch) return
    const api = getAgentSessionStore(instanceKey)
    // draft 回写防抖：composerInput 随击键变化，即时回写会让 panes 引用逐击键更新，
    // 级联触发 FreePanePool/FreeTopPill 全量序列化与全宿主重渲染。
    // sessionId/开关类低频字段保持即时；draft 延迟 400ms 聚合。
    // 已知取舍：关闭面板/预设整体替换路径下，防抖尾窗（≤400ms）内的尾部输入不保证落盘——
    // pane 从 store 移除后 updateAgentPane 天然 no-op；cleanup 冲刷只覆盖 pane 仍在 store 的
    // HMR/StrictMode 重放场景。窗口极短且草稿非核心资产，接受该代价换取击键级联消除。
    let draftTimer: ReturnType<typeof setTimeout> | null = null
    // 比较必须读实时 store 而非闭包 pane.draft：effect 依赖含 pane.draft，
    // 每次 draft 同步回声都会 resubscribe，用闭包旧值比较会在每次冲刷后多写一次
    // 冗余 commit（值相同但 panes 引用变化，全宿主重渲染级联照样触发）。
    const currentLiveDraft = (): string | undefined => {
      const live = useFreeWorkbenchStore.getState().panes[pane.id]
      return live && live.type === 'agent' ? live.draft : undefined
    }
    const flushDraft = (): void => {
      if (draftTimer) {
        clearTimeout(draftTimer)
        draftTimer = null
      }
      const s = api.getState()
      const liveDraft = currentLiveDraft()
      if (liveDraft !== undefined && s.composerInput !== liveDraft) {
        onPaneStatePatch(pane.id, { draft: s.composerInput })
      }
    }
    const report = (): void => {
      const s = api.getState()
      const patch: FreeAgentPanePatch = {}
      if ((s.currentSessionId ?? null) !== (pane.sessionId ?? null)) {
        patch.sessionId = s.currentSessionId
      }
      if (s.activeDocContextEnabled !== pane.activeDocContextEnabled) {
        patch.activeDocContextEnabled = s.activeDocContextEnabled
      }
      if (s.permissionMode !== pane.permissionMode) {
        patch.permissionMode = s.permissionMode
      }
      if (Object.keys(patch).length > 0) onPaneStatePatch(pane.id, patch)
      const liveDraft = currentLiveDraft()
      if (liveDraft !== undefined && s.composerInput !== liveDraft && !draftTimer) {
        draftTimer = setTimeout(() => {
          draftTimer = null
          flushDraft()
        }, 400)
      }
    }
    report()
    const unsubscribe = api.subscribe(report)
    return () => {
      unsubscribe()
      flushDraft()
    }
  }, [instanceKey, onPaneStatePatch, pane.id, pane.sessionId, pane.activeDocContextEnabled, pane.permissionMode, pane.draft])

  // ---- pin 生命周期：卸载时 unpin（实例保留供重挂载复用；关闭面板时由 closePaneAgentStore 销毁） ----
  useEffect(() => {
    return () => {
      const api = getAgentSessionStore(instanceKey)
      const state = api.getState()
      if (state.currentSessionId) {
        void window.api.agentPinSession?.(state.currentSessionId, false).catch(() => undefined)
      }
    }
  }, [instanceKey])

  // ---- 工作区独立切换：有进行中消息时 ConfirmModal 确认后新建会话 ----
  const executeVaultSwitch = useCallback(
    (nextPath: string): void => {
      const store = getAgentSessionStore(instanceKey).getState()
      const prevVault = store.boundWorkspacePath
      if (prevVault && normalizePath(prevVault) === normalizePath(nextPath)) return
      // 旧 vault 的 owner 登记随 pane.vaultPath effect 交接；这里先更新绑定再新建会话
      store.setBoundWorkspacePath(nextPath)
      onPaneStatePatch?.(pane.id, { vaultPath: nextPath, sessionId: null })
      void store.newSession(nextPath)
    },
    [instanceKey, pane.id, onPaneStatePatch]
  )

  useEffect(() => {
    const api = getAgentSessionStore(instanceKey)
    const handler = (nextPath: string): void => {
      const s = api.getState()
      const hasConversation =
        s.messages.length > 0 || Boolean(s.currentSessionId) || s.isRunning
      if (hasConversation) {
        setPendingVaultSwitch(nextPath)
      } else {
        executeVaultSwitch(nextPath)
      }
    }
    api.getState().setWorkspaceSwitchHandler(handler)
    return () => {
      api.getState().setWorkspaceSwitchHandler(null)
    }
  }, [instanceKey, executeVaultSwitch])

  const pendingVaultName = useMemo(() => {
    if (!pendingVaultSwitch) return ''
    const parts = pendingVaultSwitch.replace(/[/\\]+$/, '').split(/[/\\]/)
    return parts[parts.length - 1] || pendingVaultSwitch
  }, [pendingVaultSwitch])

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col"
      style={{ containerType: 'inline-size' } as CSSProperties}
    >
      <AgentCard
        isVisible={true}
        headerActions={headerActions ?? <></>}
        hideModelSwitcher={hideModelSwitcher}
        onHeaderPointerDown={onHeaderPointerDown}
        onHeaderDoubleClick={onHeaderDoubleClick}
      />
      <ConfirmModal
        isOpen={pendingVaultSwitch !== null}
        title="切换工作区"
        message={
          pendingVaultSwitch
            ? `切换到工作区「${pendingVaultName}」将结束当前会话上下文并新建会话，确认继续？`
            : ''
        }
        confirmText="切换并新建会话"
        type="info"
        onConfirm={() => {
          const target = pendingVaultSwitch
          setPendingVaultSwitch(null)
          if (target) executeVaultSwitch(target)
        }}
        onCancel={() => setPendingVaultSwitch(null)}
      />
    </div>
  )
}

/**
 * 订阅同 vault 文件面板的 store 状态（activeFilePath/isDirty/fileTree 实时值）。
 * 文件面板尚未挂载或布局中不存在同 vault 文件面板时返回 null。
 */
function useFilePaneStoreSubscription(
  panes: ReturnType<typeof useFreeWorkbenchStore.getState>['panes'],
  agentVault: string | null
): FilePaneDocSlice | null {
  const [slice, setSlice] = useState<FilePaneDocSlice | null>(null)
  const targetPaneId = useMemo(() => {
    if (!agentVault) return null
    for (const candidate of Object.values(panes)) {
      if (
        candidate.type === 'file' &&
        candidate.vaultPath &&
        normalizePath(candidate.vaultPath) === normalizePath(agentVault)
      ) {
        return candidate.id
      }
    }
    return null
  }, [panes, agentVault])

  useEffect(() => {
    if (!targetPaneId) {
      setSlice(null)
      return
    }
    const api = getWorkbenchPaneStore(targetPaneId)
    if (!api) {
      setSlice(null)
      return
    }
    const update = (): void => setSlice(readFilePaneDocSlice(targetPaneId))
    update()
    return api.subscribe(update)
  }, [targetPaneId])

  return slice
}

/**
 * 自由工作台 Agent 面板：组件即插即用。
 * 注意：pane 关闭流程必须调用 closeAgentPaneStore(paneId) 完成实例销毁
 * （遗留接线清单之一，由主控接到 closePane 确认流）。
 */
// 延迟销毁令牌：与 FreeFilePaneContent 同构——React 18 StrictMode 开发态的
// 「setup → cleanup → setup」模拟卸载重放若在 cleanup 里同步 dispose，会把仍在使用的
// 实例从注册表摘除（此后 getAgentSessionStore 返回新建僵尸实例，pin/vault 链路静默失效）。
// 预设切换/删除/还原/历史还原时 agent 面板不经 closePane 确认流直接 unmount，
// 此令牌是唯一覆盖这些路径的实例销毁通道；同帧重挂载（StrictMode 重放）取消销毁，
// 真实离场经宏任务正常释放（mutation 反注册 + sessionOwnership 清理 + unpin）。
// 令牌表必须挂 globalThis：vite HMR 跨代际重执行时旧代际定时器才能被新代际取消。
const agentDisposeTimersHost = globalThis as {
  __multichatAgentPaneDisposeTimers?: Map<string, ReturnType<typeof setTimeout>>
}
if (!agentDisposeTimersHost.__multichatAgentPaneDisposeTimers) {
  agentDisposeTimersHost.__multichatAgentPaneDisposeTimers = new Map()
}
const pendingAgentDisposeTimers = agentDisposeTimersHost.__multichatAgentPaneDisposeTimers

export function FreeAgentPaneContent(props: FreeAgentPaneContentProps): JSX.Element {
  const paneId = props.pane.id
  useEffect(() => {
    const pending = pendingAgentDisposeTimers.get(paneId)
    if (pending) {
      clearTimeout(pending)
      pendingAgentDisposeTimers.delete(paneId)
    }
    return () => {
      const timer = setTimeout(() => {
        pendingAgentDisposeTimers.delete(paneId)
        disposeAgentSessionStore(paneId)
      }, 0)
      pendingAgentDisposeTimers.set(paneId, timer)
    }
  }, [paneId])
  return (
    <AgentSessionStoreProvider instanceKey={props.pane.id}>
      <FreeAgentPaneBody {...props} />
    </AgentSessionStoreProvider>
  )
}

/** 面板关闭时的实例销毁入口（unpin + 归属清理 + mutation 反注册）。 */
export function closeAgentPaneStore(paneId: string): void {
  disposeAgentSessionStore(paneId)
}

export default FreeAgentPaneContent
