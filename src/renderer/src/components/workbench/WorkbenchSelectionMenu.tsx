import { forwardRef } from 'react'
import { createPortal } from 'react-dom'
import type { WorkbenchAiAction } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import { readerScopeAttributes, useReaderCanvasScope } from './markdown/darkCanvasContext'

export interface SelectionMenuActionItem {
  action: WorkbenchAiAction | 'mindmap' | 'send_to_agent'
  label: string
  icon: string
  color: string
}

export const WORKBENCH_AI_SELECTION_ACTIONS: SelectionMenuActionItem[] = [
  { action: 'send_to_agent', label: '发送到Agent', icon: 'smart_toy', color: 'text-primary' },
  { action: 'ask', label: '向 AI 提问', icon: 'chat', color: 'text-primary' },
  { action: 'explain', label: '解释此内容', icon: 'psychology', color: 'text-accent-purple' },
  { action: 'polish', label: '语言润色', icon: 'auto_fix_high', color: 'text-success' },
  { action: 'summarize', label: '提取关键要点', icon: 'format_list_bulleted', color: 'text-accent-cyan' },
  { action: 'mindmap', label: '生成思维导图', icon: 'diagram_flow_horizontal', color: 'text-accent-indigo' }
]

interface WorkbenchSelectionMenuProps {
  x: number
  y: number
  items: SelectionMenuActionItem[]
  onSelectAction: (action: WorkbenchAiAction | 'mindmap' | 'send_to_agent') => void
  onCopy: () => void
  /** 复制 markdown 原文切片（仅 markdown 编辑器等有能力提取原文的入口提供） */
  onCopyMarkdown?: () => void
  /**
   * 菜单表面材质：glass（默认，毛玻璃）/ solid（md-solid-menu 实色表面）。
   */
  surface?: 'glass' | 'solid'
}

/** Markdown / PDF / Word 文本选区共用的 AI 快捷右键菜单。 */
const WorkbenchSelectionMenu = forwardRef<HTMLDivElement, WorkbenchSelectionMenuProps>(
  function WorkbenchSelectionMenu({ x, y, items, onSelectAction, onCopy, onCopyMarkdown, surface = 'glass' }, ref) {
    const readerScope = useReaderCanvasScope()
    // 挂到 document.body：x/y 本就是视口坐标，渲染在面板内部会被 overflow 裁剪或 transform 破坏 fixed 定位。
    return createPortal(
      <div
        ref={ref}
        key={`${x}-${y}`}
        {...readerScopeAttributes(readerScope)}
        className={`fixed z-popover min-w-[190px] py-1.5 ${surface === 'solid' ? 'md-solid-menu' : 'liquid-glass-menu'} rounded-xl text-body context-menu-animate`}
        style={{ left: x, top: y }}
      >
        {items.map((item) => (
          <button
            key={item.action}
            type="button"
            onClick={() => onSelectAction(item.action)}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-fg-primary hover:bg-surface-hover transition-colors"
          >
            <AppIcon name={item.icon} size={19} className={item.color} />
            <span className="font-medium">{item.label}</span>
          </button>
        ))}
        <div className="my-1 border-t border-border-subtle" />
        <button
          type="button"
          onClick={onCopy}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors"
        >
          <AppIcon name="content_copy" size={19} />
          <span>复制选中文本</span>
        </button>
        {onCopyMarkdown && (
          <button
            type="button"
            onClick={onCopyMarkdown}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors"
          >
            <AppIcon name="code" size={19} />
            <span>复制 Markdown</span>
          </button>
        )}
      </div>,
      document.body
    )
  }
)

export default WorkbenchSelectionMenu
