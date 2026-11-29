/**
 * MarkdownEditor —— Lexical → TipTap(BlockNote) 迁移的新内核装配骨架（w4 交付）。
 *
 * 本轮范围（w4 骨架与同步链 + w9 外壳切换挂接）：
 * - useCreateBlockNote + markdown schema（占位 spec，w5 接管 markdown/nodes/ 后替换渲染层）
 * - 载入链：extractMarkdownEnvelope → parseMarkdownToIr → irBlocksToBnJson → 替换文档
 * - 同步链：onChange → diff → markDirty → 250ms 防抖 flush → assemble → joinEnvelope
 *   → updateActiveContent（store 用法参照 MarkdownSyncPlugin）
 * - 外部内容变化（activeFileContent 被外部重载 / 源码模式切回）→ 重建 fidelity 会话 + 替换文档
 * - readonly 投影：activeFileReadOnly → editor.isEditable（spike Q14：程序化更新仍可行）
 * - zh locale + dictionary 浅合并；--bn-* CSS 变量入口（.mc-bn-root）
 * - w9 挂接：pasteHandler 粘贴链 / 代码高亮 _tiptapOptions / sideMenu / MarkdownUxPluginSet /
 *   门面挂载装配缝（getActiveMarkdownBnEditor / getActiveMarkdownEditorFacade）
 *
 * 本轮不做：输入规则族（后续波次）、pending insert/bar（AI 暂存）、批注投影挂载
 * （w8 createAnnotationPmPlugin/createAnnotationBridge 留位见下行注释，Decoration 方案后续波次）。
 * 组件按「无 props、内部全走 store」设计，外壳直接挂载即可。
 */

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useCreateBlockNote } from '@blocknote/react'
import { BlockNoteViewRaw } from '@blocknote/react'
import { BlockNoteEditor, BlockNoteSchema, blockToNode, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { zh } from '@blocknote/core/locales'
import {
  MarkdownUxPluginSet,
  createMarkdownPasteHandler,
  footnoteStatusExtension,
  markdownCodeHighlightExtension,
  markdownInputRulesExtension,
  MC_ANNOTATION_INTENT_EVENT,
  type HeadingFoldAdapterInternal,
  type PasteHostContext
} from './plugins'
import {
  createMarkdownEditorFacade,
  type MarkdownEditorFacade
} from './api/editorFacade'
import { extractMarkdownEnvelope, joinMarkdownEnvelope, type MarkdownEnvelope } from './core/envelope'
import { filterPendingInsertBlocks } from './plugins/insertReplyLogic'
import { registerMarkdownSyncBridge } from './plugins/insertReply'
import { createFidelitySession, assembleIncrementalMarkdown, type FidelitySession } from './core/fidelityEngine'
import { parseMarkdownToIr } from './core/irParse'
import { serializeIrBlock } from './core/irSerialize'
import {
  assignBindingKeys,
  bnBlockToIr,
  createMarkdownBnExtensions,
  diffBnTopLevel,
  irBlocksToBnJson,
  type BnJsonBlock
} from './core/irBlockNote'
import { createCustomBlockSpecs, createCustomInlineContentSpecs } from './nodes'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { useAnnotationStore } from '../../../store/annotationStore'
import {
  AnnotationUiHost,
  createAnnotationBridge,
  createAnnotationExtension,
  emitAnnotationUiIntent,
  type AnnotationBridge
} from './annotations'
import './annotations/annotations.css'

const SYNC_DEBOUNCE_MS = 250

/**
 * 生产 schema：契约命名表用 w5 交付的 React 实现（markdown/nodes/），
 * 适配层扩展件（mcLink/inlineCode/列表 override/codeBlock override/highlight）
 * 与 harness 共用同一份 vanilla 定义——渲染层无状态，文档 JSON 形态两侧一致。
 * spec 定义无运行时状态，跨编辑器实例共享安全（单例）。
 */
const markdownBnSchema = (() => {
  const ext = createMarkdownBnExtensions()
  return BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      ...createCustomBlockSpecs(),
      ...ext.blockOverrides
    } as never,
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      ...createCustomInlineContentSpecs(),
      ...ext.inlineContent
    } as never,
    styleSpecs: {
      ...defaultStyleSpecs,
      ...ext.styles
    } as never
  })
})()

/** zh locale 浅合并入口：项目文案覆盖在此追加键 */
const markdownDictionary = {
  ...zh
} as typeof zh

// —————————————————————————————— 装配缝（消费方统一入口） ——————————————————————————————
// 注册表独立成模块（kernelRegistry.ts）：WorkbenchEditor 直接订阅，
// 此处 re-export 保持既有 import 路径兼容。
export {
  bindActiveMarkdownKernel,
  unbindActiveMarkdownKernel,
  getActiveMarkdownBnEditor,
  getActiveMarkdownEditorFacade,
  getActiveMarkdownKernelSnapshot,
  subscribeActiveMarkdownKernel,
  type ActiveMarkdownKernel
} from './kernelRegistry'
import { bindActiveMarkdownKernel, unbindActiveMarkdownKernel } from './kernelRegistry'
interface SyncState {
  envelope: MarkdownEnvelope
  fidelity: FidelitySession
  originalFullContent: string
}

function snapshotDoc(document: readonly unknown[]): BnJsonBlock[] {
  return filterPendingInsertBlocks(JSON.parse(JSON.stringify(document)) as BnJsonBlock[])
}

function isEmptyParagraphBlock(block: BnJsonBlock): boolean {
  if (block.type !== 'paragraph') return false
  if (block.content === undefined) return true
  if (Array.isArray(block.content) && block.content.length === 0) return true
  if (typeof block.content === 'string') return block.content.length === 0
  return false
}

/**
 * 全量替换文档内容（外部重载 / 源码模式切回）。
 * spike 遗留 7 的实证方案：replaceWith 整组 + addToHistory:false——
 * 替换不进 undo 历史（历史在文件切换时随编辑器重建自然清空）。
 */
function replaceDocumentBlocks(
  editor: { transact: (fn: (tr: never) => void) => void; pmSchema: never },
  blocks: BnJsonBlock[]
): void {
  const effective = blocks.length > 0 ? blocks : [{ type: 'paragraph', content: [] }]
  const schema = (editor as unknown as { pmSchema: { nodes: Record<string, { create: (attrs: null, content: unknown) => unknown }> } })
    .pmSchema
  const containers = effective.map((block) => blockToNode(block as never, schema as never))
  const group = schema.nodes.blockGroup.create(null, containers)
  editor.transact((tr) => {
    const transaction = tr as unknown as {
      doc: { content: { size: number } }
      replaceWith: (from: number, to: number, node: unknown) => void
      setMeta: (key: string, value: unknown) => void
    }
    transaction.replaceWith(0, transaction.doc.content.size, group)
    transaction.setMeta('addToHistory', false)
  })
}

export interface MarkdownEditorProps {
  /** 浮动锚元素（article 容器）：浮动工具栏/表格菜单/折叠按钮的定位参照与 portal 锚 */
  anchorElem?: HTMLElement | null
  /** 标题折叠适配器（per-pane 实例，外壳创建并与 MinimalToc 共享） */
  foldAdapter?: HeadingFoldAdapterInternal
}

export default function MarkdownEditor({ anchorElem = null, foldAdapter }: MarkdownEditorProps = {}): React.JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const updateActiveContent = useWorkbenchStore((s) => s.updateActiveContent)
  const setMarkdownSyncFlusher = useWorkbenchStore((s) => s.setMarkdownSyncFlusher)
  const editorMode = useWorkbenchStore((s) => s.editorMode)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)

  // 图片落盘上下文（paste/drop 共用一份）：getter 惰性读取 pane store，
  // pasteHandler 捕获后编辑器生命周期内文件切换时仍取到最新值
  const getPasteContext = useMemo<() => PasteHostContext>(
    () => () => {
      const state = wbStoreApi.getState()
      return {
        workspacePath: state.workspacePath,
        activeFilePath: state.activeFilePath,
        refreshFileTree: () => {
          void state.loadFileTree()
        }
      }
    },
    [wbStoreApi]
  )

  const pasteHandler = useMemo(() => createMarkdownPasteHandler(getPasteContext), [getPasteContext])

  // 文件切换即重建编辑器（history 自然清空，等价 Lexical 的 CLEAR_HISTORY_COMMAND）
  const editor = useCreateBlockNote(
    {
      schema: markdownBnSchema,
      dictionary: markdownDictionary as never,
      animations: false,
      defaultStyles: true,
      // 粘贴链：修正案 §8.4 单函数内顺序分支（图片 > $$公式 > 脚注/引文/注释 > 裸链 > 默认管线兜底）
      pasteHandler: pasteHandler as never,
      // 输入规则接线（w7）：BN 原生块级输入规则与 Lexical 语义不符且干扰接管链——
      // heading/quote 的键入转换已被 w7 全字符接管屏蔽（残差=无尾随空格），
      // 但 ENTER 穿透实证存在（`###`+ENTER 被 BN 转为标题、```+ENTER 块分裂为空）；
      // divider 的 `---` 键入即时转换抢占项目规则的 ENTER 语义。三者经 disableExtensions
      // 整体禁用（连带 keyboardShortcuts 移除——Mod-Alt 标题系/Mod-Shift 列表系在原
      // Lexical 版本就不存在，无损）。列表三件套/codeBlock 的输入规则已随 spec override
      // 消失；mark 级原生规则（bold/italic/strike/code）经实证不注册（tiptap 注册表
      // 与块级不同源），无需处理。
      disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts'] as never,
      // w7 UX 插件族的 PM 通道：代码块 Prism 高亮 decoration。
      // 【批注留位】w8 createAnnotationPmPlugin() 的 tiptap 扩展包装在同一数组追加（挂接清单 §9.1）。
      _tiptapOptions: {
        // 代码高亮 + 脚注状态投影均为 Decoration 通道（冻结修复实证结论：
        // 编辑器内 DOM 的视图态投影必须走 PM 自身渲染，禁止 update/onChange 链路 setAttribute）
        extensions: [markdownCodeHighlightExtension, footnoteStatusExtension, markdownInputRulesExtension, createAnnotationExtension()]
      } as never
    } as never,
    [activeFilePath]
  ) as unknown as BlockNoteEditor

  const syncStateRef = useRef<SyncState | null>(null)
  const annotationBridgeRef = useRef<AnnotationBridge | null>(null)
  const annotationAnchorRef = useRef<HTMLDivElement | null>(null)
  const isSyncingFromExternalRef = useRef(false)
  const lastLoadedPathRef = useRef<string | null>(null)
  const lastSyncedContentRef = useRef('')
  const prevBlocksRef = useRef<BnJsonBlock[]>([])
  const prevKeysRef = useRef<string[]>([])
  const pendingSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hasPendingSyncRef = useRef(false)
  const wasDirtyBeforePendingRef = useRef(false)

  // —— 载入链：外部内容变化 → 重建 fidelity 会话 + 替换文档 ——
  useEffect(() => {
    const isNewFile = activeFilePath !== lastLoadedPathRef.current
    const isReturningToWysiwyg =
      editorMode === 'wysiwyg' && activeFileContent !== lastSyncedContentRef.current

    if (!isNewFile && !isReturningToWysiwyg) {
      return
    }

    // 仅 frontmatter 变化时（面板编辑/保存归一化）只更新信封，不重载整篇（保护选区）
    if (!isNewFile && syncStateRef.current) {
      const nextEnvelope = extractMarkdownEnvelope(activeFileContent)
      const prevEnvelope = syncStateRef.current.envelope
      if (
        nextEnvelope.bom === prevEnvelope.bom &&
        nextEnvelope.body === prevEnvelope.body &&
        nextEnvelope.frontmatter !== prevEnvelope.frontmatter
      ) {
        prevEnvelope.frontmatter = nextEnvelope.frontmatter
        syncStateRef.current.originalFullContent = activeFileContent
        lastSyncedContentRef.current = activeFileContent
        return
      }
    }

    if (pendingSyncTimerRef.current) {
      clearTimeout(pendingSyncTimerRef.current)
      pendingSyncTimerRef.current = null
    }
    hasPendingSyncRef.current = false
    wasDirtyBeforePendingRef.current = false

    lastLoadedPathRef.current = activeFilePath
    lastSyncedContentRef.current = activeFileContent

    const envelope = extractMarkdownEnvelope(activeFileContent)
    const parseResult = parseMarkdownToIr(envelope.body)
    const conversion = irBlocksToBnJson(parseResult.blocks)
    const initialBlocks =
      conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]

    isSyncingFromExternalRef.current = true
    replaceDocumentBlocks(editor as never, initialBlocks)

    const zip = parseResult.blocks.map((ir, index) => ({ ir, keys: [conversion.ids[index]] }))
    const fidelity = createFidelitySession(envelope.body, zip, {
      eol: envelope.eol,
      trailingGap: parseResult.trailingGap
    })
    syncStateRef.current = { envelope, fidelity, originalFullContent: activeFileContent }

    const snapshot = snapshotDoc(editor.document as unknown as readonly unknown[])
    prevBlocksRef.current = snapshot
    prevKeysRef.current = assignBindingKeys(snapshot)
    isSyncingFromExternalRef.current = false

    // 批注桥全量重建通知（挂接清单 §9.4）：首次载入时桥尚未创建（自身初始加载覆盖），
    // 此处覆盖的是「同实例文档被外部重载/源码模式切回」路径
    annotationBridgeRef.current?.notifyDocumentReplaced()

    // 正文导入完成后广播（批注等消费方监听此事件，契约语义对齐 Lexical 版）
    requestAnimationFrame(() => {
      window.dispatchEvent(
        new CustomEvent('workbench:markdown-imported', {
          detail: { workspaceRoot: wbStoreApi.getState().workspacePath, relativePath: activeFilePath }
        })
      )
    })
  }, [activeFilePath, activeFileContent, editorMode, editor, wbStoreApi])

  // —— 同步链：onChange → diff → markDirty → 250ms 防抖 flush ——
  useEffect(() => {
    const serializeBnBlock = (block: BnJsonBlock): string => serializeIrBlock(bnBlockToIr(block))

    const flushSync = (): void => {
      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
        pendingSyncTimerRef.current = null
      }
      if (!hasPendingSyncRef.current) return
      hasPendingSyncRef.current = false

      const syncState = syncStateRef.current
      if (!syncState) return

      const doc = snapshotDoc(editor.document as unknown as readonly unknown[])
      const keys = assignBindingKeys(doc)
      const byKey = new Map<string, BnJsonBlock>()
      for (let i = 0; i < doc.length; i++) {
        byKey.set(keys[i], doc[i])
      }
      const currentBlocks = doc.map((block, index) => ({
        key: keys[index],
        isEmptyParagraph: isEmptyParagraphBlock(block)
      }))
      const body = assembleIncrementalMarkdown(syncState.fidelity, currentBlocks, (key) => {
        const block = byKey.get(key)
        if (!block) return null
        return serializeBnBlock(block)
      })
      const fullMarkdown = joinMarkdownEnvelope(syncState.envelope, body)

      if (fullMarkdown !== lastSyncedContentRef.current) {
        lastSyncedContentRef.current = fullMarkdown
        updateActiveContent(fullMarkdown)
      } else if (!wasDirtyBeforePendingRef.current) {
        // 未产生实际源码变化（撤销回原/无语义编辑）→ 恢复干净态
        if (wbStoreApi.getState().isDirty) {
          wbStoreApi.setState({ isDirty: false })
        }
      }
    }

    setMarkdownSyncFlusher(flushSync)

    const unsubscribe = editor.onChange(() => {
      if (isSyncingFromExternalRef.current) return
      const syncState = syncStateRef.current
      if (!syncState) return

      const nextBlocks = snapshotDoc(editor.document as unknown as readonly unknown[])
      const nextKeys = assignBindingKeys(nextBlocks)
      const diff = diffBnTopLevel(prevBlocksRef.current, prevKeysRef.current, nextBlocks, nextKeys)
      for (const changed of diff.changed) {
        syncState.fidelity.markDirty(changed.key, serializeBnBlock(changed.prev))
      }
      prevBlocksRef.current = nextBlocks
      prevKeysRef.current = nextKeys

      if (!hasPendingSyncRef.current) {
        wasDirtyBeforePendingRef.current = wbStoreApi.getState().isDirty
        hasPendingSyncRef.current = true
        wbStoreApi.getState().markMarkdownPendingSync()
      }

      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
      }
      pendingSyncTimerRef.current = setTimeout(() => {
        pendingSyncTimerRef.current = null
        flushSync()
      }, SYNC_DEBOUNCE_MS)
    })

    return () => {
      unsubscribe()
      if (pendingSyncTimerRef.current) {
        clearTimeout(pendingSyncTimerRef.current)
        pendingSyncTimerRef.current = null
      }
      setMarkdownSyncFlusher(null)
    }
  }, [editor, setMarkdownSyncFlusher, updateActiveContent, wbStoreApi])

  // —— readonly 投影（spike Q14：只读下程序化更新仍可行） ——
  useEffect(() => {
    editor.isEditable = !activeFileReadOnly
  }, [editor, activeFileReadOnly])

  // —— 装配缝：门面（memo 共享——装配缝与 UX 插件族共用同一实例，pane store 惰性取值） ——
  const facade = useMemo<MarkdownEditorFacade>(
    () =>
      createMarkdownEditorFacade(editor, {
        getMarkdownSource: () => wbStoreApi.getState().activeFileContent ?? ''
      }),
    [editor, wbStoreApi]
  )

  useEffect(() => {
    // 批注桥（挂接清单 §9.3）：随编辑器生命周期实例化/销毁；
    // flush 注册与点击命中委托在桥内自闭环（§9.5/§9.7），UI intent 经总线转发 AnnotationUiHost
    const bridge = createAnnotationBridge({
      editor,
      annotationStore: useAnnotationStore,
      workbenchStore: wbStoreApi,
      api: window.api.annotations,
      onIntent: emitAnnotationUiIntent
    })
    annotationBridgeRef.current = bridge
    // pane 分键绑定：wbStoreApi 对象即 pane 身份（legacy 路径为 legacy store api）
    bindActiveMarkdownKernel(wbStoreApi, editor, facade)
    // 同步桥注册：frontmatter 事件桥与 insert-reply 的 envelope 通路
    // getEnvelope 惰性解引用——文件切换重建 envelope 后桥自动指向新信封
    registerMarkdownSyncBridge({
      getEnvelope: () => syncStateRef.current?.envelope ?? null,
      getLastSyncedContent: () => lastSyncedContentRef.current,
      setLastSyncedContent: (content) => { lastSyncedContentRef.current = content }
    })
    return () => {
      bridge.dispose()
      annotationBridgeRef.current = null
      unbindActiveMarkdownKernel(wbStoreApi, editor)
      registerMarkdownSyncBridge(null)
    }
  }, [editor, wbStoreApi, facade])

  // —— 批注创建 intent 通道（§9 契约）：浮动工具栏「标注」按钮派发 cancelable DOM 事件，
  // 在 mc-bn-root 上以 capture 监听——事件不带 bubbles（对齐同仓 MC_LINK_EDIT_EVENT 契约），
  // capture 通道沿捕获路径下行必达根容器；成功创建后 preventDefault 标记已处理 ——
  useEffect(() => {
    const root = annotationAnchorRef.current
    if (!root) return
    const onIntent = (event: Event): void => {
      const id = annotationBridgeRef.current?.createAnnotationFromSelection()
      if (id) event.preventDefault()
    }
    root.addEventListener(MC_ANNOTATION_INTENT_EVENT, onIntent, true)
    return () => root.removeEventListener(MC_ANNOTATION_INTENT_EVENT, onIntent, true)
  }, [editor])

  // 稳定访问器：内联 lambda 会让宿主 effect 每渲染重订阅（同步链 250ms 写回即触发）
  const getAnnotationBridge = useCallback(() => annotationBridgeRef.current, [])

  const themedStyle = useMemo(
    () =>
      ({
        // --bn-* CSS 变量入口：DESIGN.md token 映射在此叠加（w6/主控定稿）
      }) as React.CSSProperties,
    []
  )

  return (
    <div ref={annotationAnchorRef} className="mc-bn-root relative" style={themedStyle}>
      <AnnotationUiHost getBridge={getAnnotationBridge} anchorRef={annotationAnchorRef} />
      <BlockNoteViewRaw
        editor={editor as never}
        editable={!activeFileReadOnly}
        formattingToolbar={false}
        // slash 菜单走 w7 中文化定制（MarkdownUxPluginSet 内 MarkdownSlashMenu），默认实现关闭
        slashMenu={false}
        // 侧菜单启用 BN 默认（拖拽手柄 + 加号菜单），中文文案经 zh dictionary
        sideMenu={true}
        linkToolbar={false}
        filePanel={false}
        tableHandles={false}
        emojiPicker={false}
        comments={false}
      >
        <MarkdownUxPluginSet
          pasteContext={getPasteContext}
          anchorElem={anchorElem}
          facade={facade}
          foldAdapter={foldAdapter}
        />
      </BlockNoteViewRaw>
    </div>
  )
}
