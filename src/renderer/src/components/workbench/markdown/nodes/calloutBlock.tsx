/**
 * callout 自定义块（GFM alert / 飞书高亮块）—— content 'inline' + props.alertType。
 *
 * 语义契约：
 * - markdown 形态为 GFM alert：`> [!TYPE]` 独占首行 + 逐行 `> ` 前缀，
 *   五种类型 note/tip/important/warning/caution（IR 层 irTypes.ts 冻结）；
 * - 内容与 quote 同构（扁平行内容），行间 hardBreak，序列化归一由 IR 层负责。
 *
 * 渲染语义（飞书高亮块参照）：
 * - 整卡以类型高亮色的低透明色为背景（色值见 bnTheme.css 的 --mc-callout-* 变量，
 *   色彩语义逐字对齐 GitHub alert：note 蓝 / tip 绿 / important 紫 / warning 黄 / caution 红）；
 * - 左侧类型图标着色，点击弹出类型切换弹层（写 props.alertType，markdown 随之改写）；
 * - 圆角与卡片内边距按 DESIGN.md 克制尺度（rounded 8px，无重边框）。
 *
 * 键盘语义（飞书高亮块对齐，2026-11 用户验收修订）：
 * - Enter 为块内换行（enter:'line-break'）——多行内容合并在同一张高亮卡内，
 *   不再分裂出新的独立高亮块；Shift+Enter 缺省同为 line-break，行为一致；
 * - 空块 Enter 复位为段落（emptyEnterResets）——唯一的键盘退出通道；
 * - 行首 Backspace 复位为段落（默认 resetsTo）保持，内容无损。
 * meta.isolating 必须显式 false（缺省回退 true 会破坏退格/选区的邻接语义）。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import type { IrAlertType } from '../core/irTypes'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

export const calloutConfig = {
  type: 'callout' as const,
  propSchema: {
    alertType: {
      default: 'note',
      values: ['note', 'tip', 'important', 'warning', 'caution'] as const
    }
  },
  content: 'inline' as const
}

/** 类型 → emoji 与中文标签（用户验收裁决：图标用 emoji 表示，对齐飞书高亮块
 * 的 emoji 图标形态；emoji 自带色彩，卡片底色/描边仍按类型色渲染） */
export const CALLOUT_TYPE_META: Record<IrAlertType, { emoji: string; label: string }> = {
  note: { emoji: 'ℹ️', label: '提示' },
  tip: { emoji: '💡', label: '技巧' },
  important: { emoji: '❗', label: '重要' },
  warning: { emoji: '⚠️', label: '警告' },
  caution: { emoji: '🛑', label: '注意' }
}

export const CALLOUT_TYPES: readonly IrAlertType[] = ['note', 'tip', 'important', 'warning', 'caution']

interface TypePickerProps {
  anchorRect: DOMRect
  current: IrAlertType
  onPick: (type: IrAlertType) => void
  onClose: () => void
}

/**
 * 类型切换弹层（fixed portal 定位——编辑器内渲染树的 transform/fixed 包含块陷阱
 * 与 BlockActionMenu 相同，必须 portal 到 document.body）。
 * 外点/Esc/滚动关闭，与块操作菜单同交互模式。
 */
function CalloutTypePicker({ anchorRect, current, onPick, onClose }: TypePickerProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  // 弹层 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    const handleScroll = (): void => {
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('scroll', handleScroll, true)
    }
  }, [onClose])

  const width = 148
  const left = Math.min(Math.max(anchorRect.left, 8), window.innerWidth - width - 8)
  const top = anchorRect.bottom + 4

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{ left, top, width }}
      className={`md-solid-menu fixed z-[95] rounded-xl p-1.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}
      onMouseDown={(event) => event.preventDefault()}
    >
      {CALLOUT_TYPES.map((type) => {
        const meta = CALLOUT_TYPE_META[type]
        const active = type === current
        return (
          <button
            key={type}
            type="button"
            role="menuitem"
            onClick={() => onPick(type)}
            className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
              active
                ? 'bg-primary/10 text-primary'
                : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
            }`}
          >
            <span data-alert-type={type} className="mc-callout-picker-icon flex items-center" aria-hidden>
              {meta.emoji}
            </span>
            <span className={`flex-1 text-label ${active ? 'font-medium' : ''}`}>{meta.label}</span>
          </button>
        )
      })}
    </div>,
    document.body
  )
}

export function CalloutRender(props: ReactCustomBlockRenderProps<typeof calloutConfig>): JSX.Element {
  const alertType = props.block.props.alertType as IrAlertType
  const iconRef = useRef<HTMLButtonElement | null>(null)
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null)

  const meta = CALLOUT_TYPE_META[alertType] ?? CALLOUT_TYPE_META.note

  return (
    <div className="mc-callout" data-alert-type={alertType}>
      <button
        ref={iconRef}
        type="button"
        contentEditable={false}
        className="mc-callout-icon"
        title={`高亮块 · ${meta.label}（点击切换类型）`}
        onClick={() => {
          if (pickerAnchor) {
            setPickerAnchor(null)
            return
          }
          const rect = iconRef.current?.getBoundingClientRect()
          if (rect) setPickerAnchor(rect)
        }}
      >
        <span className="mc-callout-emoji" aria-hidden>
          {meta.emoji}
        </span>
      </button>
      {/* contentRef 是 BN 可编辑行内内容的挂载点 */}
      <span ref={props.contentRef} className="mc-callout-content" />
      {pickerAnchor && (
        <CalloutTypePicker
          anchorRect={pickerAnchor}
          current={alertType}
          onPick={(type) => {
            props.editor.updateBlock(props.block, { props: { alertType: type } })
            setPickerAnchor(null)
          }}
          onClose={() => setPickerAnchor(null)}
        />
      )}
    </div>
  )
}

export const calloutBlockSpec = createReactBlockSpec(calloutConfig, {
  meta: {
    isolating: false
  },
  experimental_keyboard: {
    enter: 'line-break',
    emptyEnterResets: true
  },
  render: CalloutRender
})
