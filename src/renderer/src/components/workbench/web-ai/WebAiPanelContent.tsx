// Web AI 侧边栏面板内容：多平台 display 保活渲染、拖拽感应层与 toast 区域的局部组合。
// 每张 WebviewCard 的 props/key/display 包装/governorKey/browserUse visible/ref 回调
// 与原宿主内联 JSX 完全一致——面板切换只 display/调度，绝不 remount。

import type { ReactNode } from 'react'
import WebviewCard, { type WebviewCardRef } from '../../WebviewCard'
import { kbAiWebviewInstanceId } from '../kbPanelKeys'
import type { KbPanelInstance } from '../../../store/workbenchStore'
import type { ModelConfig } from '../../../store/appStore'
import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'
import { AppIcon } from '../../icons/AppIcon'
import {
  webAiToastContainerClass,
  webAiToastIconClass,
  webAiToastIconName,
  type WebAiToastState
} from './webAiToast'

export interface WebAiPanelContentProps {
  panel: KbPanelInstance
  visible: boolean
  headerLeading?: ReactNode
  headerActions?: ReactNode
  mountedSidebarModels: Set<string>
  availableModels: ModelConfig[]
  currentModelId: string
  getCardRefCallback: (modelId: string, governorKey: string) => (ref: WebviewCardRef | null) => void
  /** webview dom-ready 后宿主侧 wcId 注册与 preserved state 恢复 */
  onWebviewReady: (modelId: string, wcId: number) => void
  /** 平台就地切换（宿主经 store 写 panel.platform） */
  onPlatformChange: (nextModelId: string) => void
  toast: WebAiToastState | null
  isUploading: boolean
  onStopWaitingForUpload: () => void
  isDraggingActive: boolean
  draggingNodes: WorkbenchFileNode[] | null
  setIsExternalFileDragging: React.Dispatch<React.SetStateAction<boolean>>
  handleDrop: (e: React.DragEvent) => Promise<void>
}

export default function WebAiPanelContent({
  panel,
  visible,
  headerLeading,
  headerActions,
  mountedSidebarModels,
  availableModels,
  currentModelId,
  getCardRefCallback,
  onWebviewReady,
  onPlatformChange,
  toast,
  isUploading,
  onStopWaitingForUpload,
  isDraggingActive,
  draggingNodes,
  setIsExternalFileDragging,
  handleDrop
}: WebAiPanelContentProps): JSX.Element {
  return (
    <div
      onDragEnter={(e) => {
        if (!draggingNodes && e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setIsExternalFileDragging(true)
        }
      }}
      className="flex flex-col h-full flex-1 min-w-0 bg-white dark:bg-gray-900 border-l border-black/5 dark:border-white/5 overflow-hidden relative"
    >
      {/* 浮动上传状态提示 */}
      {toast && (
        <div
          data-upload-toast
          className={`absolute top-28 left-1/2 -translate-x-1/2 max-w-[calc(100%-1.5rem)] px-4 py-2.5 rounded-xl text-body font-medium flex items-center gap-2 shadow-float z-popover notification-popup backdrop-blur-md transition-all ${webAiToastContainerClass(toast.type)}`}
        >
          <AppIcon
            name={webAiToastIconName(toast.type)}
            size={16}
            className={`flex-shrink-0 ${webAiToastIconClass(toast.type)}`}
          />
          <span className="min-w-0 break-words text-center leading-relaxed line-clamp-2">{toast.message}</span>
          {isUploading && (
            <button
              type="button"
              onClick={onStopWaitingForUpload}
              className="shrink-0 px-2 py-1 rounded-md text-label font-medium text-blue-700 bg-blue-500/10 hover:bg-blue-500/20 transition-colors dark:text-blue-300"
            >
              停止等待
            </button>
          )}
        </div>
      )}

      <div className="flex-1 relative overflow-hidden bg-white dark:bg-gray-900">
        {/* 拖拽感应层：覆盖于 webview 上层，防止 guest webview 吞噬 host 拖拽事件（完全透明，无遮罩与提示，自然无感交互） */}
        {isDraggingActive && (
          <div
            onDragEnter={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.dataTransfer) {
                try {
                  e.dataTransfer.dropEffect = 'copy'
                } catch {
                  // ignore
                }
              }
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setIsExternalFileDragging(false)
            }}
            onDrop={handleDrop}
            className="absolute inset-0 z-popover bg-transparent cursor-copy"
          />
        )}

        {Array.from(mountedSidebarModels).map((modelId) => {
          const cardModel = availableModels.find((m) => m.id === modelId)
          if (!cardModel) return null
          const shown = modelId === currentModelId
          const governorKey = kbAiWebviewInstanceId(panel, modelId)
          return (
            <div key={modelId} className="h-full w-full" style={{ display: shown ? 'block' : 'none' }}>
              <WebviewCard
                id={cardModel.id}
                name={cardModel.name}
                url={cardModel.url}
                logo={cardModel.logo}
                enabled={true}
                slotIndex={99}
                compact={true}
                isolated={true}
                flat={true}
                kbCompactHeader={true}
                captureContext="workbench"
                webviewInstanceId={governorKey}
                browserUse={{
                  paneId: governorKey,
                  surface: 'workbench',
                  visible: visible && shown,
                  label: cardModel.name,
                  platformId: cardModel.id
                }}
                headerLeading={shown ? headerLeading : undefined}
                headerActions={shown ? headerActions : undefined}
                onModelChange={(nextModelId) => {
                  // 平台就地切换（还原槽位时代语义）：实例 id 与位置不变，
                  // 多平台保活挂载由 visited 集合承担
                  if (nextModelId && nextModelId !== panel.platform) {
                    onPlatformChange(nextModelId)
                  }
                }}
                onWebviewReady={(wcId) => onWebviewReady(modelId, wcId)}
                ref={getCardRefCallback(modelId, governorKey)}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
