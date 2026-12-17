/**
 * .xlsx 名称框 + 编辑栏（对齐 Excel 红框区域的形态与语义）：
 * - 名称框：活动单元格引用（A1 形态）；合并覆盖格重定向到合并锚点；
 * - 编辑栏：公式格显示 "=公式原文"，普通格显示类型化原始值（与网格编辑初始值同一推导）；
 * - 编辑模式下非锁定格可在栏内直接编辑：Enter/失焦提交、Esc 还原，✓/✗ 按钮随编辑态出现；
 * - 公式/错误/保护锁定格与预览模式只读展示（与网格编辑准入同一套锁定语义）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '../icons/AppIcon'
import { columnLetter } from './WorkbenchDataTable'
import type { XlsxMergeRange, XlsxTypedCellMeta } from '../../workers/officeXlsx.worker'

interface WorkbenchXlsxFormulaBarProps {
  /** 活动单元格（0 基）；null = 当前没有选区 */
  anchor: { r: number; c: number } | null
  merges: XlsxMergeRange[]
  rows: string[][]
  cellMeta: Record<string, XlsxTypedCellMeta>
  /** 编辑模式（viewMode=edit 且文件可编辑） */
  editingEnabled: boolean
  /** 与网格编辑同一提交通道；null 返回表示被拒绝（锁定） */
  onCommit: (r: number, c: number, text: string) => Promise<{ display: string } | null>
}

export default function WorkbenchXlsxFormulaBar(props: WorkbenchXlsxFormulaBarProps): JSX.Element {
  const { anchor, merges, rows, cellMeta, editingEnabled, onCommit } = props
  const inputRef = useRef<HTMLInputElement | null>(null)
  // 栏内编辑草稿：只在用户真正键入后建立（随选区/外部刷新同步的 baseText 不产生脏回声）
  const [draft, setDraft] = useState<{ r: number; c: number; text: string } | null>(null)

  // 合并覆盖格重定向：显示与编辑目标都是合并锚点（Excel 语义）
  const target = useMemo(() => {
    if (!anchor) return null
    const hit = merges.find((m) => anchor.r >= m.s.r && anchor.r <= m.e.r && anchor.c >= m.s.c && anchor.c <= m.e.c)
    return hit ? { r: hit.s.r, c: hit.s.c } : anchor
  }, [anchor, merges])

  const meta = target ? cellMeta[`${target.r}:${target.c}`] : undefined

  // 基准文本推导与网格编辑初始值同源：类型化原始值优先，无条目回退显示串；
  // 公式格锁定只读，例外前置 "=公式原文"。
  const baseText = useMemo(() => {
    if (!target) return ''
    if (meta?.fx !== undefined) return `=${meta.fx}`
    if (meta?.v !== undefined) return String(meta.v)
    return rows[target.r]?.[target.c] ?? ''
  }, [target, meta, rows])

  const locked = meta?.f === true || meta?.err === true || meta?.locked === true
  const editable = editingEnabled && target !== null && !locked

  // 选区切换/退出编辑模式后草稿坐标已失效，直接丢弃（失焦提交先于此发生，正常路径无感）
  useEffect(() => {
    setDraft(null)
  }, [target?.r, target?.c, editingEnabled])

  const commitDraft = useCallback(() => {
    if (!draft) return
    setDraft(null)
    void onCommit(draft.r, draft.c, draft.text)
  }, [draft, onCommit])

  const inputValue = draft?.text ?? baseText

  return (
    <div className="h-8 px-3 flex items-center gap-2 shrink-0 backdrop-blur-md border-b bg-white/70 dark:bg-gray-800/70 reader-dark:bg-zinc-900/70 border-black/5 dark:border-white/5 reader-dark:border-white/5 select-none">
      <span
        className="w-16 shrink-0 text-center text-label text-text-secondary tabular-nums truncate"
        title={target ? '活动单元格' : undefined}
      >
        {target ? `${columnLetter(target.c)}${target.r + 1}` : ''}
      </span>
      <div className="w-[1px] h-4 bg-black/10 dark:bg-white/10 reader-dark:bg-white/10 shrink-0" />
      <button
        type="button"
        onClick={() => inputRef.current?.focus()}
        className="shrink-0 italic font-medium text-text-secondary hover:text-text-primary transition-colors text-label px-0.5"
        title="编辑栏"
        aria-label="聚焦编辑栏"
      >
        fx
      </button>
      {draft && (
        <span className="flex items-center shrink-0">
          <button
            type="button"
            // mousedown 抢先于 input blur：先取消草稿，blur 提交通道因此空转
            onMouseDown={(event) => {
              event.preventDefault()
              setDraft(null)
            }}
            className="w-6 h-6 flex items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 hover:text-text-primary"
            title="取消"
            aria-label="取消编辑"
          >
            <AppIcon name="close" size={15} />
          </button>
          <button
            type="button"
            onMouseDown={(event) => {
              event.preventDefault()
              commitDraft()
            }}
            className="w-6 h-6 flex items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 hover:text-text-primary"
            title="确认"
            aria-label="确认编辑"
          >
            <AppIcon name="check" size={15} />
          </button>
        </span>
      )}
      <input
        ref={inputRef}
        value={inputValue}
        readOnly={!editable}
        onChange={(event) => {
          if (!editable || !target) return
          setDraft({ r: target.r, c: target.c, text: event.target.value })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitDraft()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            setDraft(null)
          }
        }}
        onBlur={commitDraft}
        spellCheck={false}
        className="flex-1 min-w-0 h-6 px-1 rounded bg-transparent text-body text-text-primary outline-none focus:bg-black/[0.03] dark:focus:bg-white/[0.04] reader-dark:focus:bg-white/[0.04] read-only:cursor-default"
      />
      {meta?.f === true && (
        <span className="shrink-0 text-label text-text-secondary whitespace-nowrap select-none">
          公式格只读，可在 Excel/WPS 中编辑
        </span>
      )}
    </div>
  )
}
