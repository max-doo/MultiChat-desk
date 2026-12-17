import { useEffect, useState } from 'react'
import type { AgentIpcApi, McpServerInput, McpServerView } from '../../../types/agent'
import { useAppStore } from '../../../store/appStore'
import { AppIcon } from '../../icons/AppIcon'
import { Button, WORKBENCH_COMPACT_INPUT_CLASS } from '../../ui/FormControls'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

const INPUT_CLASS = `${WORKBENCH_COMPACT_INPUT_CLASS} text-label`

const EXPOSURE_OPTIONS: Array<{ value: McpServerInput['exposure']; label: string; hint: string }> = [
  { value: 'direct', label: '直接可用', hint: '工具直接列给模型' },
  { value: 'deferred', label: '按需加载', hint: '模型搜索后按需激活，适合工具较多的服务器' },
  { value: 'hidden', label: '停用工具', hint: '保持连接但不向模型暴露工具' }
]

const EXPOSURE_LABELS: Record<string, string> = {
  direct: '直接可用',
  deferred: '按需加载',
  hidden: '停用工具'
}

interface KvRow {
  key: string
  value: string
}

interface ServerFormState {
  name: string
  type: 'stdio' | 'http'
  command: string
  args: string[]
  env: KvRow[]
  cwd: string
  url: string
  headers: KvRow[]
  exposure: McpServerInput['exposure']
  toolExposureText: string
}

function emptyForm(): ServerFormState {
  return {
    name: '',
    type: 'stdio',
    command: '',
    args: [],
    env: [],
    cwd: '',
    url: '',
    headers: [],
    exposure: 'deferred',
    toolExposureText: ''
  }
}

function recordToRows(record: Record<string, unknown> | undefined): KvRow[] {
  if (!record) return []
  return Object.entries(record).map(([key, value]) => ({ key, value: String(value) }))
}

function formFromServer(server: McpServerView): ServerFormState {
  const config = server.config as {
    command?: string
    args?: string[]
    env?: Record<string, unknown>
    cwd?: string
    url?: string
    headers?: Record<string, unknown>
    toolExposure?: Record<string, unknown>
  }
  return {
    name: server.name,
    type: server.type,
    command: config.command ?? '',
    args: Array.isArray(config.args) ? [...config.args] : [],
    env: recordToRows(config.env),
    cwd: config.cwd ?? '',
    url: config.url ?? '',
    headers: recordToRows(config.headers),
    exposure: EXPOSURE_LABELS[server.exposure] ? (server.exposure as McpServerInput['exposure']) : 'deferred',
    toolExposureText: config.toolExposure ? JSON.stringify(config.toolExposure, null, 2) : ''
  }
}

function parseToolExposureText(text: string): { value?: Record<string, string>; error?: string } {
  const trimmed = text.trim()
  // 空文本语义是"清除全部覆盖"（{}），而非"不提交该字段"——后者会保留旧值。
  if (!trimmed) return { value: {} }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { error: '必须是对象，如 {"read_*": "hidden"}' }
    }
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || !EXPOSURE_LABELS[value]) {
        return { error: `"${key}" 的档位必须是 direct/deferred/hidden` }
      }
      result[key] = value
    }
    return { value: result }
  } catch {
    return { error: 'JSON 格式不正确' }
  }
}

function rowsToRecord(rows: KvRow[]): Record<string, string> {
  const record: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (key) record[key] = row.value
  }
  return record
}

type ServerStatus = 'off' | 'err' | 'ok' | 'idle'

function statusOf(server: McpServerView): { key: ServerStatus; label: string } {
  if (!server.enabled) return { key: 'off', label: '已禁用' }
  if (server.toolCount > 0) return { key: 'ok', label: '已连接' }
  if (server.lastError) return { key: 'err', label: '连接失败' }
  if (server.exposure === 'hidden') return { key: 'idle', label: '工具已停用' }
  return { key: 'idle', label: '未激活' }
}

const STATUS_DOT_CLASS: Record<ServerStatus, string> = {
  off: 'bg-gray-300 dark:bg-gray-600',
  err: 'bg-rose-500',
  ok: 'bg-emerald-500',
  idle: 'bg-amber-400'
}

const FORM_GROUP_CLASS = 'rounded-lg border border-black/[0.06] bg-white/60 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]'
const FORM_LABEL_CLASS = 'mb-1.5 block text-caption font-medium text-text-secondary'
const DELETE_ROW_BUTTON_CLASS =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-secondary/60 transition-colors hover:bg-rose-500/10 hover:text-rose-500'

function StringListEditor({
  rows,
  onChange,
  addLabel
}: {
  rows: string[]
  onChange: (rows: string[]) => void
  addLabel: string
}): JSX.Element {
  const update = (index: number, value: string): void => {
    onChange(rows.map((row, i) => (i === index ? value : row)))
  }
  return (
    <div className="space-y-1.5">
      {rows.map((row, index) => (
        <div key={index} className="flex items-center gap-1.5">
          <input
            type="text"
            value={row}
            onChange={(e) => update(index, e.target.value)}
            className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            title="移除"
            className={DELETE_ROW_BUTTON_CLASS}
          >
            <AppIcon name="delete" size={13} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rows, ''])}
        className="flex w-full items-center justify-center gap-1 rounded-lg border border-black/[0.06] bg-black/[0.02] py-1.5 text-caption text-text-secondary transition-colors hover:border-primary/30 hover:text-primary dark:border-white/10 dark:bg-white/[0.02]"
      >
        <AppIcon name="add" size={12} />
        <span>{addLabel}</span>
      </button>
    </div>
  )
}

function KvListEditor({
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  addLabel
}: {
  rows: KvRow[]
  onChange: (rows: KvRow[]) => void
  keyPlaceholder: string
  valuePlaceholder: string
  addLabel: string
}): JSX.Element {
  const update = (index: number, partial: Partial<KvRow>): void => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...partial } : row)))
  }
  return (
    <div className="space-y-1.5">
      {rows.map((row, index) => (
        <div key={index} className="flex items-center gap-1.5">
          <input
            type="text"
            value={row.key}
            onChange={(e) => update(index, { key: e.target.value })}
            placeholder={keyPlaceholder}
            className={`w-[38%] shrink-0 font-mono ${INPUT_CLASS}`}
          />
          <input
            type="text"
            value={row.value}
            onChange={(e) => update(index, { value: e.target.value })}
            placeholder={valuePlaceholder}
            className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            title="移除"
            className={DELETE_ROW_BUTTON_CLASS}
          >
            <AppIcon name="delete" size={13} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rows, { key: '', value: '' }])}
        className="flex w-full items-center justify-center gap-1 rounded-lg border border-black/[0.06] bg-black/[0.02] py-1.5 text-caption text-text-secondary transition-colors hover:border-primary/30 hover:text-primary dark:border-white/10 dark:bg-white/[0.02]"
      >
        <AppIcon name="add" size={12} />
        <span>{addLabel}</span>
      </button>
    </div>
  )
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange
}: {
  options: Array<{ value: T; label: string; hint?: string }>
  value: T
  onChange: (value: T) => void
}): JSX.Element {
  return (
    <div className="flex items-center gap-1 rounded-lg bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.hint}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-2.5 py-1 text-caption transition-colors ${
            value === option.value
              ? 'bg-white font-medium text-text-primary shadow-sm dark:bg-white/15'
              : 'text-text-secondary hover:text-text-primary'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

interface AgentMcpSettingsProps {
  renderHeader?: (header: { canAdd: boolean; openAddForm: () => void }) => JSX.Element
}

export function AgentMcpSettings({ renderHeader }: AgentMcpSettingsProps): JSX.Element {
  const [servers, setServers] = useState<McpServerView[]>([])
  const [configErrors, setConfigErrors] = useState<string[]>([])
  const [bridgeError, setBridgeError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionError, setActionError] = useState<string | null>(null)
  const [formMode, setFormMode] = useState<'closed' | 'add' | 'edit'>('closed')
  const [form, setForm] = useState<ServerFormState>(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [expandedError, setExpandedError] = useState<string | null>(null)
  const [expandedLog, setExpandedLog] = useState<string | null>(null)
  const [logLines, setLogLines] = useState<Record<string, string[]>>({})
  const settingsVisible = useAppStore((s) => s.currentPage === 'settings')

  const refresh = async (): Promise<void> => {
    try {
      const res = await getAgentApi().mcpListServers()
      if (res.success && res.data) {
        setServers(res.data.servers)
        setConfigErrors(res.data.configErrors ?? [])
        setBridgeError(res.data.bridgeError)
      }
    } catch {
      // 轮询失败保持当前快照，不打断编辑
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!settingsVisible) return undefined
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [settingsVisible])

  const openAddForm = (): void => {
    setForm(emptyForm())
    setFormError(null)
    setFormMode('add')
  }

  const openEditForm = (server: McpServerView): void => {
    setForm(formFromServer(server))
    setFormError(null)
    setFormMode('edit')
  }

  const handleSave = async (): Promise<void> => {
    const toolExposureParsed = parseToolExposureText(form.toolExposureText)
    if (toolExposureParsed.error) {
      setFormError(`工具级覆盖：${toolExposureParsed.error}`)
      return
    }
    const input: McpServerInput = {
      name: form.name.trim(),
      type: form.type,
      exposure: form.exposure,
      ...(toolExposureParsed.value !== undefined ? { toolExposure: toolExposureParsed.value } : {}),
      ...(form.type === 'stdio'
        ? {
            command: form.command.trim(),
            args: form.args.map((arg) => arg.trim()).filter((arg) => arg.length > 0),
            env: rowsToRecord(form.env),
            cwd: form.cwd.trim() || undefined
          }
        : {
            url: form.url.trim(),
            headers: rowsToRecord(form.headers)
          })
    }
    setSaving(true)
    setFormError(null)
    try {
      const res = await getAgentApi().mcpUpsertServer(input)
      if (!res.success) {
        setFormError(res.error || '保存失败')
      } else {
        setFormMode('closed')
        await refresh()
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async (server: McpServerView): Promise<void> => {
    setBusyKey(`enable:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpSetServerEnabled(server.name, !server.enabled)
    if (!res.success) setActionError(res.error || '操作失败')
    await refresh()
    setBusyKey(null)
  }

  const handleToggleTrusted = async (server: McpServerView): Promise<void> => {
    setBusyKey(`trust:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpSetServerTrusted(server.name, !server.trusted)
    if (!res.success) setActionError(res.error || '操作失败')
    await refresh()
    setBusyKey(null)
  }

  const handleRemove = async (server: McpServerView): Promise<void> => {
    setBusyKey(`remove:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpRemoveServer(server.name)
    if (!res.success) setActionError(res.error || '删除失败')
    await refresh()
    setBusyKey(null)
  }

  const toggleLog = async (server: McpServerView): Promise<void> => {
    if (expandedLog === server.name) {
      setExpandedLog(null)
      return
    }
    setExpandedLog(server.name)
    if (!logLines[server.name]) {
      const res = await getAgentApi().mcpGetServerLog(server.name)
      if (res.success && res.data) {
        setLogLines((prev) => ({ ...prev, [server.name]: res.data ?? [] }))
      }
    }
  }

  const renderForm = (): JSX.Element => {
    const patch = (partial: Partial<ServerFormState>): void => setForm((prev) => ({ ...prev, ...partial }))
    return (
      <div className="mb-2 space-y-2 rounded-lg border border-primary/20 bg-primary-fill/[0.03] px-3 py-3 dark:border-primary/30 dark:bg-primary-fill/[0.06]">
        <div className={FORM_GROUP_CLASS}>
          <span className={FORM_LABEL_CLASS}>名称</span>
          <input
            type="text"
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
            disabled={formMode === 'edit'}
            placeholder="MCP 服务器名称（字母、数字、-、_）"
            className={`w-full font-mono ${INPUT_CLASS} disabled:opacity-50`}
          />
        </div>
        <div className="flex items-center justify-between px-1">
          <span className="text-caption font-medium text-text-secondary">类型</span>
          <SegmentedControl
            value={form.type}
            onChange={(type) => patch({ type })}
            options={[
              { value: 'stdio', label: '本地命令' },
              { value: 'http', label: '远程 HTTP' }
            ]}
          />
        </div>
        {form.type === 'stdio' ? (
          <>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>启动命令</span>
              <input
                type="text"
                value={form.command}
                onChange={(e) => patch({ command: e.target.value })}
                placeholder="npx"
                className={`w-full font-mono ${INPUT_CLASS}`}
              />
            </div>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>参数</span>
              <StringListEditor rows={form.args} onChange={(args) => patch({ args })} addLabel="添加参数" />
            </div>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>环境变量</span>
              <KvListEditor
                rows={form.env}
                onChange={(env) => patch({ env })}
                keyPlaceholder="键"
                valuePlaceholder="值"
                addLabel="添加环境变量"
              />
            </div>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>工作目录</span>
              <input
                type="text"
                value={form.cwd}
                onChange={(e) => patch({ cwd: e.target.value })}
                placeholder="可选"
                className={`w-full font-mono ${INPUT_CLASS}`}
              />
            </div>
          </>
        ) : (
          <>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>服务地址</span>
              <input
                type="text"
                value={form.url}
                onChange={(e) => patch({ url: e.target.value })}
                placeholder="https://example.com/mcp"
                className={`w-full font-mono ${INPUT_CLASS}`}
              />
            </div>
            <div className={FORM_GROUP_CLASS}>
              <span className={FORM_LABEL_CLASS}>请求头</span>
              <KvListEditor
                rows={form.headers}
                onChange={(headers) => patch({ headers })}
                keyPlaceholder="键"
                valuePlaceholder="值"
                addLabel="添加请求头"
              />
            </div>
          </>
        )}
        <div className="flex items-center justify-between px-1">
          <span className="text-caption font-medium text-text-secondary">工具暴露</span>
          <SegmentedControl value={form.exposure} onChange={(exposure) => patch({ exposure })} options={EXPOSURE_OPTIONS} />
        </div>
        <div className={FORM_GROUP_CLASS}>
          <span className={FORM_LABEL_CLASS}>工具级覆盖</span>
          <textarea
            value={form.toolExposureText}
            onChange={(e) => patch({ toolExposureText: e.target.value })}
            placeholder={'{"read_*": "direct", "write_*": "hidden"}'}
            rows={form.toolExposureText.trim() ? Math.min(6, form.toolExposureText.split('\n').length + 1) : 2}
            spellCheck={false}
            className={`w-full resize-y font-mono ${INPUT_CLASS}`}
          />
        </div>
        {formError && (
          <div className="flex items-center gap-1.5 text-caption text-rose-500 dark:text-rose-300">
            <AppIcon name="error" size={12} />
            <span>{formError}</span>
          </div>
        )}
        <div className="flex items-center gap-2 pt-0.5">
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving || !form.name.trim()} className="px-3.5 text-label">
            {saving ? '保存中…' : formMode === 'edit' ? '保存修改' : '添加服务器'}
          </Button>
          <button
            type="button"
            onClick={() => setFormMode('closed')}
            className="rounded-lg px-3 py-1.5 text-label text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
          >
            取消
          </button>
          <span className="text-caption text-text-secondary/70">新会话生效</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3 text-label">
      {bridgeError && (
        <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-3 py-2 text-caption text-amber-600 dark:text-amber-400">
          <AppIcon name="warning" size={13} className="mt-px shrink-0" />
          <span>MCP 内核加载失败：{bridgeError}</span>
        </div>
      )}
      {configErrors.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/[0.08] px-3 py-2 text-caption text-rose-600 dark:text-rose-400">
          <AppIcon name="error" size={13} className="mt-px shrink-0" />
          <div className="min-w-0">
            {configErrors.map((error) => (
              <div key={error} className="break-all font-mono">{error}</div>
            ))}
          </div>
        </div>
      )}
      {actionError && (
        <div className="flex items-center gap-1.5 text-caption text-rose-500 dark:text-rose-300">
          <AppIcon name="error" size={12} />
          <span>{actionError}</span>
        </div>
      )}
      {renderHeader?.({ canAdd: formMode === 'closed', openAddForm })}

      {formMode !== 'closed' && renderForm()}

      {loading ? (
        <div className="px-1 py-2 text-caption text-text-secondary">加载中…</div>
      ) : servers.length === 0 && formMode === 'closed' ? (
        <button
          type="button"
          onClick={openAddForm}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-300 px-3 py-5 text-label text-text-secondary transition-colors hover:border-primary/40 hover:text-primary dark:border-white/15"
        >
          <AppIcon name="add" size={14} />
          <span>添加 MCP 服务器</span>
        </button>
      ) : (
        <div className="overflow-hidden rounded-lg border border-white/70 bg-white/55 divide-y divide-black/[0.05] dark:border-white/10 dark:bg-white/5 dark:divide-white/10">
          {servers.map((server) => {
            const status = statusOf(server)
            const busy = busyKey !== null && busyKey.endsWith(`:${server.name}`)
            return (
              <div key={server.name} className="px-3 py-2">
                <div className="flex items-center gap-2.5">
                  <AppIcon
                    name={server.type === 'stdio' ? 'terminal' : 'public'}
                    size={14}
                    className="shrink-0 text-text-secondary"
                    title={server.type === 'stdio' ? '本地命令' : '远程 HTTP'}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-text-primary">{server.name}</span>
                      <span className="shrink-0 rounded bg-black/5 px-1.5 py-0.5 text-tiny text-text-secondary dark:bg-white/10">
                        {EXPOSURE_LABELS[server.exposure] ?? server.exposure}
                      </span>
                      {server.exposureAdjusted && (
                        <span
                          title="配置中的 codemode 档位在当前版本不可用，已按 deferred 生效"
                          className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-tiny text-amber-600 dark:text-amber-400"
                        >
                          已调整
                        </span>
                      )}
                      {server.toolCount > 0 && (
                        <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-tiny text-emerald-600 dark:text-emerald-400">
                          {server.toolCount} 个工具
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleTrusted(server)}
                    disabled={busy}
                    title={server.trusted ? '取消信任' : '标记信任'}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
                      server.trusted
                        ? 'text-amber-500 hover:bg-amber-500/10'
                        : 'text-text-secondary/60 hover:bg-black/5 hover:text-text-secondary dark:hover:bg-white/10'
                    }`}
                  >
                    <AppIcon name={server.trusted ? 'verified_user' : 'shield_alert'} size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditForm(server)}
                    disabled={busy}
                    title="编辑"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:opacity-40 dark:hover:bg-white/10"
                  >
                    <AppIcon name="edit" size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemove(server)}
                    disabled={busy}
                    title="删除配置"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-40"
                  >
                    <AppIcon name="delete" size={13} />
                  </button>
                  <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                    <input
                      type="checkbox"
                      aria-label={`启用 ${server.name}`}
                      checked={server.enabled}
                      disabled={busy}
                      onChange={() => void handleToggleEnabled(server)}
                      className="peer sr-only"
                    />
                    <div className="h-5 w-9 rounded-full bg-gray-200 transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-white peer-disabled:opacity-50 dark:bg-gray-700" />
                  </label>
                </div>
                <div className="mt-1 flex items-center gap-1.5 pl-6">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[status.key]}`} />
                  {server.enabled && server.lastError ? (
                    <button
                      type="button"
                      onClick={() => setExpandedError(expandedError === server.name ? null : server.name)}
                      className="flex items-center gap-1 text-caption text-rose-500 transition-colors hover:text-rose-600 dark:text-rose-300 dark:hover:text-rose-200"
                    >
                      <span>{status.label}</span>
                      <AppIcon name={expandedError === server.name ? 'expand_less' : 'expand_more'} size={12} />
                    </button>
                  ) : (
                    <span className="text-caption text-text-secondary/80">{status.label}</span>
                  )}
                  {server.enabled && (
                    <button
                      type="button"
                      onClick={() => void toggleLog(server)}
                      className="ml-auto text-caption text-text-secondary/70 transition-colors hover:text-primary"
                    >
                      日志
                    </button>
                  )}
                </div>
                {expandedError === server.name && (
                  <div className="mt-1.5 space-y-1 rounded-lg bg-rose-500/[0.06] px-2.5 py-2">
                    {server.lastError && (
                      <div className="font-mono text-caption text-rose-500/90 dark:text-rose-300">{server.lastError}</div>
                    )}
                    {server.configErrors.map((err) => (
                      <div key={err} className="font-mono text-caption text-rose-500/90 dark:text-rose-300">{err}</div>
                    ))}
                  </div>
                )}
                {expandedLog === server.name && (
                  <div className="mt-1.5 max-h-32 overflow-y-auto rounded-lg bg-black/[0.03] px-2.5 py-2 dark:bg-white/[0.04]">
                    {(logLines[server.name] ?? []).length === 0 ? (
                      <div className="text-caption text-text-secondary/60">暂无日志</div>
                    ) : (
                      (logLines[server.name] ?? []).map((line, index) => (
                        <div key={index} className="whitespace-pre-wrap break-all font-mono text-tiny text-text-secondary">
                          {line}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      <div className="px-1 text-caption text-text-secondary/80">配置修改后新会话生效，进行中的会话不受影响</div>
    </div>
  )
}
