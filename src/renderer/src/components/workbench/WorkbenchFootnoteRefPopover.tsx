import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../icons/AppIcon'
import { useReaderScopeAttributes } from './markdown/darkCanvasContext'

const POPOVER_WIDTH = 320
const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 6
const ESTIMATED_HEIGHT = 168

interface WorkbenchFootnoteRefPopoverProps {
  anchorRect: DOMRect
  /** 引用编号（展示用，不可在此编辑——编号语义由插入弹层负责） */
  footnoteId: string
  /** 定义块的当前 Markdown 内容；定义缺失时为 null */
  initialContent: string | null
  /** 是否存在可跳转的定义（缺失时定位动作不可用） */
  hasDefinition: boolean
  onSave: (content: string) => void
  onLocate: () => void
  onDeleteRef: () => void
  onClose: () => void
}

/**
 * 点击脚注引用徽章弹出的编辑菜单：
 * - 就地编辑定义 Markdown（留空合法——空定义导出 `[^id]:`）；
 * - 「定位定义」显式承担原跳转语义（点击引用本体不再跳转）；
 * - 「删除引用」只删当前引用原子，定义与可能的其他引用保留（1 对多复用语义）。
 * 内容编辑是多行 Markdown 语义：Enter 换行、Ctrl+Enter 保存、Esc 取消。
 */
export default function WorkbenchFootnoteRefPopover({
  anchorRect,
  footnoteId,
  initialContent,
  hasDefinition,
  onSave,
  onLocate,
  onDeleteRef,
  onClose
}: WorkbenchFootnoteRefPopoverProps): JSX.Element {
  const [content, setContent] = useState(initialContent ?? '')
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const readerAttributes = useReaderScopeAttributes()

  const position = useMemo(() => {
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
    const left = Math.min(
      Math.max(anchorRect.left + anchorRect.width / 2 - width / 2, VIEWPORT_MARGIN),
      window.innerWidth - width - VIEWPORT_MARGIN
    )
    const below = anchorRect.bottom + ANCHOR_GAP
    const top =
      below + ESTIMATED_HEIGHT <= window.innerHeight - VIEWPORT_MARGIN
        ? below
        : Math.max(anchorRect.top - ESTIMATED_HEIGHT - ANCHOR_GAP, VIEWPORT_MARGIN)
    return { width, left, top }
  }, [anchorRect])

  useLayoutEffect(() => {
    textareaRef.current?.focus()
  }, [])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (popoverRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [onClose])

  const save = (): void => {
    onSave(content)
    onClose()
  }

  const missing = initialContent === null

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="编辑脚注"
      {...readerAttributes}
      className={`fixed z-[120] md-solid-menu rounded-xl p-2.5 context-menu-animate ${
        position.top < anchorRect.top ? 'context-menu-animate-up' : ''
      }`}
      style={{ width: position.width, left: position.left, top: position.top }}
    >
      <div className="flex items-center gap-1.5 px-0.5 pb-1.5">
        <span className="rounded bg-primary-fill/15 px-1.5 py-0.5 text-caption font-semibold leading-none text-primary">
          {footnoteId}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            disabled={!hasDefinition}
            onClick={() => {
              onLocate()
              onClose()
            }}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:opacity-35 disabled:hover:bg-transparent dark:hover:bg-white/10 reader-dark:hover:bg-white/10"
            title={hasDefinition ? '定位定义' : '未找到该脚注的定义'}
            aria-label="定位定义"
          >
            <AppIcon name="location_on" size={17} />
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteRef()
              onClose()
            }}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 reader-dark:hover:text-red-400"
            title="删除引用"
            aria-label="删除引用"
          >
            <AppIcon name="delete" size={17} />
          </button>
        </div>
      </div>

      <textarea
        ref={textareaRef}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          if (!e.ctrlKey && !e.metaKey) return
          e.preventDefault()
          save()
        }}
        placeholder="脚注内容"
        aria-label="脚注内容"
        spellCheck={false}
        rows={3}
        className="w-full resize-none rounded-lg border border-black/10 bg-transparent px-2.5 py-2 text-body text-text-primary outline-none focus:border-primary/50 dark:border-white/10 reader-dark:border-white/10"
      />

      <div className="mt-2 flex items-center justify-end gap-2">
        {missing && <span className="mr-auto text-caption text-amber-600 dark:text-amber-400 reader-dark:text-amber-400">定义缺失，保存即补全</span>}
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-2.5 py-1 text-label text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10 reader-dark:hover:bg-white/10"
        >
          取消
        </button>
        <button
          type="button"
          onClick={save}
          className="rounded-lg bg-primary-fill px-2.5 py-1 text-label font-medium text-white transition-colors hover:bg-primary-fill/90"
        >
          保存
        </button>
      </div>
    </div>,
    document.body
  )
}
