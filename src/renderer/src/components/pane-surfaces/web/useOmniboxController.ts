// 地址栏联想（Omnibox）交互控制器 hook（P0-2）
//
// 封装输入框与联想下拉的全部交互状态机，供地址栏与起始页搜索框复用：
// - 输入/联想数据（useOmnibox）+ 内联补全的应用时机；
// - ↑/↓ 预览、Enter/Alt+Enter 打开、Shift+Delete 删历史、两段式 Esc；
// - IME 组合输入期间不触发打开与补全。
//
// 状态机要点：
// - typedTextRef 持有用户输入原文；↑/↓ 预览把输入框内容换成候选网址但不动原文；
// - 内联补全只在「逐字输入」后应用一次：退格删除补全后压一次再补，
//   粘贴/IME/程序赋值（预览）永不触发；
// - Esc 第一次恢复原文并收起列表，第二次恢复宿主提供的基准文本并失焦。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WebTabStoreBinding } from './webTabStoreContext'
import { useOmnibox, type UseOmniboxResult } from './useOmnibox'
import type { RankedOmniboxCandidate } from './omniboxRanking'

export interface OmniboxControllerOptions {
  binding: WebTabStoreBinding
  /** 在当前标签打开输入/网址（宿主负责 normalize 与休眠语义） */
  navigateCurrent: (raw: string) => void
  /** 新开标签打开网址；background 决定是否激活 */
  openNewTab: (url: string, background: boolean) => void
  /** 失焦与第二段 Esc 的基准文本（地址栏=当前页展示地址；起始页=''） */
  baselineText: () => string
  /** 失焦时是否把输入框复位到基准文本；起始页设为 false，保留草稿与切换引擎前的输入 */
  resetOnBlur?: boolean
}

export interface OmniboxDropdownState {
  rows: RankedOmniboxCandidate[]
  /** 首行默认动作的展示输入（用户原文，非预览态） */
  defaultText: string
  defaultIsUrl: boolean
  selectedIndex: number
  onHighlight: (index: number) => void
  onPick: (index: number, disposition: 'current' | 'foreground-tab' | 'background-tab') => void
  onRemoveHistory: (row: RankedOmniboxCandidate) => void
}

export interface OmniboxController {
  inputRef: React.RefObject<HTMLInputElement>
  inputProps: {
    value: string
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => void
    onBlur: () => void
    onCompositionStart: () => void
    onCompositionEnd: () => void
  }
  /** 下拉打开时非空；宽度/定位由调用方按输入容器测量 */
  dropdown: OmniboxDropdownState | null
  omnibox: UseOmniboxResult
  focusAndSelect: () => void
  /** 未聚焦时把输入框同步到基准文本（宿主在切换标签/导航落定后调用） */
  syncBaseline: () => void
}

/** 输入形态判定：像网址（直达）还是搜索词——与 normalizeWebInput 同一判定，供首行图标区分 */
function looksLikeUrlInput(raw: string): boolean {
  const input = raw.trim()
  if (!input) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return true
  return (
    !/\s/.test(input) &&
    (/^[^\s]+\.[^\s]{2,}$/.test(input) ||
      /^localhost(:\d+)?(\/.*)?$/i.test(input) ||
      /^[^\s]+:\d+(\/.*)?$/.test(input))
  )
}

export function useOmniboxController(options: OmniboxControllerOptions): OmniboxController {
  const { binding, navigateCurrent, openNewTab, baselineText, resetOnBlur = true } = options

  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  const [open, setOpen] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const focusedRef = useRef(false)
  const composingRef = useRef(false)
  /** 用户输入原文（预览/补全改写输入框时不更新） */
  const typedTextRef = useRef('')
  /** 最近一次输入事件的 inputType：仅 insertText 触发内联补全 */
  const lastInputTypeRef = useRef('')
  /** 程序赋值后待落的选区：随 value 提交在同一 commit 的 layout 阶段生效 */
  const pendingSelectionRef = useRef<[number, number] | null>(null)
  /** Esc 段数：open 时第一次 Esc 还原文本，关闭态再按失焦 */
  const baselineRef = useRef(baselineText)
  baselineRef.current = baselineText
  const navigateRef = useRef(navigateCurrent)
  navigateRef.current = navigateCurrent
  const openNewTabRef = useRef(openNewTab)
  openNewTabRef.current = openNewTab

  // 只有用户输入会话期间才把文本送入联想；预览文本本身也参与联想（Chrome 语义：
  // 预览态的候选列表保持冻结更稳定——这里采用简化：预览时暂停重排，见 rows 依赖）
  const omnibox = useOmnibox(binding, open ? typedTextRef.current : '')
  const rows = omnibox.rows

  // 候选集变化时选中序号收口：默认回到首行
  useEffect(() => {
    setSelectedIndex(0)
  }, [rows])

  const applyProgrammaticValue = useCallback((next: string, selectRange?: [number, number]): void => {
    // React 受控输入的程序赋值不会触发 onChange——typedTextRef 只被真实用户输入更新，
    // 预览/还原改写天然不污染原文，无需额外标记。
    const input = inputRef.current
    if (selectRange && input && input.value === next) {
      // 值与 DOM 一致时 React 不会重渲染，layout effect 也不会跑，直接落选区
      pendingSelectionRef.current = null
      input.setSelectionRange(selectRange[0], selectRange[1])
      return
    }
    pendingSelectionRef.current = selectRange ?? null
    setValue(next)
  }, [])

  // 选区必须等 React 把 value 写进 DOM 之后再落：requestAnimationFrame 与 React 调度
  // 谁先执行不确定，抢跑时 setSelectionRange 作用在旧值上会被夹到末尾，补全选中态丢失。
  useLayoutEffect(() => {
    const range = pendingSelectionRef.current
    if (!range) return
    pendingSelectionRef.current = null
    inputRef.current?.setSelectionRange(range[0], range[1])
  }, [value])

  // ── 内联补全应用：rows 重算后检查是否满足补全条件 ──
  // 只在逐字输入（insertText）后应用；退格/粘贴/IME 的 inputType 天然被守卫排除，
  // 补全被删除后不会复活（inputType 停留 deleteContentBackward），与 Chrome 语义一致。
  useEffect(() => {
    if (!open || !focusedRef.current) return
    if (lastInputTypeRef.current !== 'insertText') return
    const completion = omnibox.inlineCompletion
    if (!completion) return
    const typed = typedTextRef.current
    if (!typed) return
    // 只在光标停在末尾时补全：中途插字或补全已选中时不再改写（避免异步候选回包
    // 二次应用补全、把已选中的后缀续写进原文）
    const input = inputRef.current
    if (!input || input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length) {
      return
    }
    // 用户文本保持原样小写不强制：补全部分取自候选域名真实字符
    applyProgrammaticValue(typed + completion, [typed.length, typed.length + completion.length])
    lastInputTypeRef.current = ''
  }, [omnibox.inlineCompletion, open, applyProgrammaticValue])

  const closeDropdown = useCallback((): void => {
    setOpen(false)
    setSelectedIndex(0)
    omnibox.reset()
  }, [])

  const pickRow = useCallback(
    (index: number, disposition: 'current' | 'foreground-tab' | 'background-tab'): void => {
      const input = inputRef.current
      const finish = (): void => {
        closeDropdown()
        input?.blur()
      }
      if (index <= 0) {
        // 首行默认动作：按输入框当前显示内容直达/搜索——内联补全处于选中态时
        // value 含补全后缀（如 git→github.com），Enter 直达补全域名（验收项）；
        // 普通输入态 value 与原文一致，退化为搜索词照常走 normalize。
        const raw = value || typedTextRef.current
        if (!raw.trim()) return
        finish()
        if (disposition === 'current') {
          navigateRef.current(raw)
        } else {
          // 新开标签场景需要 normalize 后的目标——输入原文交给调用方同一入口处理
          openNewTabRef.current(raw, disposition === 'background-tab')
        }
        return
      }
      const row = rows[index - 1]
      if (!row) return
      finish()
      // 已打开标签候选：默认动作是切换过去而非重开；Alt/中键仍按网址新开（Chrome 语义）
      if (row.kind === 'open-tab' && row.tabId && disposition === 'current') {
        binding.actions.webActivateTab(row.tabId)
        return
      }
      if (disposition === 'current') {
        navigateRef.current(row.url)
      } else {
        openNewTabRef.current(row.url, disposition === 'background-tab')
      }
    },
    [rows, value, binding, closeDropdown]
  )

  const previewRow = useCallback(
    (index: number): void => {
      if (index <= 0) {
        applyProgrammaticValue(typedTextRef.current)
        return
      }
      const row = rows[index - 1]
      if (!row) return
      applyProgrammaticValue(row.url)
    },
    [rows, applyProgrammaticValue]
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const nativeEvent = e.nativeEvent as InputEvent
      const inputType = nativeEvent.inputType ?? ''
      lastInputTypeRef.current = inputType
      const next = e.target.value
      // 用户真实输入独占光标：丢弃可能尚未提交的补全选区
      pendingSelectionRef.current = null
      typedTextRef.current = next
      setValue(next)
      if (!open && next.trim()) setOpen(true)
      if (!next.trim()) closeDropdown()
    },
    [open, closeDropdown, omnibox.inlineCompletion]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      const composing = composingRef.current || e.nativeEvent.isComposing
      if (e.key === 'ArrowDown' && open) {
        e.preventDefault()
        const total = rows.length + 1
        const next = (selectedIndex + 1) % total
        setSelectedIndex(next)
        previewRow(next)
        return
      }
      if (e.key === 'ArrowUp' && open) {
        e.preventDefault()
        const total = rows.length + 1
        const next = (selectedIndex - 1 + total) % total
        setSelectedIndex(next)
        previewRow(next)
        return
      }
      if (e.key === 'Enter') {
        // IME 组合中的 Enter 是确认候选词，不触发打开（方案验收项）
        if (composing) return
        e.preventDefault()
        pickRow(selectedIndex, e.altKey ? 'foreground-tab' : 'current')
        return
      }
      if (e.key === 'Delete' && e.shiftKey && open && selectedIndex > 0) {
        const row = rows[selectedIndex - 1]
        if (row?.kind === 'history') {
          e.preventDefault()
          omnibox.removeHistoryRow(row)
        }
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (open) {
          // 第一段：恢复用户输入原文并收起列表
          applyProgrammaticValue(typedTextRef.current)
          closeDropdown()
        } else {
          // 第二段：恢复基准文本并失焦
          applyProgrammaticValue(baselineRef.current())
          typedTextRef.current = baselineRef.current()
          e.currentTarget.blur()
        }
        return
      }
    },
    [open, rows, selectedIndex, previewRow, pickRow, omnibox, applyProgrammaticValue, closeDropdown]
  )

  const handleFocus = useCallback(
    (e: React.FocusEvent<HTMLInputElement>): void => {
      focusedRef.current = true
      typedTextRef.current = e.target.value
      e.target.select()
      // 焦点进入时有文本即展开联想（Chrome 语义：聚焦已填充地址栏不弹——
      // 这里遵循方案「输入框为空时不弹出」，反向即有内容可弹；实际体验与 Chrome 一致）
      if (e.target.value.trim()) setOpen(true)
    },
    []
  )

  const handleBlur = useCallback((): void => {
    focusedRef.current = false
    closeDropdown()
    if (!resetOnBlur) return
    // 失焦复位到基准文本（地址栏场景：放弃未提交的输入回到当前页地址）
    setValue(baselineRef.current())
    typedTextRef.current = baselineRef.current()
  }, [closeDropdown, resetOnBlur])

  const dropdown = useMemo<OmniboxDropdownState | null>(() => {
    if (!open || !typedTextRef.current.trim()) return null
    return {
      rows,
      defaultText: typedTextRef.current,
      defaultIsUrl: looksLikeUrlInput(typedTextRef.current),
      selectedIndex,
      onHighlight: (index) => {
        setSelectedIndex(index)
        previewRow(index)
      },
      onPick: pickRow,
      onRemoveHistory: (row) => omnibox.removeHistoryRow(row)
    }
  }, [open, rows, selectedIndex, pickRow, previewRow])

  const focusAndSelect = useCallback((): void => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [])

  const syncBaseline = useCallback((): void => {
    if (focusedRef.current) return
    const baseline = baselineRef.current()
    setValue((prev) => (prev === baseline ? prev : baseline))
    typedTextRef.current = baseline
  }, [])

  return {
    inputRef,
    inputProps: {
      value,
      onChange: handleChange,
      onKeyDown: handleKeyDown,
      onFocus: handleFocus,
      onBlur: handleBlur,
      onCompositionStart: () => {
        composingRef.current = true
      },
      onCompositionEnd: () => {
        composingRef.current = false
      }
    },
    dropdown,
    omnibox,
    focusAndSelect,
    syncBaseline
  }
}
