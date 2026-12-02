import Modal, { ModalHeader } from '../../ui/Modal'
import { AgentProviderSettings } from './AgentProviderSettings'

interface AgentSettingsDialogProps {
  isOpen: boolean
  onClose: () => void
}

export function AgentSettingsDialog({ isOpen, onClose }: AgentSettingsDialogProps): JSX.Element | null {
  return (
    <Modal open={isOpen} onClose={onClose} size="lg" variant="glass" className="max-w-xl h-[85vh]">
      <ModalHeader title="模型和供应商" icon="key" onClose={onClose} />

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <AgentProviderSettings />
      </div>
    </Modal>
  )
}
