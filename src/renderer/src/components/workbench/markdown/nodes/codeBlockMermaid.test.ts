/**
 * Mermaid 渲染辅助函数、SVG 归一化与 IR 围栏块往返单测（Node headless）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import {
  adaptMermaidSvgForDarkTheme,
  clearMermaidCache,
  computeLightboxInitialScale,
  extractMermaidErrorMessage,
  extractMermaidSvgDimensions,
  getCachedMermaidSvg,
  isMermaidErrorSvg,
  isMermaidLanguage,
  normalizeMermaidSource,
  normalizeMermaidSvg,
  setCachedMermaidSvg
} from '../../mermaid/mermaidRenderer'
import {
  clearBlockSelection,
  deleteSelectedBlockById,
  getBlockSelectionEditorDom,
  isBlockSelectedInEditor,
  isKeyboardEventOwnedByEditor,
  readSingleSelectedBlockId,
  selectSingleBlockById
} from '../core/blockSelection'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { serializeIrBlock } from '../core/irSerialize'
import { enablePlugins } from '../harness/harnessDriver'

describe('mermaidRenderer pure helpers', () => {
  beforeEach(() => {
    clearMermaidCache()
  })

  it('isMermaidLanguage 识别 mermaid / mmd（忽略大小写与空白）', () => {
    expect(isMermaidLanguage('mermaid')).toBe(true)
    expect(isMermaidLanguage('Mermaid')).toBe(true)
    expect(isMermaidLanguage('  mmd  ')).toBe(true)
    expect(isMermaidLanguage('MMD')).toBe(true)
    expect(isMermaidLanguage('typescript')).toBe(false)
    expect(isMermaidLanguage('')).toBe(false)
    expect(isMermaidLanguage(null)).toBe(false)
    expect(isMermaidLanguage(undefined)).toBe(false)
  })

  it('normalizeMermaidSource 规范化 CRLF 并裁剪首尾空白', () => {
    expect(normalizeMermaidSource('  flowchart TD\r\n  A --> B\r\n  ')).toBe('flowchart TD\n  A --> B')
    expect(normalizeMermaidSource('   \r\n  ')).toBe('')
  })

  it('extractMermaidErrorMessage 提取并截断可读错误信息', () => {
    expect(extractMermaidErrorMessage(new Error('Parse error on line 2\nExpecting ARROW'))).toBe(
      'Parse error on line 2\nExpecting ARROW'
    )
    expect(extractMermaidErrorMessage({ str: 'Syntax error in text' })).toBe('Syntax error in text')
    expect(extractMermaidErrorMessage('l1\nl2\nl3\nl4')).toBe('l1\nl2\nl3')
    expect(extractMermaidErrorMessage(null)).toBe('图表语法无效')
  })

  it('SVG 缓存按主题隔离且支持清除', () => {
    const src = 'flowchart TD\n  A --> B'
    setCachedMermaidSvg(src, 'light', '<svg>light</svg>')
    setCachedMermaidSvg(src, 'dark', '<svg>dark</svg>')

    expect(getCachedMermaidSvg('  flowchart TD\r\n  A --> B ', 'light')).toBe('<svg>light</svg>')
    expect(getCachedMermaidSvg(src, 'dark')).toBe('<svg>dark</svg>')

    clearMermaidCache()
    expect(getCachedMermaidSvg(src, 'light')).toBeNull()
    expect(getCachedMermaidSvg(src, 'dark')).toBeNull()
  })

  it('extractMermaidSvgDimensions 优先解析 viewBox 并回退非百分比属性', () => {
    expect(
      extractMermaidSvgDimensions('<svg width="100%" viewBox="0 0 960.4 312.2"><g /></svg>')
    ).toEqual({ width: 961, height: 313 })
    expect(
      extractMermaidSvgDimensions('<svg width="640px" height="240"><g /></svg>')
    ).toEqual({ width: 640, height: 240 })
    expect(
      extractMermaidSvgDimensions('<svg width="100%" height="100%"><g /></svg>')
    ).toBeNull()
  })

  it('normalizeMermaidSvg 移除百分比宽高与 max-width 并写入像素尺寸', () => {
    const raw =
      '<svg id="m1" width="100%" height="100%" style="max-width: 960px; background-color: transparent;" viewBox="0 0 960 300"><g /></svg>'
    const normalized = normalizeMermaidSvg(raw)
    expect(normalized).toContain('width="960"')
    expect(normalized).toContain('height="300"')
    expect(normalized).not.toContain('width="100%"')
    expect(normalized).not.toContain('max-width')
    expect(normalized).toContain('background-color: transparent')
  })

  it('isMermaidErrorSvg 识别 Mermaid 错误 SVG 与有效 SVG', () => {
    expect(isMermaidErrorSvg('')).toBe(true)
    expect(
      isMermaidErrorSvg('<svg aria-roledescription="error" viewBox="0 0 100 100"><g /></svg>')
    ).toBe(true)
    expect(
      isMermaidErrorSvg('<svg viewBox="0 0 100 100"><g class="error-icon" /></svg>')
    ).toBe(true)
    expect(
      isMermaidErrorSvg('<svg viewBox="0 0 100 100"><text>Syntax error in text</text></svg>')
    ).toBe(true)
    expect(
      isMermaidErrorSvg('<svg viewBox="0 0 400 200"><rect width="10" height="10" /></svg>')
    ).toBe(false)
  })

  it('computeLightboxInitialScale 计算适配缩放并钳制在 [0.25, 1.5]', () => {
    // 宽横向甘特图（960x280）在 1440x900 视口下合理放大适配
    const wideScale = computeLightboxInitialScale(960, 280, 1440, 900)
    expect(wideScale).toBeCloseTo(1.4, 1)
    // 超大图（4000x3000）自动缩小以完整放入视口
    const hugeScale = computeLightboxInitialScale(4000, 3000, 1440, 900)
    expect(hugeScale).toBeGreaterThanOrEqual(0.25)
    expect(hugeScale).toBeLessThan(0.5)
    // 极小图上限不超过 1.5
    expect(computeLightboxInitialScale(120, 80, 1440, 900)).toBe(1.5)
  })

  it('adaptMermaidSvgForDarkTheme 反转深色文字、压暗浅色填充并保留 !important 与色相', () => {
    const lightSvg = [
      '<svg width="400" height="200" viewBox="0 0 400 200">',
      '<style>',
      '.taskTextOutsideRight { fill: #2c2c2c; }',
      '.myBox > rect { fill: #fef3c7 !important; stroke: #333333; }',
      '.accent > rect { fill: #3b82f6; }',
      '</style>',
      '<g class="label" style="color: #111111;"><foreignObject><span class="nodeLabel" style="color:#111">标题</span></foreignObject></g>',
      '<rect style="fill:#ffffff;stroke:#333333" width="100" height="40" />',
      '<rect fill="#eff6ff" width="80" height="30" />',
      '<text fill="#000000" x="10" y="20">说明</text>',
      '<text fill="#f5f5f5" x="10" y="40">已反色</text>',
      '<path class="arrowMarkerPath" fill="#1a1a1a" stroke="#1a1a1a" d="M0,0 L10,5 L0,10 z" />',
      '</svg>'
    ].join('')

    const adapted = adaptMermaidSvgForDarkTheme(lightSvg)
    // 深色文字全部转为高亮度浅色
    expect(adapted).toContain('.taskTextOutsideRight { fill: #e5e5e5;')
    expect(adapted).toContain('color: #e5e5e5')
    expect(adapted).toContain('<text fill="#e5e5e5" x="10" y="20">')
    // 原已为浅色的文字保持不变
    expect(adapted).toContain('<text fill="#f5f5f5" x="10" y="40">')
    // 硬编码浅底压暗，!important 保留，深描边提亮
    expect(adapted).toContain('!important')
    expect(adapted).not.toContain('#ffffff')
    expect(adapted).not.toContain('#eff6ff')
    expect(adapted).not.toContain('#fef3c7')
    expect(adapted).not.toContain('#333333')
    // 中高饱和主色（#3b82f6）不受损
    expect(adapted).toContain('fill: #3b82f6')
    // 箭头标记不再保持接近纯黑
    expect(adapted).not.toContain('#1a1a1a')
  })
})

describe('Mermaid fenced codeBlock IR 往返保真', () => {
  it('```mermaid 围栏经 parseMarkdownToIr -> serializeIrBlock 逐字节保真', () => {
    const markdown = '```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n```'
    const parsed = parseMarkdownToIr(markdown)
    expect(parsed.blocks.length).toBe(1)
    expect(parsed.blocks[0].kind).toBe('codeBlock')
    if (parsed.blocks[0].kind === 'codeBlock') {
      expect(parsed.blocks[0].language).toBe('mermaid')
    }
    expect(serializeIrBlock(parsed.blocks[0])).toBe(markdown)
  })
})

describe('codeBlock / Mermaid 块级选中与删除', () => {
  const schema = createMarkdownBnSchema()

  function bootEditor(
    blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown> }>
  ): BlockNoteEditor {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: blocks as never
    } as never) as unknown as BlockNoteEditor
    enablePlugins(editor)
    return editor
  }

  it('selectSingleBlockById 选中单块且 clearBlockSelection 清除选区', () => {
    const editor = bootEditor([
      { type: 'paragraph', content: [{ type: 'text', text: '前文', styles: {} }] },
      { type: 'codeBlock', content: 'flowchart TD\n  A --> B', props: { language: 'mermaid' } },
      { type: 'paragraph', content: [{ type: 'text', text: '后文', styles: {} }] }
    ])
    const doc = editor.document as Array<{ id: string; type: string }>
    const [p1, code, p2] = doc

    expect(readSingleSelectedBlockId(editor)).toBeNull()
    expect(selectSingleBlockById(editor, code.id)).toBe(true)
    expect(readSingleSelectedBlockId(editor)).toBe(code.id)
    expect(isBlockSelectedInEditor(editor, code.id)).toBe(true)
    expect(isBlockSelectedInEditor(editor, p1.id)).toBe(false)
    expect(isBlockSelectedInEditor(editor, p2.id)).toBe(false)

    expect(clearBlockSelection(editor, code.id)).toBe(true)
    expect(readSingleSelectedBlockId(editor)).toBeNull()
    expect(isBlockSelectedInEditor(editor, code.id)).toBe(false)
  })

  it('deleteSelectedBlockById 在多块文档中整块删除代码块，在独块文档中替换为空段落', () => {
    const editor = bootEditor([
      { type: 'paragraph', content: [{ type: 'text', text: '保留段落', styles: {} }] },
      { type: 'codeBlock', content: 'flowchart TD\n  A --> B', props: { language: 'mermaid' } }
    ])
    const [, code] = editor.document as Array<{ id: string; type: string }>
    expect(selectSingleBlockById(editor, code.id)).toBe(true)
    expect(deleteSelectedBlockById(editor, code.id)).toBe(true)
    expect((editor.document as Array<{ type: string }>).map((b) => b.type)).toEqual(['paragraph'])

    // 文档仅余唯一代码块时删除自动补空段落
    const soleEditor = bootEditor([
      { type: 'codeBlock', content: 'const x = 1', props: { language: 'javascript' } }
    ])
    const [soleCode] = soleEditor.document as Array<{ id: string; type: string }>
    expect(selectSingleBlockById(soleEditor, soleCode.id)).toBe(true)
    expect(deleteSelectedBlockById(soleEditor, soleCode.id)).toBe(true)
    expect((soleEditor.document as Array<{ type: string }>).map((b) => b.type)).toEqual(['paragraph'])
  })

  it('selectSingleBlockById 在已单选时幂等跳过重复事务，默认不 scrollIntoView 且在 dispatch 前 focus', () => {
    const editor = bootEditor([
      { type: 'paragraph', content: [{ type: 'text', text: '段落', styles: {} }] },
      { type: 'codeBlock', content: 'flowchart TD\n  A --> B', props: { language: 'mermaid' } }
    ])
    const [, code] = editor.document as Array<{ id: string; type: string }>
    const tiptap = (
      editor as unknown as {
        _tiptapEditor: {
          editorState: unknown
          editorView: unknown
          dispatchTransaction: (tr: unknown) => void
        }
      }
    )._tiptapEditor

    const callOrder: string[] = []
    let dispatchedCount = 0
    let scrolled = false
    tiptap.editorView = {
      isDestroyed: false,
      get state() {
        return tiptap.editorState
      },
      updateState: (next: unknown) => {
        tiptap.editorState = next
      },
      dom: {
        isConnected: true,
        focus: (opts?: unknown) => {
          callOrder.push(`focus:${JSON.stringify(opts)}`)
        }
      },
      dispatch: (tr: { scrolledIntoView?: boolean }) => {
        dispatchedCount += 1
        if (tr.scrolledIntoView) scrolled = true
        callOrder.push('dispatch')
        tiptap.dispatchTransaction(tr)
      }
    }

    const globalHost = globalThis as { document?: unknown }
    const prevDocument = globalHost.document
    globalHost.document = {}
    try {
      expect(selectSingleBlockById(editor, code.id)).toBe(true)
      expect(dispatchedCount).toBe(1)
      expect(scrolled).toBe(false)
      expect(callOrder).toEqual(['focus:{"preventScroll":true}', 'dispatch'])

      // 已单选同一块时再次调用不派发重复事务（保护双击时序）
      expect(selectSingleBlockById(editor, code.id)).toBe(true)
      expect(dispatchedCount).toBe(1)
    } finally {
      if (prevDocument === undefined) {
        delete globalHost.document
      } else {
        globalHost.document = prevDocument
      }
      tiptap.editorView = null
    }
  })

  it('isBlockSelectedInEditor 与 readSingleSelectedBlockId 在 editor.transact 内安全读取状态不抛错', () => {
    const editor = bootEditor([
      { type: 'paragraph', content: [{ type: 'text', text: '段落', styles: {} }] },
      { type: 'codeBlock', content: 'flowchart TD\n  A --> B', props: { language: 'mermaid' } }
    ])
    const [, code] = editor.document as Array<{ id: string; type: string }>
    expect(selectSingleBlockById(editor, code.id)).toBe(true)

    let insideSelected = false
    let insideSingleId: string | null = null
    editor.transact(() => {
      insideSelected = isBlockSelectedInEditor(editor, code.id)
      insideSingleId = readSingleSelectedBlockId(editor)
    })
    expect(insideSelected).toBe(true)
    expect(insideSingleId).toBe(code.id)
  })
})

describe('isKeyboardEventOwnedByEditor 键盘事件归属判定', () => {
  interface MockEl {
    nodeType: number
    tagName: string
    isConnected: boolean
    parent: MockEl | null
    attrs: Record<string, string>
    contains: (other: unknown) => boolean
    closest: (selector: string) => MockEl | null
  }

  function makeEl(
    tagName: string,
    opts?: { parent?: MockEl | null; isConnected?: boolean; attrs?: Record<string, string> }
  ): MockEl {
    const el: MockEl = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      isConnected: opts?.isConnected ?? true,
      parent: opts?.parent ?? null,
      attrs: opts?.attrs ?? {},
      contains(other: unknown): boolean {
        let cur = other as { parent?: MockEl | null } | null
        while (cur) {
          if (cur === el) return true
          cur = cur.parent ?? null
        }
        return false
      },
      closest(selector: string): MockEl | null {
        const tokens = selector.split(',').map((s) => s.trim().toLowerCase())
        let cur: MockEl | null = el
        while (cur) {
          for (const token of tokens) {
            if (token === 'a[href]') {
              if (cur.tagName === 'A' && 'href' in cur.attrs) return cur
            } else if (cur.tagName.toLowerCase() === token) {
              return cur
            }
          }
          cur = cur.parent
        }
        return null
      }
    }
    return el
  }

  function createEditorWithDom(dom: MockEl | null): BlockNoteEditor {
    const tiptap = {
      editorState: { doc: {} },
      editorView: dom ? { state: { doc: {} }, dom } : null
    }
    return { _tiptapEditor: tiptap } as unknown as BlockNoteEditor
  }

  it('target 与 activeElement 均落在本编辑器 DOM 内时返回 true', () => {
    const editorDom = makeEl('div')
    const codeSpan = makeEl('span', { parent: editorDom })
    const editor = createEditorWithDom(editorDom)

    expect(getBlockSelectionEditorDom(editor)).toBe(editorDom as unknown as HTMLElement)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: editorDom as unknown as EventTarget },
        { activeElement: editorDom as unknown as Element }
      )
    ).toBe(true)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: codeSpan as unknown as EventTarget },
        { activeElement: editorDom as unknown as Element }
      )
    ).toBe(true)
  })

  it('外部 contentEditable（如 Agent 对话框输入区）聚焦时返回 false', () => {
    const editorDom = makeEl('div')
    const agentComposer = makeEl('div', { attrs: { contenteditable: 'true' } })
    const editor = createEditorWithDom(editorDom)

    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: agentComposer as unknown as EventTarget },
        { activeElement: agentComposer as unknown as Element }
      )
    ).toBe(false)
    // 即使 event.target 意外指向编辑器，只要 activeElement 在外部也拒绝
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: editorDom as unknown as EventTarget },
        { activeElement: agentComposer as unknown as Element }
      )
    ).toBe(false)
  })

  it('分屏另一块 Markdown 编辑器（不同 .bn-editor 实例）聚焦时返回 false', () => {
    const editorDomA = makeEl('div')
    const editorDomB = makeEl('div')
    const childB = makeEl('p', { parent: editorDomB })
    const editorA = createEditorWithDom(editorDomA)

    expect(
      isKeyboardEventOwnedByEditor(
        editorA,
        { target: childB as unknown as EventTarget },
        { activeElement: editorDomB as unknown as Element }
      )
    ).toBe(false)
  })

  it('target 或 activeElement 为 document.body 或外部控件时返回 false', () => {
    const editorDom = makeEl('div')
    const body = makeEl('body')
    const externalInput = makeEl('input', { parent: body })
    const editor = createEditorWithDom(editorDom)

    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: body as unknown as EventTarget },
        { activeElement: body as unknown as Element }
      )
    ).toBe(false)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: externalInput as unknown as EventTarget },
        { activeElement: externalInput as unknown as Element }
      )
    ).toBe(false)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: null },
        { activeElement: editorDom as unknown as Element }
      )
    ).toBe(false)
  })

  it('editorDom 未挂载（isConnected=false）或 editorView 为 null 时返回 false', () => {
    const detachedDom = makeEl('div', { isConnected: false })
    const detachedEditor = createEditorWithDom(detachedDom)
    const unmountedEditor = createEditorWithDom(null)

    expect(getBlockSelectionEditorDom(detachedEditor)).toBeNull()
    expect(getBlockSelectionEditorDom(unmountedEditor)).toBeNull()
    expect(
      isKeyboardEventOwnedByEditor(
        detachedEditor,
        { target: detachedDom as unknown as EventTarget },
        { activeElement: detachedDom as unknown as Element }
      )
    ).toBe(false)
    expect(
      isKeyboardEventOwnedByEditor(
        unmountedEditor,
        { target: detachedDom as unknown as EventTarget },
        { activeElement: detachedDom as unknown as Element }
      )
    ).toBe(false)
  })

  it('excludeInteractiveChildren=true 时排除编辑器内部 button 等交互子元素，但放行 editorDom 自身', () => {
    const editorDom = makeEl('div')
    const headerBtn = makeEl('button', { parent: editorDom })
    const btnIcon = makeEl('span', { parent: headerBtn })
    const innerInput = makeEl('input', { parent: editorDom })
    const editor = createEditorWithDom(editorDom)

    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: btnIcon as unknown as EventTarget },
        { activeElement: headerBtn as unknown as Element, excludeInteractiveChildren: true }
      )
    ).toBe(false)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: innerInput as unknown as EventTarget },
        { activeElement: innerInput as unknown as Element, excludeInteractiveChildren: false }
      )
    ).toBe(false)
    expect(
      isKeyboardEventOwnedByEditor(
        editor,
        { target: headerBtn as unknown as EventTarget },
        { activeElement: editorDom as unknown as Element, excludeInteractiveChildren: true }
      )
    ).toBe(true)
  })
})
