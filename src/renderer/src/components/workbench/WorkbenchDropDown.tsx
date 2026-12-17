import * as React from 'react'
import {
  type JSX,
  useLayoutEffect,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import { readerScopeAttributes, useReaderCanvasScope } from './markdown/darkCanvasContext'

/**
 * 参考 lexical-playground 的 ui/DropDown.tsx 实现的工具栏下拉组件。
 * 关键行为与 playground 保持一致：
 * - 菜单通过 createPortal 挂到 document.body，fixed 定位，不受工具栏 overflow 裁剪
 * - 点击外部 / Esc / Tab 关闭，关闭后焦点还给触发按钮
 * - 打开时自动高亮第一项，支持 ArrowUp/ArrowDown 在菜单项间移动焦点
 */

type WorkbenchDropDownContextType = {
  registerItem: (ref: React.RefObject<HTMLButtonElement | null>) => void
  closeMenu: () => void
}

const WorkbenchDropDownContext = React.createContext<WorkbenchDropDownContextType | null>(null)

const DROP_DOWN_PADDING = 4
const VIEWPORT_EDGE_PADDING = 8

export function WorkbenchDropDownItem({
  children,
  className,
  onClick,
  title,
  disabled = false
}: {
  children: ReactNode
  className?: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  title?: string
  disabled?: boolean
}): JSX.Element {
  const ref = useRef<HTMLButtonElement | null>(null)
  const context = React.useContext(WorkbenchDropDownContext)

  if (context === null) {
    throw new Error('WorkbenchDropDownItem must be used within a WorkbenchDropDown')
  }

  const { registerItem, closeMenu } = context

  useEffect(() => {
    if (ref.current) {
      registerItem(ref)
    }
  }, [registerItem])

  return (
    <button
      ref={ref}
      className={className}
      onClick={(event) => {
        // 点选即执行并关闭：外部点击监听对菜单
        // 内部 click 有 contains 短路，不经此通道菜单永远不会因选项而关闭
        onClick(event)
        if (!event.defaultPrevented) closeMenu()
      }}
      title={title}
      type="button"
      disabled={disabled}
    >
      {children}
    </button>
  )
}

export function WorkbenchDropDownDivider(): JSX.Element {
  return <div className="my-1 border-t border-border-subtle" />
}

function DropDownItems({
  children,
  dropDownRef,
  onClose
}: {
  children: ReactNode
  dropDownRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
}): JSX.Element {
  const readerScope = useReaderCanvasScope()
  const readerAttributes = readerScopeAttributes(readerScope)
  const [items, setItems] = useState<React.RefObject<HTMLButtonElement | null>[]>()
  const [highlightedItem, setHighlightedItem] =
    useState<React.RefObject<HTMLButtonElement | null>>()

  const registerItem = useCallback(
    (itemRef: React.RefObject<HTMLButtonElement | null>) => {
      setItems((prev) => (prev ? [...prev, itemRef] : [itemRef]))
    },
    [setItems]
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key

    if (['Escape', 'ArrowUp', 'ArrowDown', 'Tab'].includes(key)) {
      event.preventDefault()
    }

    if (key === 'Escape' || key === 'Tab') {
      // Esc 的第一语义是关闭菜单本身；不拦冒泡会让宿主的 document 级 Esc
      // 监听器（如网格"清空选区"）同键触发，一次按键两层状态同时变化
      event.stopPropagation()
      onClose()
      return
    }
    if (!items) return

    if (key === 'ArrowUp') {
      setHighlightedItem((prev) => {
        if (!prev) return items[0]
        const index = items.indexOf(prev) - 1
        return items[index === -1 ? items.length - 1 : index]
      })
    } else if (key === 'ArrowDown') {
      setHighlightedItem((prev) => {
        if (!prev) return items[0]
        return items[items.indexOf(prev) + 1]
      })
    }
  }

  const contextValue = useMemo(() => ({ registerItem, closeMenu: onClose }), [registerItem, onClose])

  useEffect(() => {
    if (items && !highlightedItem) {
      setHighlightedItem(items[0])
    }
    if (highlightedItem?.current) {
      highlightedItem.current.focus()
    }
  }, [items, highlightedItem])

  return (
    <WorkbenchDropDownContext.Provider value={contextValue}>
      <div
        ref={dropDownRef as React.RefObject<HTMLDivElement>}
        onKeyDown={handleKeyDown}
        {...readerAttributes}
        className="fixed z-popover py-1 md-solid-menu rounded-xl text-body context-menu-animate"
        style={{ top: -10000, left: -10000 }}
        role="menu"
      >
        {children}
      </div>
    </WorkbenchDropDownContext.Provider>
  )
}

export default function WorkbenchDropDown({
  disabled = false,
  buttonAriaLabel,
  buttonTitle,
  buttonContent,
  buttonClassName = '',
  children
}: {
  disabled?: boolean
  buttonAriaLabel?: string
  buttonTitle?: string
  buttonContent: ReactNode
  buttonClassName?: string
  children: ReactNode
}): JSX.Element {
  const dropDownRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [showDropDown, setShowDropDown] = useState(false)

  const handleClose = useCallback(() => {
    setShowDropDown(false)
    buttonRef.current?.focus()
  }, [])

  // useLayoutEffect：浏览器绘制前同步完成定位，避免首帧闪现后瞬移的跳动
  useLayoutEffect(() => {
    const button = buttonRef.current
    const dropDown = dropDownRef.current
    if (showDropDown && button !== null && dropDown !== null) {
      const { top, left } = button.getBoundingClientRect()
      dropDown.style.top = `${top + button.offsetHeight + DROP_DOWN_PADDING}px`
      dropDown.style.left = `${Math.max(
        VIEWPORT_EDGE_PADDING,
        Math.min(left, window.innerWidth - dropDown.offsetWidth - VIEWPORT_EDGE_PADDING)
      )}px`
    }
  }, [showDropDown])

  useEffect(() => {
    const button = buttonRef.current
    if (button !== null && showDropDown) {
      const handle = (event: PointerEvent) => {
        const target = event.target
        if (!(target instanceof Node)) return
        if (dropDownRef.current?.contains(target)) return
        if (!button.contains(target)) {
          setShowDropDown(false)
        }
      }
      const doc = button.ownerDocument
      const view = doc.defaultView
      const handleWindowBlur = () => {
        setShowDropDown(false)
      }
      doc.addEventListener('click', handle)
      view?.addEventListener('blur', handleWindowBlur)
      return () => {
        doc.removeEventListener('click', handle)
        view?.removeEventListener('blur', handleWindowBlur)
      }
    }
  }, [showDropDown])

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label={buttonAriaLabel}
        title={buttonTitle}
        className={buttonClassName}
        onClick={() => setShowDropDown((prev) => !prev)}
        ref={buttonRef}
      >
        {buttonContent}
      </button>

      {showDropDown &&
        createPortal(
          <DropDownItems dropDownRef={dropDownRef} onClose={handleClose}>
            {children}
          </DropDownItems>,
          buttonRef.current?.ownerDocument?.body ?? document.body
        )}
    </>
  )
}
