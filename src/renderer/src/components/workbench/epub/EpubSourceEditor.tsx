import { useEffect, useMemo, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { AppIcon } from '../../icons/AppIcon'

interface EpubSourceEditorProps {
  value: string
  onChange: (nextValue: string) => void
  onRequestSave: () => void
  isDarkTheme: boolean
}

const ENTITY_FALLBACK_RE = /&(nbsp|mdash|ndash|hellip|ldquo|rdquo|lsquo|rsquo|copy|reg|trade|bull|middot|times|divide);/g

const ENTITY_TO_NUMERIC: Record<string, string> = {
  nbsp: '&#160;',
  mdash: '&#8212;',
  ndash: '&#8211;',
  hellip: '&#8230;',
  ldquo: '&#8220;',
  rdquo: '&#8221;',
  lsquo: '&#8216;',
  rsquo: '&#8217;',
  copy: '&#169;',
  reg: '&#174;',
  trade: '&#8482;',
  bull: '&#8226;',
  middot: '&#183;',
  times: '&#215;',
  divide: '&#247;'
}

export function validateXhtmlSnippet(xhtml: string): string | null {
  try {
    const normalized = xhtml.replace(
      ENTITY_FALLBACK_RE,
      (full, name: string) => ENTITY_TO_NUMERIC[name] ?? full
    )
    const doc = new DOMParser().parseFromString(normalized, 'application/xhtml+xml')
    const errNode = doc.querySelector('parsererror')
    if (errNode) {
      return errNode.textContent?.replace(/\s+/g, ' ').trim() || 'XHTML 语法错误'
    }
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

const xmlHighlight = HighlightStyle.define([
  { tag: tags.tagName, color: 'rgb(var(--color-primary-rgb))' },
  { tag: tags.attributeName, color: 'rgb(var(--color-accent-indigo-rgb))' },
  { tag: tags.string, color: 'rgb(var(--color-success-rgb))' },
  { tag: tags.comment, color: 'rgb(var(--color-fg-subtle-rgb))', fontStyle: 'italic' },
  { tag: tags.angleBracket, color: 'rgb(var(--color-fg-muted-rgb))' }
])

const simpleXmlLanguage = StreamLanguage.define<{ inComment: boolean; inTag: boolean }>({
  startState: () => ({ inComment: false, inTag: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.match(/[\s\S]*?-->/)) {
        state.inComment = false
      } else {
        stream.skipToEnd()
      }
      return 'comment'
    }
    if (stream.match('<!--')) {
      state.inComment = true
      return 'comment'
    }
    if (!state.inTag && stream.match('<')) {
      state.inTag = true
      return 'angleBracket'
    }
    if (state.inTag) {
      if (stream.match(/\/?>/)) {
        state.inTag = false
        return 'angleBracket'
      }
      if (stream.match(/"[^"]*"/) || stream.match(/'[^']*'/)) {
        return 'string'
      }
      if (stream.match(/^[/?!]/)) return 'angleBracket'
      if (stream.match(/^[a-zA-Z_:][\w:.-]*(?=\s*=)/)) return 'attributeName'
      if (stream.match(/^[a-zA-Z_:][\w:.-]*/)) return 'tagName'
      stream.next()
      return null
    }
    stream.eatWhile(/[^<]/)
    return null
  }
})

export default function EpubSourceEditor({
  value,
  onChange,
  onRequestSave,
  isDarkTheme
}: EpubSourceEditorProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onRequestSave)
  onChangeRef.current = onChange
  onSaveRef.current = onRequestSave

  const xmlError = useMemo(() => validateXhtmlSnippet(value), [value])

  useEffect(() => {
    const parent = hostRef.current
    if (!parent) return

    const themeExt = EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: '13px',
          backgroundColor: 'var(--reader-canvas-bg, rgb(var(--color-surface-rgb)))',
          color: 'var(--reader-canvas-fg, rgb(var(--color-fg-primary-rgb)))'
        },
        '.cm-scroller': {
          overflow: 'auto',
          fontFamily: '"JetBrains Mono", Menlo, Consolas, monospace'
        },
        '.cm-gutters': {
          backgroundColor: 'var(--editor-gutter-bg)',
          color: 'rgb(var(--color-fg-subtle-rgb))',
          borderRight: '1px solid rgb(var(--color-border-subtle-rgb) / var(--color-border-subtle-alpha))'
        },
        '.cm-content': {
          padding: '16px 0'
        }
      },
      { dark: isDarkTheme }
    )

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        EditorView.lineWrapping,
        simpleXmlLanguage,
        syntaxHighlighting(xmlHighlight),
        themeExt,
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current()
              return true
            }
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString())
          }
        })
      ]
    })

    const view = new EditorView({ state, parent })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [isDarkTheme])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value }
      })
    }
  }, [value])

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div
        className={`h-8 px-3 border-b border-border-subtle flex items-center gap-2 text-caption shrink-0 ${
          xmlError ? 'bg-danger/10 text-danger' : 'bg-surface-panel text-success'
        }`}
      >
        <AppIcon name={xmlError ? 'warning' : 'check_circle'} size={14} />
        <span className="truncate">
          {xmlError ? `XHTML 语法错误：${xmlError}` : 'XHTML 语法校验通过'}
        </span>
      </div>
      <div ref={hostRef} className="flex-1 overflow-hidden" />
    </div>
  )
}
