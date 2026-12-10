import { useEffect, useMemo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import CustomDropdown from '../../CustomDropdown'
import { WORKBENCH_COMPACT_INPUT_CLASS } from '../../ui/FormControls'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import type {
  AgentIpcApi,
  AgentProvider,
  AgentProviderModel,
  AgentThinkingLevel
} from '../../../types/agent'
import type { ModelApprovalConfigView, ModelApprovalTestResult } from '../../../../../shared/types/modelApproval'
import { AgentThinkingLevelPicker } from './AgentThinkingLevelPicker'

const MODEL_PICKER_BUTTON_CLASS =
  'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-label text-text-primary transition-colors hover:border-primary/40 hover:bg-white focus:border-primary focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/50 dark:hover:border-primary/50 dark:hover:bg-slate-800 dark:focus:bg-slate-800'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

interface ModelEntry {
  provider: AgentProvider
  model: AgentProviderModel
  ref: string
}

/**
 * 模型审批配置（设置 > 权限与安全 > 自动审批）。
 * 选择模型即启用（与会话命名同一交互模型，无独立开关）：自动模式下规则管线
 * 判定为"需人工确认"的动作先交给审批模型，approve 直接执行、deny 把理由喂回
 * Agent 换路重试、ask 附影响分析转人工；模型调用失败/超时/输出不合格时回落
 * 人工确认，与未配置时的行为完全一致。
 */
export function AgentModelApprovalSettings(): JSX.Element {
  const snapshot = useAgentSessionStore((s) => s.snapshot)
  const fetchSnapshot = useAgentSessionStore((s) => s.fetchSnapshot)

  const [config, setConfig] = useState<ModelApprovalConfigView | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ModelApprovalTestResult | null>(null)

  useEffect(() => {
    if (!snapshot) void fetchSnapshot()
  }, [snapshot, fetchSnapshot])

  useEffect(() => {
    void getAgentApi()
      .agentGetModelApprovalConfig()
      .then((res) => {
        if (res.success && res.data) setConfig(res.data)
      })
  }, [])

  const entries = useMemo<ModelEntry[]>(() => {
    const list: ModelEntry[] = []
    for (const provider of snapshot?.providers ?? []) {
      if (!provider.configured || provider.disabled) continue
      for (const model of provider.models) {
        if (!model.available) continue
        list.push({ provider, model, ref: `${provider.id}/${model.id}` })
      }
    }
    return list
  }, [snapshot])

  const selectedRef = config?.modelOverride ?? null
  const selected = entries.find((entry) => entry.ref === selectedRef)
  // 已配置的模型当前不可用（供应商停用/凭据失效）时仍如实展示引用，
  // 让用户知道配置还在但审批会一直回落人工。
  const selectedMissing = Boolean(selectedRef && snapshot && !selected)

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const byProvider = new Map<string, { provider: AgentProvider; items: ModelEntry[] }>()
    for (const entry of entries) {
      if (
        q &&
        !entry.model.name.toLowerCase().includes(q) &&
        !entry.model.id.toLowerCase().includes(q) &&
        !entry.provider.name.toLowerCase().includes(q)
      ) {
        continue
      }
      const group = byProvider.get(entry.provider.id) ?? { provider: entry.provider, items: [] }
      group.items.push(entry)
      byProvider.set(entry.provider.id, group)
    }
    return [...byProvider.values()]
  }, [entries, query])

  const applyPatch = async (patch: {
    modelOverride?: string | null
    thinkingLevel?: AgentThinkingLevel | null
  }): Promise<void> => {
    setError(null)
    const res = await getAgentApi().agentSetModelApprovalConfig(patch)
    if (!res.success) {
      setError(res.error || '无法保存模型审批设置')
      return
    }
    if (res.data) setConfig(res.data)
    setTestResult(null)
  }

  const handleSelect = async (ref: string | null): Promise<void> => {
    await applyPatch({ modelOverride: ref })
  }

  const handleTest = async (): Promise<void> => {
    if (!selectedRef) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await getAgentApi().agentTestModelApproval()
      if (res.success && res.data) {
        setTestResult(res.data)
      } else {
        setTestResult({ ok: false, error: res.error || '测试调用失败' })
      }
    } catch (err) {
      setTestResult({ ok: false, error: err instanceof Error ? err.message : '测试调用失败' })
    } finally {
      setTesting(false)
    }
  }

  // 档位随所选模型能力动态变化，不做跨模型硬编码。
  const thinkingLevels =
    selected?.model.thinkingLevels ?? config?.availableThinkingLevels ?? []
  const effectiveThinkingLevel = config?.effectiveThinkingLevel ?? thinkingLevels[0] ?? 'off'

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body font-medium text-text-primary">审批模型</div>
          <div className="mt-0.5 text-caption text-text-secondary">
            自动模式下需确认的动作先由审批模型判定：符合意图的直接执行，明显越权的拒绝，拿不准的附影响分析转你确认；模型不可用或超时同样回落人工。
          </div>
        </div>
        <div className="flex w-72 shrink-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <CustomDropdown
              value={selectedRef}
              onChange={() => undefined}
              disabled={!config}
              dropdownWidth="w-80 right-0"
              onOpenChange={() => setQuery('')}
              buttonClassName={MODEL_PICKER_BUTTON_CLASS}
              renderButton={() => (
                <span
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  title={selected ? `${selected.provider.name} · ${selected.model.name}` : selectedRef ?? undefined}
                >
                  {selected ? (
                    <>
                      <span className="min-w-0 flex-1 truncate font-medium">{selected.model.name}</span>
                      <span className="max-w-20 shrink-0 truncate rounded bg-black/5 px-1.5 py-0.5 text-caption text-text-secondary dark:bg-white/10">
                        {selected.provider.name}
                      </span>
                    </>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-text-secondary">
                      {selectedRef || '不启用（人工确认）'}
                    </span>
                  )}
                </span>
              )}
              renderContent={(onClose) => (
                <div className="flex flex-col">
                  <div className="sticky top-0 z-10 border-b border-gray-100 p-2 dark:border-white/10">
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索模型"
                      autoFocus
                      className={WORKBENCH_COMPACT_INPUT_CLASS}
                    />
                  </div>
                  <div className="p-1">
                    <button
                      type="button"
                      onClick={() => {
                        void handleSelect(null)
                        onClose()
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-label transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${
                        !selectedRef ? 'text-primary' : 'text-text-primary'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">不启用（人工确认）</span>
                      <span className="w-3.5 shrink-0 text-primary">{!selectedRef && <AppIcon name="check" size={14} />}</span>
                    </button>
                    {groups.map((group) => (
                      <div key={group.provider.id}>
                          <div className="px-2.5 pb-1 pt-2 text-caption font-medium text-text-secondary">
                            {group.provider.name}
                          </div>
                          {group.items.map((entry) => {
                            const isSelected = entry.ref === selectedRef
                            return (
                              <button
                                key={entry.ref}
                                type="button"
                                onClick={() => {
                                  void handleSelect(entry.ref)
                                  onClose()
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-label transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${
                                  isSelected ? 'text-primary' : 'text-text-primary'
                                }`}
                              >
                                <span className="min-w-0 truncate">{entry.model.name}</span>
                                {isSelected && <AppIcon name="check" size={14} className="shrink-0" />}
                              </button>
                            )
                          })}
                        </div>
                    ))}
                    {groups.length === 0 && (
                      <div className="px-2.5 py-3 text-caption text-text-secondary">
                        {entries.length === 0 ? '暂无可用模型，请先配置供应商凭据' : '没有匹配的模型'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            />
          </div>
          <AgentThinkingLevelPicker
            levels={thinkingLevels}
            value={effectiveThinkingLevel}
            disabled={!selectedRef}
            onChange={(level) => void applyPatch({ thinkingLevel: level })}
          />
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={!selectedRef || testing}
            title="用样本审批请求测试该模型的裁决输出"
            className="flex h-9 shrink-0 items-center rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 text-text-secondary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/50"
          >
            <AppIcon name="science" size={15} className={testing ? 'animate-pulse' : ''} />
          </button>
        </div>
      </div>

      <div className="mt-2 text-caption text-text-secondary">
        建议选小型快速模型：审批只看用户消息和待执行动作，输出仅一个 JSON 裁决，重点是低延迟与指令遵循，不需要长推理。
      </div>

      {testResult && (
        <div
          className={`mt-2 rounded-lg border px-3 py-2 text-label ${
            testResult.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
          }`}
        >
          {testResult.ok
            ? `测试通过：样本动作裁决为${testResult.verdict === 'approve' ? '放行' : testResult.verdict === 'ask' ? '转人工' : '拒绝'}（${((testResult.elapsedMs ?? 0) / 1000).toFixed(1)}s）——${testResult.reason}`
            : `测试失败：${testResult.error}`}
        </div>
      )}
      {!testResult && config?.lastFailure && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-label text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          最近一次审批调用失败：{config.lastFailure.reason}（已回落人工确认）
        </div>
      )}
      {selectedMissing && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-label text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          所选模型当前不可用（供应商已停用或凭据失效），审批将一直回落人工确认。
        </div>
      )}
      {error && (
        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-label text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}
    </div>
  )
}
