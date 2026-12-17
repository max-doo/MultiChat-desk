import { useCallback } from 'react'
import ConfirmModal from '../../ConfirmModal'
import RenameModal from '../../RenameModal'
import { AgentSessionNamingAction } from './AgentSessionNamingAction'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../WorkbenchImageLightbox'
import { AgentWorkerOverlays } from './AgentWorkerOverlays'
import { BackgroundApprovalBanner, type BackgroundApprovalGroup } from './BackgroundApprovalBanner'
import { baseName } from './agentRenderUtils'

interface AgentSessionTarget {
  id: string
  title: string
}

interface AgentOverlayHostProps {
  backgroundApprovalGroups: BackgroundApprovalGroup[]
  onGoToSession: (sessionId: string) => void
  deleteTarget: AgentSessionTarget | null
  renameTarget: AgentSessionTarget | null
  pendingForeignSession: { id: string; cwd: string } | null
  deleteSession: (sessionId: string) => Promise<boolean>
  renameSession: (sessionId: string, name: string) => Promise<boolean>
  setDeleteTarget: (value: null) => void
  setRenameTarget: (value: null) => void
  handleConfirmForeignSession: () => Promise<void>
  setPendingForeignSession: (value: null) => void
  lightboxIndex: number
  conversationLightboxItems: LightboxImageItem[]
  setLightboxIndex: (index: number) => void
  handleAttachLightboxImage: (item: LightboxImageItem) => void
}

/** Agent 面板浮层宿主：后台审批条、Worker 抽屉锚点、确认弹窗与图片灯箱。 */
export function AgentOverlayHost({
  backgroundApprovalGroups,
  onGoToSession,
  deleteTarget,
  renameTarget,
  pendingForeignSession,
  deleteSession,
  renameSession,
  setDeleteTarget,
  setRenameTarget,
  handleConfirmForeignSession,
  setPendingForeignSession,
  lightboxIndex,
  conversationLightboxItems,
  setLightboxIndex,
  handleAttachLightboxImage
}: AgentOverlayHostProps): JSX.Element {
  const handleConfirmDeleteSession = useCallback(async (): Promise<void> => {
    if (!deleteTarget) return
    await deleteSession(deleteTarget.id)
    setDeleteTarget(null)
  }, [deleteTarget, deleteSession, setDeleteTarget])

  return (
    <>
      <BackgroundApprovalBanner
        groups={backgroundApprovalGroups}
        onGoToSession={onGoToSession}
      />
      <AgentWorkerOverlays />

        <ConfirmModal
          isOpen={deleteTarget !== null}
          title="删除会话"
          message={deleteTarget ? `确定要删除会话「${deleteTarget.title}」吗？此操作无法撤销。` : ''}
          confirmText="确认删除"
          onConfirm={handleConfirmDeleteSession}
          onCancel={() => setDeleteTarget(null)}
        />

        <RenameModal
          isOpen={renameTarget !== null}
          title="重命名会话"
          placeholder="输入新的会话标题"
          initialValue={renameTarget?.title ?? ''}
          footerStart={(helpers) => renameTarget ? (
            <AgentSessionNamingAction
              open={renameTarget !== null}
              sessionId={renameTarget.id}
              onApplyTitle={helpers.setValue}
              onCloseModal={() => setRenameTarget(null)}
            />
          ) : undefined}
          onConfirm={async (value) => {
            if (renameTarget) {
              await renameSession(renameTarget.id, value)
            }
            setRenameTarget(null)
          }}
          onCancel={() => setRenameTarget(null)}
        />

        <ConfirmModal
          isOpen={pendingForeignSession !== null}
          title="切换工作区"
          message={
            pendingForeignSession
              ? `该对话属于工作区「${baseName(pendingForeignSession.cwd)}」，切换并继续？`
              : ''
          }
          confirmText="切换并打开"
          type="info"
          onConfirm={handleConfirmForeignSession}
          onCancel={() => setPendingForeignSession(null)}
        />

        <WorkbenchImageLightbox
          open={lightboxIndex >= 0 && lightboxIndex < conversationLightboxItems.length}
          items={conversationLightboxItems}
          activeIndex={lightboxIndex}
          onSelectIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(-1)}
          hideSendToAi
          onAttachToComposer={handleAttachLightboxImage}
        />
    </>
  )
}
