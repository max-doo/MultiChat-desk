/**
 * blockDragState 单元测试 —— 验证画布内重排放行与跨面板合成转发拦截（w-dragdrop）。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTargetInsideEditorReorderCanvas } from './blockDragState'

interface MockEl {
  nodeType: number
  tag: string
  classes: Set<string>
  attrs: Record<string, string>
  parentElement: MockEl | null
  ownerDocument?: MockDoc | null
  contains: (node: unknown) => boolean
  closest: (selector: string) => MockEl | null
  addEventListener: (type: string, fn: (ev: MockEvent) => void, capture?: boolean) => void
  removeEventListener: (type: string, fn: (ev: MockEvent) => void, capture?: boolean) => void
  dispatchEvent: (ev: MockEvent) => boolean
}

interface MockEvent {
  type: string
  bubbles?: boolean
  target: unknown
  synthetic?: boolean
  dataTransfer?: { types: string[]; effectAllowed?: string }
  stopImmediatePropagation: () => void
  _stopped?: boolean
}

interface MockDoc {
  listeners: Map<string, Array<{ fn: (ev: MockEvent) => void; capture: boolean }>>
  addEventListener: (type: string, fn: (ev: MockEvent) => void, capture?: boolean) => void
  removeEventListener: (type: string, fn: (ev: MockEvent) => void, capture?: boolean) => void
  dispatch: (ev: MockEvent) => void
}

function matchesSelector(el: MockEl, selector: string): boolean {
  const parts = selector.split(',').map((s) => s.trim())
  return parts.some((part) => {
    if (part.startsWith('.')) {
      return el.classes.has(part.slice(1))
    }
    const attrMatch = /^\[([^=\]]+)="([^"]*)"\]$/.exec(part)
    if (attrMatch) {
      return el.attrs[attrMatch[1]] === attrMatch[2]
    }
    return el.tag.toLowerCase() === part.toLowerCase()
  })
}

function createMockEl(
  tag: string,
  opts?: { classes?: string[]; attrs?: Record<string, string>; parent?: MockEl | null; ownerDocument?: MockDoc | null }
): MockEl {
  const listeners = new Map<string, Array<{ fn: (ev: MockEvent) => void; capture: boolean }>>()
  const el: MockEl = {
    nodeType: 1,
    tag,
    classes: new Set(opts?.classes ?? []),
    attrs: opts?.attrs ?? {},
    parentElement: opts?.parent ?? null,
    ownerDocument: opts?.ownerDocument ?? null,
    contains(node: unknown): boolean {
      let cur = node as { parentElement?: MockEl | null } | null
      while (cur) {
        if (cur === el) return true
        cur = cur.parentElement ?? null
      }
      return false
    },
    closest(selector: string): MockEl | null {
      let cur: MockEl | null = el
      while (cur) {
        if (matchesSelector(cur, selector)) return cur
        cur = cur.parentElement
      }
      return null
    },
    addEventListener(type, fn, capture = false) {
      const list = listeners.get(type) ?? []
      list.push({ fn, capture })
      listeners.set(type, list)
    },
    removeEventListener(type, fn, capture = false) {
      const list = listeners.get(type) ?? []
      listeners.set(
        type,
        list.filter((entry) => !(entry.fn === fn && entry.capture === capture))
      )
    },
    dispatchEvent(ev: MockEvent): boolean {
      const list = [...(listeners.get(ev.type) ?? [])]
      for (const entry of list) {
        entry.fn(ev)
        if (ev._stopped) break
      }
      return true
    }
  }
  return el
}

function createMockTextNode(parentElement: MockEl | null): { nodeType: number; parentElement: MockEl | null } {
  return { nodeType: 3, parentElement }
}

function createMockDoc(): MockDoc {
  const listeners = new Map<string, Array<{ fn: (ev: MockEvent) => void; capture: boolean }>>()
  return {
    listeners,
    addEventListener(type, fn, capture = false) {
      const list = listeners.get(type) ?? []
      list.push({ fn, capture })
      listeners.set(type, list)
    },
    removeEventListener(type, fn, capture = false) {
      const list = listeners.get(type) ?? []
      listeners.set(
        type,
        list.filter((entry) => !(entry.fn === fn && entry.capture === capture))
      )
    },
    dispatch(ev: MockEvent) {
      const list = [...(listeners.get(ev.type) ?? [])]
      for (const entry of list) {
        entry.fn(ev)
        if (ev._stopped) break
      }
    }
  }
}

function buildWorkbenchTree(doc?: MockDoc) {
  const appRoot = createMockEl('div', { ownerDocument: doc })
  const wbEditorRoot = createMockEl('div', {
    attrs: { 'data-workbench-editor': 'true' },
    parent: appRoot,
    ownerDocument: doc
  })
  const canvas = createMockEl('div', { classes: ['wb-reader-canvas'], parent: wbEditorRoot, ownerDocument: doc })
  const stage = createMockEl('div', { parent: canvas, ownerDocument: doc })
  const article = createMockEl('div', {
    attrs: { 'data-workbench-article': 'true' },
    parent: stage,
    ownerDocument: doc
  })
  const titleInput = createMockEl('input', { parent: article, ownerDocument: doc })
  const bnRoot = createMockEl('div', { classes: ['mc-bn-root'], parent: article, ownerDocument: doc })
  const editorDom = createMockEl('div', {
    classes: ['bn-editor'],
    attrs: { contenteditable: 'true' },
    parent: bnRoot,
    ownerDocument: doc
  })
  const paragraph = createMockEl('p', { classes: ['bn-inline-content'], parent: editorDom, ownerDocument: doc })
  const marginTextarea = createMockEl('textarea', { parent: stage, ownerDocument: doc })
  const externalSidebar = createMockEl('div', { classes: ['ai-sidebar'], parent: appRoot, ownerDocument: doc })
  const externalComposer = createMockEl('div', {
    attrs: { contenteditable: 'true' },
    parent: externalSidebar,
    ownerDocument: doc
  })

  return {
    appRoot,
    wbEditorRoot,
    canvas,
    stage,
    article,
    titleInput,
    bnRoot,
    editorDom,
    paragraph,
    marginTextarea,
    externalSidebar,
    externalComposer
  }
}

describe('isTargetInsideEditorReorderCanvas', () => {
  it('允许落在 editorDom 本身或其内部文本节点', () => {
    const tree = buildWorkbenchTree()
    const textNode = createMockTextNode(tree.paragraph)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.editorDom as unknown as EventTarget)).toBe(true)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.paragraph as unknown as EventTarget)).toBe(true)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, textNode as unknown as EventTarget)).toBe(true)
  })

  it('允许落在同一 .wb-reader-canvas 内的左右留白、末块下方画布与 article gutter', () => {
    const tree = buildWorkbenchTree()
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.article as unknown as EventTarget)).toBe(true)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.stage as unknown as EventTarget)).toBe(true)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.canvas as unknown as EventTarget)).toBe(true)
  })

  it('在无 .wb-reader-canvas 时回退到 [data-workbench-editor="true"]', () => {
    const root = createMockEl('div', { attrs: { 'data-workbench-editor': 'true' } })
    const gutter = createMockEl('div', { parent: root })
    const editorDom = createMockEl('div', { attrs: { contenteditable: 'true' }, parent: root })
    expect(isTargetInsideEditorReorderCanvas(editorDom as unknown as Element, gutter as unknown as EventTarget)).toBe(true)
  })

  it('拒绝同一画布内的其他可编辑控件（input / textarea / 其他 contenteditable）', () => {
    const tree = buildWorkbenchTree()
    const otherEditable = createMockEl('div', { attrs: { contenteditable: 'true' }, parent: tree.stage })
    const inputText = createMockTextNode(tree.titleInput)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.titleInput as unknown as EventTarget)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, inputText as unknown as EventTarget)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.marginTextarea as unknown as EventTarget)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, otherEditable as unknown as EventTarget)).toBe(false)
  })

  it('允许挂在 document.body 上的侧菜单句柄（[data-mc-block-id] / .bn-side-menu）起拖时放行', () => {
    const tree = buildWorkbenchTree()
    const bodySideMenu = createMockEl('div', { classes: ['bn-side-menu'], parent: tree.appRoot })
    const chip = createMockEl('div', { attrs: { 'data-mc-block-id': 'b1' }, parent: bodySideMenu })
    const svgIcon = createMockEl('svg', { parent: chip })
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, bodySideMenu as unknown as EventTarget)).toBe(true)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, svgIcon as unknown as EventTarget)).toBe(true)
  })

  it('拒绝画布之外的外部面板/AI 侧边栏/Agent 输入框', () => {
    const tree = buildWorkbenchTree()
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.externalSidebar as unknown as EventTarget)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.externalComposer as unknown as EventTarget)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, tree.wbEditorRoot as unknown as EventTarget)).toBe(false)
  })

  it('对 null 或非 Node 目标返回 false', () => {
    const tree = buildWorkbenchTree()
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, null)).toBe(false)
    expect(isTargetInsideEditorReorderCanvas(tree.editorDom as unknown as Element, {} as EventTarget)).toBe(false)
  })
})

describe('installDropForwardBlocker', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  function makeEvent(
    type: string,
    target: unknown,
    opts?: { synthetic?: boolean; types?: string[] }
  ): MockEvent {
    const ev: MockEvent = {
      type,
      target,
      synthetic: opts?.synthetic,
      dataTransfer: opts?.types ? { types: opts.types, effectAllowed: 'move' } : undefined,
      stopImmediatePropagation() {
        ev._stopped = true
      }
    }
    return ev
  }

  async function setupBlockerEnv() {
    vi.resetModules()
    const winListeners = new Map<string, Array<{ fn: (ev: MockEvent) => void; capture: boolean }>>()
    const mockWindow = {
      addEventListener(type: string, fn: (ev: MockEvent) => void, capture = false) {
        const list = winListeners.get(type) ?? []
        list.push({ fn, capture })
        winListeners.set(type, list)
      },
      dispatchCapture(ev: MockEvent) {
        for (const entry of [...(winListeners.get(ev.type) ?? [])]) {
          if (entry.capture) entry.fn(ev)
        }
      },
      dispatchBubble(ev: MockEvent) {
        for (const entry of [...(winListeners.get(ev.type) ?? [])]) {
          if (!entry.capture) entry.fn(ev)
        }
      },
      dispatch(ev: MockEvent) {
        this.dispatchCapture(ev)
      }
    }
    const mockDoc = createMockDoc()
    class MockDomEvent {
      type: string
      bubbles: boolean
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type
        this.bubbles = init?.bubbles ?? false
      }
    }
    vi.stubGlobal('window', mockWindow)
    vi.stubGlobal('document', mockDoc)
    vi.stubGlobal('Event', MockDomEvent)

    const mod = await import('./blockDragState')
    const tree = buildWorkbenchTree(mockDoc)
    const dispatchedOnEditor: MockEvent[] = []
    const origDispatch = tree.editorDom.dispatchEvent.bind(tree.editorDom)
    tree.editorDom.dispatchEvent = (ev: MockEvent) => {
      dispatchedOnEditor.push(ev)
      return origDispatch(ev)
    }
    const dispose = mod.installDropForwardBlocker(tree.editorDom as unknown as HTMLElement)
    return { mod, mockWindow, mockDoc, tree, dispatchedOnEditor, dispose }
  }

  it('画布内（左侧手柄列/末块下方）的 synthetic drop/dragover 必须放行不拦截', async () => {
    const { mod, mockWindow, tree, dispatchedOnEditor, dispose } = await setupBlockerEnv()
    mod.startMarkdownBlockDrag({ text: 'hello', blockType: 'paragraph' })

    mockWindow.dispatch(makeEvent('dragover', tree.article))
    const synOver = makeEvent('dragover', tree.editorDom, { synthetic: true, types: [] })
    tree.editorDom.dispatchEvent(synOver)
    expect(synOver._stopped).toBeUndefined()

    mockWindow.dispatch(makeEvent('drop', tree.stage))
    const synDrop = makeEvent('drop', tree.editorDom, {
      synthetic: true,
      types: [mod.MC_MARKDOWN_BLOCK_MIME, 'blocknote/html']
    })
    tree.editorDom.dispatchEvent(synDrop)
    expect(synDrop._stopped).toBeUndefined()
    expect(dispatchedOnEditor.some((e) => e.type === 'dragleave')).toBe(false)

    dispose()
  })

  it('画布外目标（Agent 输入框）及同画布 input 上的 synthetic dragover/drop 被掐断并派发 synthetic dragleave', async () => {
    const { mod, mockWindow, tree, dispatchedOnEditor, dispose } = await setupBlockerEnv()
    mod.startMarkdownBlockDrag({ text: 'hello', blockType: 'paragraph' })

    // Chromium protected mode 下 dragover 的 types 可能为空数组，依靠 current !== null 识别
    mockWindow.dispatch(makeEvent('dragover', tree.externalComposer))
    const synOver = makeEvent('dragover', tree.editorDom, { synthetic: true, types: [] })
    tree.editorDom.dispatchEvent(synOver)
    expect(synOver._stopped).toBe(true)
    expect(dispatchedOnEditor.some((e) => e.type === 'dragleave' && e.synthetic === true)).toBe(true)

    dispatchedOnEditor.length = 0
    mockWindow.dispatch(makeEvent('drop', tree.titleInput))
    const synDrop = makeEvent('drop', tree.editorDom, {
      synthetic: true,
      types: [mod.MC_MARKDOWN_BLOCK_MIME]
    })
    tree.editorDom.dispatchEvent(synDrop)
    expect(synDrop._stopped).toBe(true)
    expect(dispatchedOnEditor.some((e) => e.type === 'dragleave' && e.synthetic === true)).toBe(true)

    dispose()
  })

  it('真实（非 synthetic）drop 与 document 根 dragend 行为正确', async () => {
    const { mod, mockWindow, mockDoc, tree, dispatchedOnEditor, dispose } = await setupBlockerEnv()
    mod.startMarkdownBlockDrag({ text: 'hello', blockType: 'paragraph' })

    mockWindow.dispatch(makeEvent('drop', tree.externalComposer))
    const realDrop = makeEvent('drop', tree.editorDom, {
      synthetic: false,
      types: [mod.MC_MARKDOWN_BLOCK_MIME]
    })
    tree.editorDom.dispatchEvent(realDrop)
    expect(realDrop._stopped).toBeUndefined()

    dispatchedOnEditor.length = 0
    mockDoc.dispatch(makeEvent('dragend', tree.externalSidebar, { synthetic: false }))
    expect(mod.peekMarkdownBlockDrag()).toBeNull()
    expect(dispatchedOnEditor.some((e) => e.type === 'dragleave' && e.synthetic === true)).toBe(true)

    dispose()
  })

  it('在模拟 Chromium 每监听器微任务检查点（microtask checkpoint）后仍保留真实 target，直到 bubble / 宏任务清理', async () => {
    const { mod, mockWindow, tree, dispose } = await setupBlockerEnv()
    mod.startMarkdownBlockDrag({ text: 'hello', blockType: 'paragraph' })

    const nativeOver = makeEvent('dragover', tree.stage)
    mockWindow.dispatchCapture(nativeOver)
    // 模拟 Chromium 在 window capture 与 document bubble 之间排空微任务队列
    await Promise.resolve()

    const synOver = makeEvent('dragover', tree.editorDom, { synthetic: true, types: [] })
    tree.editorDom.dispatchEvent(synOver)
    expect(synOver._stopped).toBeUndefined()

    // bubble 阶段清理后，下一轮无 native 捕获的孤立 synthetic dragover 恢复拦截
    mockWindow.dispatchBubble(nativeOver)
    const orphanSynOver = makeEvent('dragover', tree.editorDom, { synthetic: true, types: [] })
    tree.editorDom.dispatchEvent(orphanSynOver)
    expect(orphanSynOver._stopped).toBe(true)

    // drop 同理：capture 后经微任务仍放行，macrotask 兜底后清理
    const nativeDrop = makeEvent('drop', tree.stage)
    mockWindow.dispatchCapture(nativeDrop)
    await Promise.resolve()
    const synDrop = makeEvent('drop', tree.editorDom, {
      synthetic: true,
      types: [mod.MC_MARKDOWN_BLOCK_MIME]
    })
    tree.editorDom.dispatchEvent(synDrop)
    expect(synDrop._stopped).toBeUndefined()

    await new Promise((r) => setTimeout(r, 0))
    const orphanSynDrop = makeEvent('drop', tree.editorDom, {
      synthetic: true,
      types: [mod.MC_MARKDOWN_BLOCK_MIME]
    })
    tree.editorDom.dispatchEvent(orphanSynDrop)
    expect(orphanSynDrop._stopped).toBe(true)

    dispose()
  })
})
