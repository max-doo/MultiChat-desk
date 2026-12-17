/**
 * htmlTable 自定义块 —— 契约表：content 'none' + props.html（verbatim）。
 *
 * 渲染语义：按安全白名单解析为表格模型逐单元格渲染，单元格可编辑
 * （移植自迁移前 Lexical 内核 WorkbenchHtmlTableNode 的实现）：
 * - 编辑产物经白名单清洗后写回 props.html 原文（保留 rowspan/colspan/align 等结构属性），
 *   verbatim 序列化链路与 diff/undo 保真引擎不受影响；
 * - 白名单逐元素重建天然剔除 script/iframe 等可执行内容与 on* 事件属性（本地信任域，
 *   目标是防注入事故而非抵御攻击）；
 * - 解析失败的场景回退原文 <pre> 展示（只读）。
 *
 * 与 ProseMirror 的隔离：该块 content 为 'none'，渲染区整体位于 nodeview slot 之外——
 * 内核 stopEvent 已挡住按键/输入法/选区读取（块级选中与 Backspace 删块语义不变），
 * domObserver 忽略内部 DOM 变更。剪贴板事件（copy/cut/paste/drop）不在内核隔离集内，
 * 由表格容器的捕获监听器拦下，交给浏览器对嵌套 contentEditable 的原生处理，
 * 避免 PM 把单元格粘贴落到 NodeSelection 上替换整块。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'

export const htmlTableConfig = {
  type: 'htmlTable' as const,
  propSchema: {
    html: { default: '' }
  },
  content: 'none' as const
}

interface TableCellModel {
  index: number
  tag: 'th' | 'td'
  rowSpan?: number
  colSpan?: number
  align?: 'left' | 'center' | 'right'
  content: ReactNode
}

interface TableRowModel {
  cells: TableCellModel[]
}

interface TableSectionModel {
  tag: 'thead' | 'tbody' | 'tfoot'
  rows: TableRowModel[]
}

interface TableModel {
  caption: ReactNode
  sections: TableSectionModel[]
}

const SAFE_INLINE_TAGS = new Set([
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'strike',
  'code',
  'mark',
  'small',
  'sub',
  'sup',
  'span'
])

const SAFE_BLOCK_TAGS = new Set(['p', 'div'])
const SAFE_FRAGMENT_TAGS = new Set([...SAFE_INLINE_TAGS, ...SAFE_BLOCK_TAGS])

function parseSpan(value: string | null): number | undefined {
  if (!value) return undefined
  const span = Number.parseInt(value, 10)
  return Number.isFinite(span) && span > 0 ? Math.min(span, 1000) : undefined
}

function parseAlign(cell: HTMLTableCellElement): 'left' | 'center' | 'right' | undefined {
  const attr = (cell.getAttribute('align') || '').toLowerCase()
  if (attr === 'left' || attr === 'center' || attr === 'right') return attr

  const styleAlign = cell.style.textAlign.toLowerCase()
  if (styleAlign === 'left' || styleAlign === 'center' || styleAlign === 'right') {
    return styleAlign
  }
  return undefined
}

function isSafeLink(href: string | null): href is string {
  if (!href) return false
  try {
    const url = new URL(href, window.location.href)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:'
  } catch {
    return false
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}function sanitizeHtmlNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtml(node.nodeValue || '')
  }
  if (!(node instanceof HTMLElement)) return ''

  const tag = node.tagName.toLowerCase()
  const children = Array.from(node.childNodes).map(sanitizeHtmlNode).join('')
  if (tag === 'br') return '<br>'
  if (tag === 'a') {
    const href = node.getAttribute('href')
    return isSafeLink(href) ? `<a href="${escapeHtml(href)}">${children}</a>` : children
  }
  if (SAFE_FRAGMENT_TAGS.has(tag)) {
    return `<${tag}>${children}</${tag}>`
  }
  return children
}

function sanitizeCellInnerHtml(html: string): string {
  const documentNode = new DOMParser().parseFromString(html, 'text/html')
  return Array.from(documentNode.body.childNodes).map(sanitizeHtmlNode).join('')
}

/**
 * 把单个单元格的编辑产物写回 HTML 原文：
 * DOM 定位 cellIndex 对应的单元格替换 innerHTML，随后用 table.outerHTML 回填原文中
 * <table>…</table> 区段，区段之外的字符（表格外的换行等）原样保留。
 * 结构与迁移前 Lexical 实现一致：编辑会顺带归一化表格区段的序列化形态，
 * 归一化差异随单元格修改一并写入文档（块保真语义按文档内容判定，符合预期）。
 */
function updateTableCellHtml(sourceHtml: string, cellIndex: number, cellHtml: string): string {
  const documentNode = new DOMParser().parseFromString(sourceHtml, 'text/html')
  const table = documentNode.body.querySelector('table')
  if (!table) return sourceHtml

  const cell = Array.from(table.rows)
    .flatMap((row) => Array.from(row.cells))
    .find((_cell, index) => index === cellIndex)
  if (!cell || cell.innerHTML === cellHtml) return sourceHtml

  cell.innerHTML = cellHtml
  const tableStart = sourceHtml.toLowerCase().indexOf('<table')
  const tableEndTag = '</table>'
  const tableEnd = sourceHtml.toLowerCase().lastIndexOf(tableEndTag)
  if (tableStart < 0 || tableEnd < tableStart) return table.outerHTML
  return sourceHtml.slice(0, tableStart) + table.outerHTML + sourceHtml.slice(tableEnd + tableEndTag.length)
}

function renderHtmlNode(node: ChildNode, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue
  }
  if (!(node instanceof HTMLElement)) return null

  const tag = node.tagName.toLowerCase()
  const children = Array.from(node.childNodes).map((child, index) =>
    renderHtmlNode(child, `${key}-${index}`)
  )
  if (tag === 'br') return <br key={key} />
  if (tag === 'strong' || tag === 'b') return <strong key={key}>{children}</strong>
  if (tag === 'em' || tag === 'i') return <em key={key}>{children}</em>
  if (tag === 'u') return <u key={key}>{children}</u>
  if (tag === 's' || tag === 'del' || tag === 'strike') return <s key={key}>{children}</s>
  if (tag === 'code') {
    return (
      <code key={key} className="rounded bg-black/5 px-1 py-0.5 font-mono text-[0.9em] reader-dark:bg-white/10">
        {children}
      </code>
    )
  }
  if (tag === 'mark') {
    return (
      <mark key={key} className="rounded bg-amber-200/70 px-0.5 text-inherit reader-dark:bg-amber-400/30">
        {children}
      </mark>
    )
  }
  if (tag === 'small') return <small key={key}>{children}</small>
  if (tag === 'sub') return <sub key={key}>{children}</sub>
  if (tag === 'sup') return <sup key={key}>{children}</sup>
  if (tag === 'a') {
    const href = node.getAttribute('href')
    if (!isSafeLink(href)) return <span key={key}>{children}</span>
    return (
      <a
        key={key}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-primary underline underline-offset-2"
      >
        {children}
      </a>
    )
  }
  if (SAFE_BLOCK_TAGS.has(tag)) {
    return (
      <span key={key} className="block">
        {children}
      </span>
    )
  }
  if (SAFE_INLINE_TAGS.has(tag)) {
    return <span key={key}>{children}</span>
  }

  return <span key={key}>{children}</span>
}

function parseHtmlTable(html: string): TableModel | null {
  const documentNode = new DOMParser().parseFromString(html, 'text/html')
  const table = documentNode.body.querySelector('table')
  if (!table) return null
  const cellIndexByElement = new Map<Element, number>()
  let nextCellIndex = 0
  for (const row of Array.from(table.rows)) {
    for (const cell of Array.from(row.cells)) {
      cellIndexByElement.set(cell, nextCellIndex++)
    }
  }

  const caption = Array.from(table.children).find(
    (child) => child.tagName.toLowerCase() === 'caption'
  )
  const sections: TableSectionModel[] = []
  let implicitBody: TableSectionModel | null = null

  for (const child of Array.from(table.children)) {
    const tag = child.tagName.toLowerCase()
    if (tag === 'caption') continue

    let sectionTag: TableSectionModel['tag']
    let rowElements: Element[]
    if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      sectionTag = tag
      rowElements = Array.from(child.children).filter(
        (row): row is Element => row.tagName.toLowerCase() === 'tr'
      )
    } else if (tag === 'tr') {
      sectionTag = 'tbody'
      rowElements = [child]
    } else {
      continue
    }
    const rows = rowElements.map((rowElement, rowIndex) => {
      const cells = Array.from(rowElement.children)
        .filter((cell) => {
          const cellTag = cell.tagName.toLowerCase()
          return cellTag === 'td' || cellTag === 'th'
        })
        .map((cellElement, cellIndex): TableCellModel | null => {
          if (!(cellElement instanceof HTMLTableCellElement)) return null
          const tagName = cellElement.tagName.toLowerCase()
          const flatCellIndex = cellIndexByElement.get(cellElement)
          if (flatCellIndex === undefined) return null
          return {
            index: flatCellIndex,
            tag: tagName === 'th' ? 'th' : 'td',
            rowSpan: parseSpan(cellElement.getAttribute('rowspan')),
            colSpan: parseSpan(cellElement.getAttribute('colspan')),
            align: parseAlign(cellElement),
            content: Array.from(cellElement.childNodes).map((node, nodeIndex) =>
              renderHtmlNode(node, `cell-${rowIndex}-${cellIndex}-${nodeIndex}`)
            )
          }
        })
        .filter((cell): cell is TableCellModel => cell !== null)

      return { cells }
    })

    if (!rows.some((row) => row.cells.length > 0)) continue
    if (tag === 'tr') {
      implicitBody ||= { tag: 'tbody', rows: [] }
      implicitBody.rows.push(...rows)
    } else {
      sections.push({ tag: sectionTag, rows })
    }
  }

  if (implicitBody) sections.push(implicitBody)
  if (sections.length === 0) return null

  return {
    caption: caption
      ? Array.from(caption.childNodes).map((node, index) =>
          renderHtmlNode(node, `caption-${index}`)
        )
      : null,
    sections
  }
}

/**
 * 剪贴板与拖放事件隔离：内核 stopEvent 排除集（copy/cut/paste/drop 等）会冒泡进 PM，
 * 而此刻 PM 选区是落在外层块上的 NodeSelection——不拦截的话，向单元格粘贴会替换整块表格。
 * 捕获阶段（先于 view.dom 上的 PM 监听器）stopPropagation，把事件留给浏览器对
 * 嵌套 contentEditable 的原生处理。
 */
function useClipboardIsolation(ref: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const stop = (event: Event): void => {
      event.stopPropagation()
    }
    for (const type of ['copy', 'cut', 'paste', 'drop']) {
      element.addEventListener(type, stop, true)
    }
    return () => {
      for (const type of ['copy', 'cut', 'paste', 'drop']) {
        element.removeEventListener(type, stop, true)
      }
    }
  }, [ref])
}
export function HtmlTableRender(props: ReactCustomBlockRenderProps<typeof htmlTableConfig>): JSX.Element {
  const { block, editor } = props
  const html = block.props.html
  const editable = editor.isEditable
  const [table, setTable] = useState<TableModel | null>(() => parseHtmlTable(html))
  const lastCommittedHtmlRef = useRef<string | null>(null)
  const focusedCellRef = useRef<{ index: number; html: string } | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  useClipboardIsolation(containerRef)

  useEffect(() => {
    if (html === lastCommittedHtmlRef.current) return
    setTable(parseHtmlTable(html))
  }, [html])

  const commitCell = useCallback(
    (cellIndex: number, cellElement: HTMLTableCellElement, baselineHtml: string): void => {
      if (!editor.isEditable) return
      const currentHtml = cellElement.innerHTML
      if (currentHtml === baselineHtml) return

      const nextHtml = updateTableCellHtml(
        html,
        cellIndex,
        sanitizeCellInnerHtml(currentHtml)
      )
      if (nextHtml === html) return

      lastCommittedHtmlRef.current = nextHtml
      editor.updateBlock(block, { props: { html: nextHtml } })
    },
    [editor, html, block]
  )

  return (
    <div ref={containerRef} className="my-4 max-w-full overflow-x-auto">
      {table ? (
        <table className="mc-html-table w-full border-collapse text-sm leading-relaxed">
          {table.caption && (
            <caption className="mb-2 text-left text-xs text-text-secondary">
              {table.caption}
            </caption>
          )}
          {table.sections.map((section, sectionIndex) => {
            const SectionTag = section.tag
            return (
              <SectionTag key={sectionIndex}>
                {section.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.cells.map((cell, cellIndex) => {
                      const CellTag = cell.tag
                      const header =
                        cell.tag === 'th' || (sectionIndex === 0 && rowIndex === 0)
                      return (
                        <CellTag
                          key={cellIndex}
                          rowSpan={cell.rowSpan}
                          colSpan={cell.colSpan}
                          style={cell.align ? { textAlign: cell.align } : undefined}
                          contentEditable={editable || undefined}
                          suppressContentEditableWarning
                          spellCheck={false}
                          data-workbench-html-table-cell={cell.index}
                          onFocus={(event) => {
                            focusedCellRef.current = {
                              index: cell.index,
                              html: event.currentTarget.innerHTML
                            }
                          }}
                          onBlur={(event) => {
                            const focused = focusedCellRef.current
                            focusedCellRef.current = null
                            if (!focused || focused.index !== cell.index) return
                            commitCell(cell.index, event.currentTarget, focused.html)
                          }}
                          onKeyDown={(event) => {
                            if (!(event.ctrlKey || event.metaKey)) return
                            if (event.key.toLowerCase() !== 's') return
                            const focused = focusedCellRef.current
                            if (!focused || focused.index !== cell.index) return
                            commitCell(cell.index, event.currentTarget, focused.html)
                          }}
                          className={
                            'border border-black/15 px-3 py-2 align-top reader-dark:border-white/15' +
                            (editable
                              ? ' cursor-text select-text outline-none transition-colors hover:bg-black/[0.02] focus:bg-primary-fill/[0.04] focus:ring-1 focus:ring-inset focus:ring-primary/30 reader-dark:hover:bg-white/[0.03]'
                              : '') +
                            (header ? ' font-medium text-text-primary' : ' text-text-primary') +
                            (section.tag === 'thead' || (sectionIndex === 0 && rowIndex === 0)
                              ? ' bg-black/[0.04] reader-dark:bg-white/[0.06]'
                              : '')
                          }
                        >
                          {cell.content}
                        </CellTag>
                      )
                    })}
                  </tr>
                ))}
              </SectionTag>
            )
          })}
        </table>
      ) : (
        <pre className="overflow-x-auto rounded-lg bg-black/5 p-3 text-xs text-text-secondary reader-dark:bg-white/5">
          {html}
        </pre>
      )}
    </div>
  )
}

export const htmlTableBlockSpec = createReactBlockSpec(htmlTableConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {},
  render: HtmlTableRender
})