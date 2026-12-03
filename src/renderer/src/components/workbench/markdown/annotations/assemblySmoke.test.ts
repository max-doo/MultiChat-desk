/**
 * 装配集成冒烟实证 —— 生产装配形态的端到端组合验证：
 * 1. kernelRegistry 注册表语义（绑定/换绑/通知/快照稳定性/防旧实例误清）；
 * 2. createAnnotationExtension 与 UX 插件扩展同数组共存（生产 _tiptapOptions 形态）；
 * 3. bridge onIntent → emitAnnotationUiIntent → subscribeAnnotationUiIntents 全链
 *    （createAnnotationFromSelection 触发 create-intent 到达宿主监听器）。
 */
import { describe, it, expect, vi } from 'vitest'

// plugins 链（imageInteractions 等）在模块加载时绑定 window/store 副作用——
// 沿用 nodes/blockSpecs.test.ts 的 stub 模式隔离 Node harness。
vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {},
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))
vi.mock('../../../../store/workbenchPaneContext', () => ({
  useFilePaneId: () => null,
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createAnnotationExtension, getAnnotationPluginState } from './annotationDecorations'
import { createAnnotationBridge } from './annotationBridge'
import { emitAnnotationUiIntent, subscribeAnnotationUiIntents } from './annotationIntents'
import {
  bindActiveMarkdownKernel,
  unbindActiveMarkdownKernel,
  getActiveMarkdownBnEditor,
  getActiveMarkdownKernelSnapshot,
  subscribeActiveMarkdownKernel
} from '../kernelRegistry'
import { createMarkdownEditorFacade } from '../api/editorFacade'
import { footnoteStatusExtension, markdownInputRulesExtension } from '../plugins'

const schema = createMarkdownBnSchema()

function boot(markdown: string): BlockNoteEditor {
  const parseResult = parseMarkdownToIr(markdown)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: initial as never,
    // 生产同序扩展数组（UX 插件 + 批注投影）
    _tiptapOptions: {
      extensions: [footnoteStatusExtension, markdownInputRulesExtension, createAnnotationExtension()]
    } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

describe('kernelRegistry 注册表语义（pane 分键）', () => {
  const keyA = { pane: 'a' }
  const keyB = { pane: 'b' }

  it('绑定 → 快照可见；订阅者在绑定时收到通知', () => {
    const editor = boot('abc')
    const facade = createMarkdownEditorFacade(editor)
    const calls: number[] = []
    const unsub = subscribeActiveMarkdownKernel(keyA, () => calls.push(1))
    bindActiveMarkdownKernel(keyA, editor, facade)
    expect(calls.length).toBe(1)
    const snap = getActiveMarkdownKernelSnapshot(keyA)
    expect(snap?.editor).toBe(editor)
    expect(snap?.facade).toBe(facade)
    expect(getActiveMarkdownBnEditor(keyA)).toBe(editor)
    unsub()
    unbindActiveMarkdownKernel(keyA, editor)
  })

  it('快照对象引用稳定（useSyncExternalStore 语义）', () => {
    const editor = boot('abc')
    bindActiveMarkdownKernel(keyA, editor, createMarkdownEditorFacade(editor))
    expect(getActiveMarkdownKernelSnapshot(keyA)).toBe(getActiveMarkdownKernelSnapshot(keyA))
    unbindActiveMarkdownKernel(keyA, editor)
  })

  it('解绑后快照为 null 且通知；旧实例解绑不误伤新绑定', () => {
    const editorA = boot('aaa')
    const editorB = boot('bbb')
    const calls: number[] = []
    const unsub = subscribeActiveMarkdownKernel(keyA, () => calls.push(1))
    bindActiveMarkdownKernel(keyA, editorA, createMarkdownEditorFacade(editorA))
    // 文件切换序列：bind 新实例先于旧实例清理——不得误清
    bindActiveMarkdownKernel(keyA, editorB, createMarkdownEditorFacade(editorB))
    unbindActiveMarkdownKernel(keyA, editorA)
    expect(getActiveMarkdownKernelSnapshot(keyA)?.editor).toBe(editorB)
    unbindActiveMarkdownKernel(keyA, editorB)
    expect(getActiveMarkdownKernelSnapshot(keyA)).toBeNull()
    expect(getActiveMarkdownBnEditor(keyA)).toBeNull()
    // unbind 幂等不解绑不通知：bind A + bind B + unbind B = 3 次（unbind A 为 no-op）
    expect(calls.length).toBe(3)
    unsub()
  })

  it('多 pane 严格隔离：pane A 的绑定对 pane B 不可见', () => {
    const editorA = boot('pane-a')
    const editorB = boot('pane-b')
    bindActiveMarkdownKernel(keyA, editorA, createMarkdownEditorFacade(editorA))
    bindActiveMarkdownKernel(keyB, editorB, createMarkdownEditorFacade(editorB))
    expect(getActiveMarkdownKernelSnapshot(keyA)?.editor).toBe(editorA)
    expect(getActiveMarkdownKernelSnapshot(keyB)?.editor).toBe(editorB)
    unbindActiveMarkdownKernel(keyA, editorA)
    expect(getActiveMarkdownKernelSnapshot(keyA)).toBeNull()
    expect(getActiveMarkdownKernelSnapshot(keyB)?.editor).toBe(editorB)
    unbindActiveMarkdownKernel(keyB, editorB)
  })

  it('编辑器未挂载前的订阅不丢失（绑定后通知必达）', () => {
    const freshKey = { pane: 'fresh' }
    const calls: number[] = []
    const unsub = subscribeActiveMarkdownKernel(freshKey, () => calls.push(1))
    expect(getActiveMarkdownKernelSnapshot(freshKey)).toBeNull()
    const editor = boot('late')
    bindActiveMarkdownKernel(freshKey, editor, createMarkdownEditorFacade(editor))
    expect(calls.length).toBe(1)
    unsub()
    unbindActiveMarkdownKernel(freshKey, editor)
  })

  it('bridge 第四参透传进快照；缺省时不存在该键', () => {
    const editor = boot('bridge-pass')
    const facade = createMarkdownEditorFacade(editor)
    const fakeBridge = { dispose: () => undefined } as never
    bindActiveMarkdownKernel(keyA, editor, facade, fakeBridge)
    expect(getActiveMarkdownKernelSnapshot(keyA)?.bridge).toBe(fakeBridge)
    unbindActiveMarkdownKernel(keyA, editor)
    bindActiveMarkdownKernel(keyA, editor, facade)
    expect('bridge' in (getActiveMarkdownKernelSnapshot(keyA) ?? {})).toBe(false)
    unbindActiveMarkdownKernel(keyA, editor)
  })
})
describe('装配组合冒烟', () => {
  it('生产扩展数组形态下批注插件注册成功', () => {
    const editor = boot('生产组合')
    const state = getAnnotationPluginState(
      (editor._tiptapEditor as unknown as { state: object }).state
    )
    expect(state).not.toBeNull()
  })

  it('createAnnotationFromSelection → intent 总线全链到达（create-intent + quote）', async () => {
    const editor = boot('选择这段文字创建标注')
    const facade = createMarkdownEditorFacade(editor)
    const received: Array<{ type: string; id?: string; quote?: string }> = []
    const unsub = subscribeAnnotationUiIntents((intent) => {
      received.push(intent as { type: string; id?: string; quote?: string })
    })

    // 最小 store/api stub（与 annotationBridge.test 同形态；本测试只验证 intent 链路与投影登记）
    const annState = {
      workspaceRoot: '/ws',
      relativePath: 'doc.md',
      documentAnnotations: [] as never[],
      sourceAnnotations: [] as never[],
      token: 1,
      resolutionById: {} as Record<string, never>,
      pendingReveal: null,
      setDocumentAnnotations: vi.fn(),
      setSourceAnnotations: vi.fn(),
      setResolutions: vi.fn(),
      upsertLocal: vi.fn((a: never) => {
        annState.documentAnnotations = [...annState.documentAnnotations, a]
      }),
      removeLocal: vi.fn(),
      setSelected: vi.fn(),
      clearReveal: vi.fn(),
      resetForDocument: vi.fn(),
      setLoading: vi.fn(),
      setError: vi.fn()
    }
    const apiStub = {
      listDocument: vi.fn(async () => ({ success: true, data: [] })),
      listSource: vi.fn(async () => ({ success: true, data: { annotations: [] } })),
      reconcileDocument: vi.fn(),
      createDocument: vi.fn(),
      updateDocumentComment: vi.fn(),
      deleteDocument: vi.fn(),
      upsertSource: vi.fn(),
      updateSourceComment: vi.fn(),
      deleteSource: vi.fn(),
      reanchorDocument: vi.fn(),
      onChanged: vi.fn(() => () => undefined)
    }
    const wbStub = {
      getState: () => ({
        workspacePath: '/ws',
        activeFilePath: 'doc.md',
        activeFileContent: '选择这段文字创建标注',
        editorMode: 'wysiwyg',
        saveActiveFile: async () => ({ saved: true }),
        documentAnnotationFlusher: null,
        setDocumentAnnotationFlusher: vi.fn()
      }),
      subscribe: () => () => undefined
    }

    const bridge = createAnnotationBridge({
      editor,
      annotationStore: { getState: () => annState, subscribe: () => () => undefined } as never,
      workbenchStore: wbStub as never,
      api: apiStub as never,
      onIntent: emitAnnotationUiIntent
    })

    // 制造选区（'这段文字' 区间）后创建批注
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 2 },
      focus: { blockKey: key, textOffset: 6 }
    })
    const draftId = bridge.createAnnotationFromSelection()
    expect(draftId).not.toBeNull()

    // intent 全链到达：类型/ id / quote 三要素齐全（宿主 UI 据此渲染评论卡）
    const createIntent = received.find((item) => item.type === 'create-intent')
    expect(createIntent).toBeTruthy()
    expect(createIntent?.id).toBe(draftId)
    expect(createIntent?.quote).toBe('这段文字')

    // 投影登记成功（tracker 含草稿）
    const snapshot = bridge.trackerSnapshot()
    expect(snapshot?.has(draftId ?? '')).toBe(true)

    bridge.dispose()
    unsub()
  })
})
