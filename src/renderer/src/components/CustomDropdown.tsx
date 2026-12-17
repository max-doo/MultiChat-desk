import { useState, useEffect, useLayoutEffect, useRef, Fragment } from 'react'
import { createPortal } from 'react-dom'
import type React from 'react'
import { AppIcon } from './icons/AppIcon'
import { useReaderScopeAttributes } from './workbench/markdown/darkCanvasContext'

export interface DropdownOption<T = string> {
  value: T
  label: string
  logo?: string
  description?: string
  [key: string]: unknown
}

interface CustomDropdownProps<T = string> {
  options?: DropdownOption<T>[]
  value: T | null
  onChange: (value: T) => void
  placeholder?: string
  label?: string
  disabled?: boolean
  className?: string
  dropdownWidth?: string
  direction?: 'down' | 'up'
  buttonClassName?: string
  /** 提供时忽略 options；参数用于关闭菜单。 */
  renderContent?: (onClose: () => void) => React.ReactNode
  renderOption?: (option: DropdownOption<T>, isSelected: boolean, onSelect: () => void) => React.ReactNode
  /** 未提供时按当前 value 从 options 派生显示文本。 */
  displayText?: string
  renderButton?: () => React.ReactNode
  onOpenChange?: (open: boolean) => void
  hideArrow?: boolean
}

function CustomDropdown<T = string>({
  options = [],
  value,
  onChange,
  placeholder = '请选择',
  label,
  disabled = false,
  className = '',
  dropdownWidth = 'w-full',
  direction = 'down',
  buttonClassName = '',
  renderContent,
  renderOption,
  displayText: customDisplayText,
  renderButton,
  onOpenChange,
  hideArrow = false
}: CustomDropdownProps<T>): JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPositioned, setMenuPositioned] = useState(false)
  const readerScopeAttributes = useReaderScopeAttributes()

  // onOpenChange 的调用方常以行内箭头函数传入，每次父级渲染都会换新引用。
  // 直接放进 effect 依赖会让菜单打开期间的任意父级更新（例如搜索框输入）
  // 重新触发 onOpenChange，关闭类回调随即清空输入。这里只跟随 isOpen 触发。
  const onOpenChangeRef = useRef(onOpenChange)
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
  }, [onOpenChange])

  useEffect(() => {
    onOpenChangeRef.current?.(isOpen)
    if (!isOpen) setMenuPositioned(false)
  }, [isOpen])

  const selectedOption = options.find(opt => opt.value === value)
  const displayText = customDisplayText || selectedOption?.label || placeholder

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent | PointerEvent): void => {
      const target = event.target as Node
      // 菜单已 Portal 到 document.body，不在 dropdownRef 子树内，必须同时纳入判定。
      if (
        dropdownRef.current && !dropdownRef.current.contains(target) &&
        !(menuRef.current && menuRef.current.contains(target))
      ) {
        setIsOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setIsOpen(false)
      }
    }

    const handleWindowBlur = (): void => {
      setIsOpen(false)
    }

    const handleResize = (): void => {
      setIsOpen(false)
    }

    if (isOpen) {
      window.addEventListener('pointerdown', handleClickOutside, true)
      window.addEventListener('mousedown', handleClickOutside, true)
      window.addEventListener('keydown', handleKeyDown)
      window.addEventListener('blur', handleWindowBlur)
      window.addEventListener('resize', handleResize)
    }

    return () => {
      window.removeEventListener('pointerdown', handleClickOutside, true)
      window.removeEventListener('mousedown', handleClickOutside, true)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('resize', handleResize)
    }
  }, [isOpen])

  const handleSelect = (optionValue: T): void => {
    onChange(optionValue)
    setIsOpen(false)
  }

  // dropdownWidth 中的水平定位类（left-0/right-0/!left-auto 等）原为 absolute 定位服务，
  // fixed + inline 坐标下会错误吸附视口边缘，必须剥离后仅用于对齐方式判断。
  const POSITION_CLASS_PATTERN = /^!?(left|right)-(0|auto)$/
  const dropdownWidthClasses = dropdownWidth
    .split(/\s+/)
    .filter((token) => token && !POSITION_CLASS_PATTERN.test(token))
    .join(' ')

  // 菜单 Portal 到 document.body 后按触发容器视口矩形换算 fixed 坐标：
  // 垂直方向与原 top-full/bottom-full + mt/mb 等价；水平默认左对齐，下拉类含 right-0 时右对齐。
  useLayoutEffect(() => {
    if (!isOpen || disabled) return
    const menu = menuRef.current
    const anchor = dropdownRef.current
    if (!menu || !anchor) return

    const updatePosition = (): void => {
      const anchorRect = anchor.getBoundingClientRect()
      // w-full 在 fixed 下会失效成视口宽，换算为触发容器像素宽
      if (dropdownWidth.split(/\s+/).includes('w-full')) {
        menu.style.width = `${Math.round(anchorRect.width)}px`
      } else {
        menu.style.width = ''
      }
      const menuRect = menu.getBoundingClientRect()
      const margin = direction === 'up' ? 8 : 4
      // 垂直方向视口钳制：up 锚点贴屏幕顶部（dock 底部 + 等触发器）会把菜单顶出
      // 视口上缘（实证 top=-73px），down 锚点贴底则溢出下缘——首选方向溢出时
      // 翻转到另一侧，仍装不下才硬钳进视口（菜单自身 max-h 滚动兜底）
      const vGutter = 8
      let top = direction === 'up'
        ? anchorRect.top - margin - menuRect.height
        : anchorRect.bottom + margin
      if (direction === 'up' && top < vGutter) {
        const flippedDown = anchorRect.bottom + margin
        top = flippedDown + menuRect.height <= window.innerHeight - vGutter
          ? flippedDown
          : vGutter
      } else if (direction === 'down' && top + menuRect.height > window.innerHeight - vGutter) {
        const flippedUp = anchorRect.top - margin - menuRect.height
        top = flippedUp >= vGutter
          ? flippedUp
          : Math.max(vGutter, window.innerHeight - menuRect.height - vGutter)
      }
      const rawLeft = dropdownWidth.includes('right-0')
        ? anchorRect.right - menuRect.width
        : anchorRect.left
      // 视口钳制：锚点贴右缘的触发器（侧边栏槽位 chrome 等）默认左对齐会把
      // 菜单右半推出视口、右列按钮不可点（真机验收 D2 实证溢出 176px）；
      // 溢出时优先翻转右对齐锚点右缘（菜单保持贴锚），仍溢出才硬钳进视口，
      // 8px 出血边距与 KbBrowserSlotContent 缩放弹层一致。
      const gutter = 8
      const maxLeft = Math.max(gutter, window.innerWidth - menuRect.width - gutter)
      const overflowRight = rawLeft + menuRect.width > window.innerWidth - gutter
      const flippedLeft = anchorRect.right - menuRect.width
      const preferred =
        overflowRight && !dropdownWidth.includes('right-0') && flippedLeft >= gutter
          ? flippedLeft
          : rawLeft
      const left = Math.min(Math.max(gutter, preferred), maxLeft)
      menu.style.top = `${Math.round(top)}px`
      menu.style.left = `${Math.round(left)}px`
      setMenuPositioned(true)
    }

    updatePosition()
    const ro = new ResizeObserver(updatePosition)
    ro.observe(anchor)
    ro.observe(menu)
    window.addEventListener('resize', updatePosition)
    // 祖先容器滚动时 fixed 菜单须跟随锚点重算（capture 才能捕获容器滚动）
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [isOpen, disabled, direction, dropdownWidth])

  const defaultButtonClass = `w-full px-3 py-2 bg-sidebar border border-black/10 dark:border-white/10 reader-dark:border-white/10 rounded-md text-text-secondary text-sm focus:outline-none flex items-center justify-between hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors ${disabled ? 'opacity-50 cursor-not-allowed' : ''
    }`

  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      {label && (
        <label className="block text-xs text-text-secondary mb-1">{label}</label>
      )}

      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={buttonClassName || defaultButtonClass}
      >
        {renderButton ? (
          <>
            {renderButton()}
            {!hideArrow && (
              <AppIcon name={isOpen ? (direction === 'up' ? 'expand_more' : 'expand_less') : (direction === 'up' ? 'expand_less' : 'expand_more')} size={16} className="text-text-secondary" />
            )}
          </>
        ) : (
          <>
            <span>{displayText}</span>
            {!hideArrow && (
              <AppIcon name={isOpen ? (direction === 'up' ? 'expand_more' : 'expand_less') : (direction === 'up' ? 'expand_less' : 'expand_more')} size={16} className="text-text-secondary" />
            )}
          </>
        )}
      </button>

      {isOpen && !disabled && (
        createPortal(
          <>
          <div
          className="fixed inset-0 z-20 no-drag"
            onPointerDown={() => setIsOpen(false)}
            onClick={() => setIsOpen(false)}
          />
          <div
            ref={menuRef}
            {...readerScopeAttributes}
            className={`fixed ${dropdownWidthClasses} liquid-glass-menu rounded-xl z-30 py-1 max-h-64 overflow-y-auto ${
              menuPositioned
                ? `context-menu-animate ${
                    direction === 'up'
                      ? dropdownWidth.includes('right-0')
                        ? 'context-menu-animate-up context-menu-origin-bottom-right'
                        : 'context-menu-animate-up'
                      : dropdownWidth.includes('right-0')
                        ? 'context-menu-origin-top-right'
                        : ''
                  }`
                : 'invisible'
            }`}
          >
            {renderContent ? (
              renderContent(() => setIsOpen(false))
            ) : options.length > 0 ? (
              options.map((option) => {
                const isSelected = option.value === value
                if (renderOption) {
                  return (
                    <Fragment key={String(option.value)}>
                      {renderOption(option, isSelected, () => handleSelect(option.value))}
                    </Fragment>
                  )
                } else {
                  return (
                    <button
                      key={String(option.value)}
                      type="button"
                      onClick={() => handleSelect(option.value)}
                      className="w-full flex items-center gap-3 px-3 py-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] transition-colors text-left"
                    >
                      <span className={`text-sm ${isSelected ? 'text-primary' : 'text-text-secondary'}`}>
                        {option.label}
                      </span>
                      {isSelected && (
                        <AppIcon name="check" size={14} className="text-primary ml-auto" />
                      )}
                    </button>
                  )
                }
              })
            ) : null}
          </div>
          </>,
          document.body
        )
      )}
    </div>
  )
}

export default CustomDropdown

