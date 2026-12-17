import { useEffect, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
import { Button, WORKBENCH_INPUT_CLASS } from '../../ui/FormControls'
import type { AgentAuthOperation } from '../../../types/agent'

interface AgentAuthDialogProps {
  operation: AgentAuthOperation | null
  onClose: () => void
  onSubmit: (operationId: string, value: string) => Promise<boolean>
  onCancel: (operationId: string) => Promise<boolean>
  inline?: boolean
}

const STATUS_LABELS: Record<AgentAuthOperation['status'], string> = {
  running: '处理中',
  waiting: '等待输入',
  success: '已完成',
  error: '失败',
  cancelled: '已取消'
}

export function AgentAuthDialog({
  operation,
  onClose,
  onSubmit,
  onCancel,
  inline = false
}: AgentAuthDialogProps): JSX.Element | null {
  const [value, setValue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setValue('')
    setCopied(false)
  }, [operation?.id, operation?.prompt?.id])

  if (!operation) return null

  const isActive = operation.status === 'running' || operation.status === 'waiting'
  const canSubmit = Boolean(operation.prompt) && value.trim().length > 0 && !submitting

  const handleSubmit = async (): Promise<void> => {
    if (!operation.prompt || !canSubmit) return
    setSubmitting(true)
    await onSubmit(operation.id, value)
    setSubmitting(false)
  }

  const handleCopyCode = async (code: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const statusColor =
    operation.status === 'error'
      ? 'text-danger'
      : operation.status === 'success'
        ? 'text-success'
        : 'text-primary'

  const panelContent = (
    <>
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-4 py-3">
        <div className="min-w-0">
          <div className="text-caption text-fg-muted">供应商认证</div>
          <h3 className="truncate text-body font-semibold text-fg-primary">{operation.providerName}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
          title="关闭"
        >
          <AppIcon name="close" size={16} />
        </button>
      </div>

      <div className="flex items-center gap-2 px-4 py-2.5 text-label">
        <span className={`font-medium ${statusColor}`}>{STATUS_LABELS[operation.status]}</span>
        <span className="text-fg-muted">{operation.type === 'oauth' ? 'OAuth' : 'API Key'}</span>
        {operation.status === 'running' && <AppIcon name="progress_activity" size={15} className="ml-auto animate-spin text-primary" />}
        {operation.status === 'waiting' && <AppIcon name="keyboard" size={15} className="ml-auto text-fg-muted" />}
        {operation.status === 'success' && <AppIcon name="check" size={15} className="ml-auto text-success" />}
      </div>

      <div className="max-h-56 space-y-2 overflow-y-auto px-4 pb-3">
        {operation.events.length === 0 && operation.status === 'running' && (
          <div className="text-caption text-fg-muted">等待供应商响应…</div>
        )}
        {operation.events.map((event, index) => (
          <div
            key={`${event.type}:${index}`}
            className="space-y-1 rounded-lg border border-border-subtle bg-surface-panel px-3 py-2 text-label text-fg-primary"
          >
            {event.message && <p className="break-words leading-relaxed">{event.message}</p>}
            {event.instructions && <p className="leading-relaxed text-fg-muted">{event.instructions}</p>}
            {event.type === 'auth_url' && event.url && (
              <a
                href={event.url}
                target="_blank"
                rel="noreferrer"
                className="break-all text-primary hover:underline"
              >
                重新打开授权页面
              </a>
            )}
            {event.type === 'device_code' && (
              <div className="flex items-center gap-2">
                <a
                  href={event.verificationUri}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  重新打开验证页面
                </a>
                <code className="rounded border border-border-subtle bg-surface-code px-1.5 py-0.5 font-mono text-caption">
                  {event.userCode}
                </code>
                <button
                  type="button"
                  onClick={() => event.userCode && void handleCopyCode(event.userCode)}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-primary"
                  title="复制验证码"
                >
                  {copied ? <AppIcon name="check" size={14} className="text-success" /> : <AppIcon name="content_copy" size={14} />}
                </button>
              </div>
            )}
            {event.links?.map((link) => (
              <a
                key={link.url}
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="block break-all text-primary hover:underline"
              >
                {link.label || link.url}
              </a>
            ))}
          </div>
        ))}
        {operation.error && (
          <div className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-label text-danger">
            <AppIcon name="error" size={15} className="mt-0.5 shrink-0" />
            <span className="break-words">{operation.error}</span>
          </div>
        )}
      </div>

      {operation.prompt && (
        <div className="space-y-2 px-4 pb-3">
          <label className="block text-label font-medium text-fg-primary">{operation.prompt.message}</label>
          {operation.prompt.type === 'select' ? (
            <select
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className={`w-full ${WORKBENCH_INPUT_CLASS}`}
            >
              <option value="">请选择</option>
              {operation.prompt.options?.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={operation.prompt.type === 'secret' ? 'password' : 'text'}
              value={value}
              autoFocus
              autoComplete="off"
              placeholder={operation.prompt.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSubmit()
              }}
              className={`w-full font-mono ${WORKBENCH_INPUT_CLASS}`}
            />
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-4 py-2.5">
        {isActive && (
          <Button variant="secondary" size="sm" onClick={() => void onCancel(operation.id)}>
            取消
          </Button>
        )}
        {operation.prompt && (
          <Button variant="primary" size="sm" onClick={() => void handleSubmit()} disabled={!canSubmit}>
            {submitting ? '提交中…' : '提交'}
          </Button>
        )}
        {!isActive && !operation.prompt && (
          <Button variant="primary" size="sm" onClick={onClose}>
            完成
          </Button>
        )}
      </div>
    </>
  )

  if (inline) {
    return (
      <div className="mt-2 flex flex-col overflow-hidden rounded-lg border border-primary/25 bg-surface-panel text-fg-primary">
        {panelContent}
      </div>
    )
  }

  // 特例 z-[110]：认证弹窗可从 AgentSettingsDialog（z-modal 100）内触发，需稳定叠放在设置弹窗之上
  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      variant="glass"
      zIndexClass="z-[110]"
      closeOnBackdrop={false}
    >
      {panelContent}
    </Modal>
  )
}
