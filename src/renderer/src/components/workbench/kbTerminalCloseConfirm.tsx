// 终端关闭确认：实时进程树查询 + 确认对话框（主/副双栏 redesign）
//
// 设计契约（dev-plan「终端关闭确认与活动性探测」一节）：
// - 关闭决策永远以 terminal:getProcessTree 实时查询为准——轮询快速位只做 dock
//   活动点，不参与关闭决策（轮询间隙内新启进程被判空闲即静默杀死，是本方案
//   要解决的头号痛点的低频复活）。
// - 空闲 shell 的实时查询返回空数组，交互上直通不打扰。
// - 覆盖入口：面板级关闭 / dock 右键关闭 / 任意终端标签关闭（含非最后标签与 Ctrl+W）。
import { memo, useEffect, useState } from 'react'
import { create } from 'zustand'
import { AppIcon } from '../icons/AppIcon'

export interface TerminalProcessNode {
  pid: number
  name: string
  commandLine: string
}

/** 关闭确认的三态结果：取消 / 保留后台运行后关闭 / 中断任务后关闭 */
export type KbPanelCloseDecision = 'cancel' | 'background' | 'interrupt'

interface PendingConfirm {
  processes: TerminalProcessNode[]
  /** 确认面板级关闭时为 panelId，标签级关闭时为 null（语义差异仅文案） */
  scopeLabel: string
  resolve: (decision: KbPanelCloseDecision) => void
  /** 自定义标题/正文/图标：Agent 生成中关闭挽留等非终端场景复用同一模态 */
  title?: string
  body?: string
  icon?: string
  confirmLabel?: string
  /** 非空时展示「后台运行」主按钮（Agent 会话可脱离面板继续执行） */
  backgroundLabel?: string
  /** 确认按钮样式：终端终止用实色危险按钮，Agent 场景用弱化的危险文字按钮 */
  confirmTone?: 'solid-danger' | 'ghost-danger'
}

interface KbTerminalConfirmState {
  pending: PendingConfirm | null
  show: (pending: PendingConfirm) => void
  settle: (decision: KbPanelCloseDecision) => void
}

const useKbTerminalConfirmStore = create<KbTerminalConfirmState>((set, get) => ({
  pending: null,
  show: (pending) => {
    // 并发守卫：已有确认在弹时，新请求直接按「取消」结算——
    // 拒绝栈叠对话框；并发关闭入口本身罕见，取消是安全方向。
    if (get().pending) {
      pending.resolve('cancel')
      return
    }
    set({ pending })
  },
  settle: (decision) => {
    const pending = get().pending
    if (!pending) return
    set({ pending: null })
    pending.resolve(decision)
  }
}))

/**
 * 按会话集合做实时进程树查询，有存活子进程则弹确认框。
 * 返回 true=放行关闭（无进程直通或用户确认终止），false=取消。
 * 查询失败/会话已死按「无进程」直通——陈旧 sessionId（重启遗留）天然兼容。
 */
export async function confirmTerminalKill(
  sessionIds: string[],
  scopeLabel: string
): Promise<boolean> {
  const all: TerminalProcessNode[] = []
  try {
    // 单次批量查询：主进程 Windows 侧一次 CIM 全表为全部会话建树，
    // 面板级关闭多会话也只付一次 PowerShell 冷启动成本。
    const res = await window.api.terminal.getProcessTree(sessionIds)
    if (res.success && res.data) {
      for (const nodes of Object.values(res.data)) {
        if (Array.isArray(nodes)) all.push(...nodes)
      }
    }
  } catch {
    // 查询失败按「已死/无子进程」直通——不打扰原则
  }
  // 去重（多会话共享子孙的边缘）+ 展示上限 20 条
  const seen = new Set<number>()
  const processes = all.filter((p) => {
    if (seen.has(p.pid)) return false
    seen.add(p.pid)
    return true
  })
  if (processes.length === 0) return true
  return new Promise<boolean>((resolve) => {
    useKbTerminalConfirmStore.getState().show({
      processes: processes.slice(0, 20),
      scopeLabel,
      resolve: (decision) => resolve(decision !== 'cancel')
    })
  })
}

/**
 * 通用面板关闭确认（同一模态复用）：无进程清单场景。
 * Agent 会话由主进程持有，关闭面板不等于中断任务，因此提供「后台运行」出口。
 */
export function confirmPanelClose(opts: {
  title: string
  body: string
  icon?: string
  confirmLabel?: string
  backgroundLabel?: string
  confirmTone?: 'solid-danger' | 'ghost-danger'
}): Promise<KbPanelCloseDecision> {
  return new Promise<KbPanelCloseDecision>((resolve) => {
    useKbTerminalConfirmStore.getState().show({
      processes: [],
      scopeLabel: '',
      title: opts.title,
      body: opts.body,
      icon: opts.icon,
      confirmLabel: opts.confirmLabel,
      backgroundLabel: opts.backgroundLabel,
      confirmTone: opts.confirmTone,
      resolve
    })
  })
}

/** 确认对话框宿主：在侧边栏容器挂载一次，消费 store 中的待决请求 */
function KbTerminalConfirmHostInner(): JSX.Element | null {
  const pending = useKbTerminalConfirmStore((s) => s.pending)
  const settle = useKbTerminalConfirmStore((s) => s.settle)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (pending) {
      setVisible(true)
      return
    }
    const timer = window.setTimeout(() => setVisible(false), 120)
    return () => window.clearTimeout(timer)
  }, [pending])

  if (!visible || !pending) return null

  return (
    <div
      className="fixed inset-0 z-modal bg-black/25 flex items-center justify-center no-drag"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) settle('cancel')
      }}
    >
      <div className="w-[380px] rounded-2xl bg-white dark:bg-gray-800 shadow-float border border-black/[0.06] dark:border-white/10 p-5">
        <div className="flex items-center gap-2.5 mb-3">
          <span className="w-8 h-8 rounded-[9px] bg-zinc-200/80 dark:bg-zinc-500/20 text-zinc-900 dark:text-zinc-100 flex items-center justify-center">
            <AppIcon name={pending.icon ?? 'terminal'} size={16} />
          </span>
          <div className="text-[14px] font-semibold text-text-primary">
            {pending.title ?? `关闭${pending.scopeLabel}？`}
          </div>
        </div>
        <p className="text-body text-text-secondary leading-relaxed mb-2.5">
          {pending.body ?? '有进程正在运行，关闭将终止它们：'}
        </p>
        {pending.processes.length > 0 && (
          <div className="rounded-lg bg-zinc-950 text-zinc-300 font-mono text-caption px-3 py-2.5 mb-4 space-y-1 max-h-[180px] overflow-y-auto">
            {pending.processes.map((proc) => (
              <div key={proc.pid} className="flex items-center gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span className="truncate">
                  {proc.name}
                  {proc.commandLine ? ` · ${proc.commandLine}` : ''}
                </span>
                <span className="text-zinc-600 ml-auto shrink-0 pl-2">PID {proc.pid}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => settle('cancel')}
            className="px-3.5 h-8 rounded-lg text-label font-medium text-text-secondary hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => settle('interrupt')}
            className={
              pending.confirmTone === 'ghost-danger'
                ? 'px-3.5 h-8 rounded-lg text-label font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors'
                : 'px-3.5 h-8 rounded-lg text-label font-medium text-white bg-rose-500 hover:bg-rose-600 transition-colors'
            }
          >
            {pending.confirmLabel ?? '终止并关闭'}
          </button>
          {pending.backgroundLabel && (
            <button
              type="button"
              onClick={() => settle('background')}
              className="px-3.5 h-8 rounded-lg text-label font-medium text-white bg-primary-fill hover:opacity-90 transition-opacity"
            >
              {pending.backgroundLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export const KbTerminalConfirmHost = memo(KbTerminalConfirmHostInner)
