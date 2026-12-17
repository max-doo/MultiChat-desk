import { useEffect, useState, type ReactNode } from 'react'
import Modal from './ui/Modal'

interface RenameModalFooterHelpers {
  setValue: (value: string) => void
}

interface RenameModalProps {
  isOpen: boolean
  title?: string
  placeholder?: string
  initialValue?: string
  confirmText?: string
  cancelText?: string
  footerStart?: ReactNode | ((helpers: RenameModalFooterHelpers) => ReactNode)
  onConfirm: (value: string) => void | Promise<void>
  onCancel: () => void
}

function RenameModal({
  isOpen,
  title = '重命名',
  placeholder = '输入新的名称',
  initialValue = '',
  confirmText = '保存',
  cancelText = '取消',
  footerStart,
  onConfirm,
  onCancel
}: RenameModalProps): JSX.Element | null {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [isConfirming, setIsConfirming] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setValue(initialValue || '')
    setError('')
    setIsConfirming(false)
  }, [isOpen, initialValue])

  const handleConfirm = async (): Promise<void> => {
    const trimmed = value.trim()
    if (!trimmed) {
      setError('名称不能为空')
      return
    }
    if (isConfirming) return
    setIsConfirming(true)
    try {
      await onConfirm(trimmed)
    } finally {
      setIsConfirming(false)
    }
  }

  const setInputValue = (next: string): void => {
    setValue(next)
    setError('')
  }

  return (
    <Modal open={isOpen} onClose={onCancel} size="md" variant="glass">
      <div>
        <div className="border-b border-border-subtle px-6 pb-4 pt-5">
          <h3 className="text-title font-semibold text-fg-primary">{title}</h3>
        </div>
        <div className="px-6 py-5">
          <input
            value={value}
            maxLength={48}
            onChange={(e) => {
              setValue(e.target.value)
              if (error) setError('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleConfirm()
              if (e.key === 'Escape') onCancel()
            }}
            className="w-full rounded-lg border border-border-subtle bg-surface-input px-4 py-2.5 text-body text-fg-primary placeholder:text-fg-muted focus:border-primary focus:bg-surface-solid focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            placeholder={placeholder}
            autoFocus
          />
          {error ? (
            <div className="mt-2 text-body text-danger">{error}</div>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-3 px-6 pb-5">
          {typeof footerStart === 'function' ? footerStart({ setValue: setInputValue }) : footerStart}
          <div className="ml-auto flex items-center gap-3">
          <button
            onClick={onCancel}
            disabled={isConfirming}
            className="rounded-lg border border-border-subtle bg-surface-subtle px-4 py-2 text-body text-fg-muted transition-all hover:bg-surface-active hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cancelText}
          </button>
          <button
            onClick={handleConfirm}
            disabled={isConfirming}
            className="rounded-lg bg-primary-fill px-4 py-2 text-body font-medium text-on-fill transition-all hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {confirmText}
          </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export default RenameModal

