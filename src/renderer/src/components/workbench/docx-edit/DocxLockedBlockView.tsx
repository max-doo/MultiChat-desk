/**
 * 锁定块的只读静态渲染（impl-plan 4.2：块在文档流中占位可见、不可分割、不可编辑）。
 *
 * - table：按 TableModel 简化渲染只读表格（边框/填充/对齐近似 Word 网格）；
 * - image：按 imageDataUrl 原始尺寸展示；
 * - passthrough/锁定段落/不可见标记：文本化预览或占位条；
 * - invisibleMarker：零高度不可见（保持文档位置）。
 */
import type { OfficeBlockView } from '../../../../../shared/types/officeEdit'

type R = Record<string, unknown>

interface TableCellShape {
  paras?: string[]
  colSpan?: number
  vMerge?: 'restart' | 'continue'
  fill?: string
  color?: string
  bold?: boolean
  align?: string
  gridGap?: boolean
}

function tableCells(table: unknown): TableCellShape[][] {
  const model = table as R | undefined
  const rows = model?.rows
  return Array.isArray(rows) ? (rows as TableCellShape[][]) : []
}

function LockedTableView({ table, label }: { table: unknown; label?: string }): JSX.Element {
  const rows = tableCells(table)
  if (rows.length === 0) {
    return (
      <div className="docx-locked-chip" title={label}>
        {label ?? '表格'}
      </div>
    )
  }
  return (
    <div className="docx-locked-table-wrap">
      <table className="docx-locked-table">
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => {
                if (cell.vMerge === 'continue') return null
                const text = (cell.paras ?? []).join('\n')
                return (
                  <td
                    key={cellIndex}
                    colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
                    style={{
                      backgroundColor: cell.fill ? `#${cell.fill}` : undefined,
                      color: cell.color ? `#${cell.color}` : undefined,
                      fontWeight: cell.bold ? 600 : undefined,
                      textAlign: (cell.align as 'left' | 'center' | 'right' | undefined) ?? undefined
                    }}
                  >
                    {text.split('\n').map((line, lineIndex) => (
                      <div key={lineIndex}>{line || <br />}</div>
                    ))}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function lockedParagraphText(view: OfficeBlockView): string {
  const runs = Array.isArray(view.runs) ? view.runs : []
  const text = runs.map((run) => String((run as R).text ?? '')).join('')
  return text.replace(/\n/g, ' ').replace(/\t/g, '    ')
}

export function DocxLockedBlockView({ view }: { view: OfficeBlockView }): JSX.Element | null {
  if (view.kind === 'invisibleMarker') {
    return <div className="docx-invisible-marker" aria-hidden />
  }

  if (view.kind === 'table') {
    return <LockedTableView table={view.table} label={view.label} />
  }

  if (view.kind === 'image') {
    if (view.decorative) {
      return (
        <div
          className="docx-locked-rule"
          style={{ borderTopColor: view.ruleColorHex ? `#${view.ruleColorHex}` : undefined }}
        />
      )
    }
    if (view.imageDataUrl) {
      return (
        <div
          className="docx-locked-image"
          style={{
            textAlign: view.imageAlign ?? undefined
          }}
        >
          <img
            src={view.imageDataUrl}
            alt={view.label ?? ''}
            style={{
              width: view.imageWidthPx ? `${view.imageWidthPx}px` : undefined,
              height: view.imageHeightPx ? `${view.imageHeightPx}px` : undefined,
              maxWidth: '100%'
            }}
            draggable={false}
          />
        </div>
      )
    }
    return <div className="docx-locked-chip">{view.label ?? '图片'}</div>
  }

  if (view.kind === 'lockedParagraph') {
    const text = lockedParagraphText(view)
    return (
      <div className="docx-locked-paragraph" title={undefined}>
        {view.listMarker ? <span className="docx-list-marker">{view.listMarker}</span> : null}
        {text || <br />}
      </div>
    )
  }

  // passthrough：域结果/绘图/文本框等——有预览文本展示文本，否则占位条
  const preview = view.previewText?.trim()
  if (preview) {
    return <div className="docx-locked-paragraph">{preview}</div>
  }
  return <div className="docx-locked-chip">{view.label ?? '锁定内容'}</div>
}