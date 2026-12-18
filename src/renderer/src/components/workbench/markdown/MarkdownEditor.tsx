/**
 * MarkdownEditor —— markdown 富文本内核（BlockNote/TipTap）装配骨架。
 *
 * 装配内容：
 * - useCreateBlockNote + markdown schema
 * - 载入链：extractMarkdownEnvelope → parseMarkdownToIr → irBlocksToBnJson → 替换文档
 * - 同步链：onChange → diff → markDirty → 250ms 防抖 flush → assemble → joinEnvelope
 *   → updateActiveContent
 * - 外部内容变化（activeFileContent 被外部重载 / 源码模式切回）→ 重建 fidelity 会话 + 替换文档
 * - readonly 投影：activeFileReadOnly → editor.isEditable（程序化更新仍可行）
 * - zh locale + dictionary 浅合并；--bn-* CSS 变量入口（.mc-bn-root）
 * - 挂接：pasteHandler 粘贴链 / 代码高亮 _tiptapOptions / sideMenu / MarkdownUxPluginSet /
 *   门面挂载装配缝（getActiveMarkdownBnEditor / getActiveMarkdownEditorFacade）
 *
 * 组件按「无 props、内部全走 store」设计，外壳直接挂载即可。
 */

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useCreateBlockNote } from '@blocknote/react'
import { BlockNoteViewRaw } from '@blocknote/react'
import { BlockNoteEditor, BlockNoteSchema, blockToNode, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { zh } from '@blocknote/core/locales'
import {
  MarkdownUxPluginSet,
  MarkdownSideMenuController,
  MarkdownSideMenuAiWiringProvider,
  headingPathForBlock,
  createMarkdownPasteHandler,
  footnoteStatusExtension,
  markdownCodeHighlightExtension,
  markdownHeadingFoldExtension,
  markdownInputRulesExtension,
  markdownSelectionHighlightExtension,
  markdownLinkGuardExtension,
  MC_ANNOTATION_INTENT_EVENT,
  type HeadingFoldAdapterInternal,
  type MarkdownSideMenuAiWiring,
  type PasteHostContext
} from './plugins'
import {
  createMarkdownEditorFacade,
  type MarkdownEditorFacade
} from './api/editorFacade'
import { extractMarkdownEnvelope, joinMarkdownEnvelope, type MarkdownEnvelope } from './core/envelope'
import { installDropForwardBlocker } from './blockDragState'
import { filterPendingInsertBlocks } from './plugins/insertReplyLogic'
import { registerMarkdownSyncBridge, unregisterMarkdownSyncBridge, type MarkdownSyncBridge } from './plugins/insertReply'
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
import { codeBlockReactSpec } from './nodes/codeBlock'
import {
  registerWikiLinkEditorPaneApi,
  refreshWikiLinkChips,
  unregisterWikiLinkEditorPaneApi
} from './nodes/wikiLinkRuntime'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  useFilePaneId,
  useWorkbenchPaneStoreApi,
  useSurfaceActive,
  resolveRealPaneApi
} from '../../../store/workbenchPaneContext'
import { useAnnotationStore } from '../../../store/annotationStore'
import { WORKBENCH_AI_SELECTION_ACTIONS } from '../WorkbenchSelectionMenu'
import { freeCompanionHost } from '../../free-workbench/companion/freeCompanionHost'
import { sendSelectionToWorkbenchAgent } from '../agentSelection'
import type { CompanionMode } from '../shared/companion'
import type { WorkbenchAiAction } from '../../../store/workbenchStore'
import { useAppearanceStore } from '../../../store/appearanceStore'
import { resolveReaderTheme } from '../../../../../shared/utils/readerTheme'
import {
  AnnotationUiHost,
  createAnnotationBridge,
  createAnnotationExtension,
  emitAnnotationUiIntent,
  type AnnotationBridge
} from './annotations'
import { createDiffProjectionExtension } from './diff/diffProjectionDecorations'
import './annotations/annotations.css'
import './diff/diffProjection.css'
import './bnTheme.css'

const SYNC_DEBOUNCE_MS = 250

/**
 * React 18 对 BN 内部的 inert={boolean}（React 19 语义）逐字报 console.error 噪音。
 * BN 0.57 声明兼容 ^18 peer，却在 SourceBlockWithPreview 直接写 boolean inert——
 * 库内问题，业务侧不可改库。dev 下按文案精确过滤这一条（两条 inert 布尔值的固定句式），
 * 不误伤其他 unknown-prop / validateProperty 警告；生产构建 React 本就静默。
 * 功能层面：React 18 对 unknown attr 的最终写入语义与 React 19 boolean inert 一致
 * （true → inert=""，false → 移除），只有警告是纯噪音。
 */
if (import.meta.env.DEV) {
  const INERT_WARNING = /non-boolean attribute `inert`/
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && INERT_WARNING.test(args[0])) return
    originalConsoleError.apply(console, args)
  }
}

/**
 * 生产 schema：契约命名表用 markdown/nodes/ 的 React 实现，
 * 适配层扩展件（mcLink/inlineCode/列表 override/codeBlock override/highlight）
 * 与 harness 共用同一份 vanilla 定义——渲染层无状态，文档 JSON 形态两侧一致。
 * codeBlock 例外：生产以 nodes/codeBlock 的 React frame spec（header + 折叠 + 复制）
 * 覆盖 vanilla stub 渲染——propSchema 两侧逐键一致，仅渲染层替换。
 * spec 定义无运行时状态，跨编辑器实例共享安全（单例）。
 */
const markdownBnSchema = (() => {
  const ext = createMarkdownBnExtensions()
  return BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      ...createCustomBlockSpecs(),
      ...ext.blockOverrides,
      codeBlock: codeBlockReactSpec()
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

/**
 * zh locale 浅合并入口：项目文案覆盖在此追加键。
 *
 * placeholders 覆盖语义：
 * - default 及块级类型占位全部置空串——编辑器不提供「空块输入提示」，
 *   BN 的逐块提示（输入文本…/标题/列表）会破坏复刻观感；
 * - emptyDocument 置空串：空文档占位文案由 bnTheme.css 的 ::after 规则统一承载，
 *   避免与 BN 注入的 runtime CSS 规则级联冲突（default 规则同特异性后写会盖掉
 *   emptyDocument，css 层以更高特异性兜底，聚焦时提示仍在）；
 * - 置空而非删键：JSON.stringify(undefined) 会让 BN 的 insertRule 静默失败，
 *   空串渲染为空 ::after 视觉无副作用。
 */
const markdownDictionary = {
  ...zh,
  placeholders: {
    ...zh.placeholders,
    default: '',
    heading: '',
    toggleListItem: '',
    bulletListItem: '',
    numberedListItem: '',
    checkListItem: '',
    emptyDocument: ''
  }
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

/** PM 视图的最小访问面（tiptap 内部 editorView 的弱类型投影） */
interface MarkdownPmView {
  dom?: HTMLElement
}

/**
 * 实时 PM 视图的防御性读取。
 * 禁止走 tiptap 的 view/prosemirrorView 访问器——编辑器未挂载或已卸载时，
 * 访问器返回的 Proxy 对任意属性读取（dom/state）都直接抛错
 * （[tiptap error]: The editor view is not available，2026-12-06 生产实证）。
 * tiptap 内部字段 editorView 未挂载时为 null、挂载时为真实视图，
 * 不做代理转发，可安全判空。
 */
function liveEditorView(editor: unknown): MarkdownPmView | null {
  const tiptap = (editor as { _tiptapEditor?: { editorView?: MarkdownPmView | null } })._tiptapEditor
  return tiptap?.editorView ?? null
}

/**
 * 文件切换性能（工作台切换优化 1.1）：在 tiptap unmount 销毁 PM 视图之前，
 * 先把视图根 DOM 从页面上摘下——此后 EditorView.destroy() 的所有装饰撤销、
 * 属性移除都发生在脱离文档的节点上，不再触发整篇文档级样式失效与排版。
 *
 * 为什么不用 useLayoutEffect 清理：PM 视图的销毁发生在 BN 的 ref 回调
 * （unmount）里，ref 卸载在 React commit 的 mutation 阶段，而
 * useLayoutEffect 的清理在之后的 layout 阶段——清理跑到销毁后面，
 * 摘 DOM 永远来不及（此时读取 prosemirrorView 还会因未挂载直接抛错，
 * 2026-12-06 生产实证）。唯一稳定的拦截点是 unmount 本身。
 * WeakSet 幂等：同一实例只包一次（含 StrictMode 双渲染）。
 */
const unmountWrappedEditors = new WeakSet<object>()
function wrapEditorUnmountDetach(editor: unknown): void {
  if (unmountWrappedEditors.has(editor as object)) return
  unmountWrappedEditors.add(editor as object)
  const tiptap = (editor as {
    _tiptapEditor?: {
      unmount?: () => void
      editorView?: MarkdownPmView | null
    }
  })._tiptapEditor
  if (!tiptap?.unmount) return
  // BlockNote 以 {mount: el} 形态挂载：PM 视图的 dom 就是宿主 div 本身，
  // 且该 div 是 React 管理的节点（ref 回调的载体），编辑器换实例时 React
  // 复用它（ref 卸载旧视图 → 同元素上 ref 挂载新视图）。因此摘下只能是
  // 一次同步借出：destroy 在脱离文档的节点上完成后，同一调用栈内立刻
  // 插回原父节点原位——React 的 DOM 记账自始至终无感知。
  // （跨实例归还方案 2026-12-06 实证失败：文件切换时 unmount 属于旧编辑器
  // 实例、mount 属于新实例，闭包寄存的宿主永远不会被归还，编辑器永久消失。
  // 整树卸载路径下宿主父链本身也在同一 commit 消失，放回的废壳随父链一起
  // 被 React 删除或成为垃圾，两种去向都安全。）
  const originalUnmount = tiptap.unmount.bind(tiptap)
  tiptap.unmount = function unmountWithDetach(this: unknown): void {
    const view = tiptap.editorView
    const dom = view?.dom
    const parent = dom?.parentNode ?? null
    const nextSibling = dom?.nextSibling ?? null
    if (dom && parent) parent.removeChild(dom)
    try {
      originalUnmount()
    } finally {
      // destroy 抛错也必须归还宿主：宿主是 React 记账的节点，
      // 永久缺失会让该位置后续渲染全部落空（验收返修）
      if (dom && parent && dom.parentNode === null && parent.isConnected) {
        parent.insertBefore(dom, nextSibling)
      }
    }
  }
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
  findOpen?: boolean
  /** 浮动锚元素（article 容器）：浮动工具栏/表格菜单/折叠按钮的定位参照与 portal 锚 */
  anchorElem?: HTMLElement | null
  /** 标题折叠适配器（per-pane 实例，外壳创建并与 MinimalToc 共享） */
  foldAdapter?: HeadingFoldAdapterInternal
}

export default function MarkdownEditor({ anchorElem = null, foldAdapter, findOpen = false }: MarkdownEditorProps = {}): React.JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  // 标签保活（文件切换性能优化 2.4）：本编辑器可能处于隐藏保活视图中——
  // 隐藏时门控 store 冻结、订阅静默，编辑器文档与撤销栈原样保留；
  // 但「全 pane 只能有一个」的注册（sync flusher/同步桥/真实键内核）只归活动视图持有。
  const surfaceActive = useSurfaceActive()
  const syncForFindRef = useRef(false)
  syncForFindRef.current = surfaceActive && findOpen
  const realStoreApi = useMemo(() => resolveRealPaneApi(wbStoreApi), [wbStoreApi])
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileContent = useWorkbenchStore((s) => s.activeFileContent)
  const updateActiveContent = useWorkbenchStore((s) => s.updateActiveContent)
  const setMarkdownSyncFlusher = useWorkbenchStore((s) => s.setMarkdownSyncFlusher)
  const editorMode = useWorkbenchStore((s) => s.editorMode)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  // 画布主题经统一解析后交给 BlockNote；auto 随应用，sepia/green/显式纸白保持 light。
  // 编辑区本体配色由 bnTheme.css 按阅读作用域接管。
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)
  const readerTheme = resolveReaderTheme(markdownBackgroundTheme, appTheme)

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

  // —— 块操作菜单 AI 功能区接线（对齐划词右键菜单 WORKBENCH_AI_SELECTION_ACTIONS，输入为整块内容） ——
  // legacy 工作台：askAi 注入侧边 AI 输入框（仅写草稿不自动发送）；
  // 导图走 pendingMindmapSelection+右侧栏（生成动作仍由用户确认）；
  // 自由工作台文件面板：与选区菜单同一契约——伴读注入菜单选目标（绝不自动发送），
  // 注入文本预套用与 legacy askAi 一致的提问模板；无导图表面故隐藏「生成思维导图」。
  // 伴读菜单渲染在本层（编辑器组件常驻）而非侧菜单——侧菜单随悬停隐藏卸载不影响其存活。
  const filePaneId = useFilePaneId()

  // 文件切换即重建编辑器（history 自然清空，无需显式清空命令）
  const editor = useCreateBlockNote(
    {
      schema: markdownBnSchema,
      dictionary: markdownDictionary as never,
      animations: false,
      defaultStyles: true,
      // 侧菜单悬停感应带：fold 箭头在编辑器内容左缘外 gutter（article 的 px-[84px] 内），
      // 默认 hoverMargin 0 时指针一离开编辑器盒（哪怕去点同一行的折叠箭头）菜单即隐。
      // 64px 覆盖 gutter 全宽——箭头/chip 悬停意图链路上菜单保持附着于原块。
      sideMenu: { hoverMargin: 64 } as never,
      // 粘贴链：修正案 §8.4 单函数内顺序分支（图片 > $$公式 > 脚注/引文/注释 > 裸链 > 默认管线兜底）
      pasteHandler: pasteHandler as never,
      // 输入规则接线：BN 原生块级输入规则与项目规则语义不符且干扰接管链——
      // heading/quote 的键入转换已被全字符接管屏蔽（残差=无尾随空格），
      // 但 ENTER 穿透实证存在（`###`+ENTER 被 BN 转为标题、```+ENTER 块分裂为空）；
      // divider 的 `---` 键入即时转换抢占项目规则的 ENTER 语义。三者经 disableExtensions
      // 整体禁用（连带 keyboardShortcuts 移除——Mod-Alt 标题系/Mod-Shift 列表系在原
      // 上游本来就不存在，无损）。列表三件套/codeBlock 的输入规则已随 spec override
      // 消失；mark 级原生规则（bold/italic/strike/code）经实证不注册（tiptap 注册表
      // 与块级不同源），无需处理。
      // 禁用 BlockNote 内置 link 扩展：行内链接已统一由 mcLink 承载，禁用内置 link 可消除
      // 原生 Tiptap link mark 的 autolink 误标（如把链接内域名再标成空 href 嵌套链接）、
      // 粘贴规则冲突及左键直接 window.open 调系统浏览器的默认 clickHandler；外部 <a href>
      // 由 mcLink 的 parseMcLinkHTML 直接接管。
      disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts', 'link'] as never,
      // UX 插件族的 PM 通道：代码块 Prism 高亮 decoration。
      // 批注 createAnnotationPmPlugin() 的 tiptap 扩展包装在同一数组追加。
      _tiptapOptions: {
        // 代码高亮 + 脚注状态投影均为 Decoration 通道（冻结修复实证结论：
        // 编辑器内 DOM 的视图态投影必须走 PM 自身渲染，禁止 update/onChange 链路 setAttribute）
        // F-1：标题折叠投影同通道（headingFoldPmPlugin——meta 投影 + docChanged 重建）
        extensions: [
          markdownCodeHighlightExtension,
          footnoteStatusExtension,
          markdownInputRulesExtension,
          markdownHeadingFoldExtension,
          markdownSelectionHighlightExtension,
          markdownLinkGuardExtension,
          createAnnotationExtension(),
          createDiffProjectionExtension()
        ]
      } as never
    } as never,
    [activeFilePath]
  ) as unknown as BlockNoteEditor

  // —— 文件切换性能（工作台切换优化 1.1）：包装 unmount，销毁视图前先摘 DOM。
  // 编辑器实例创建后立即包装（不依赖 effect 时序），保证首次 unmount 即生效。
  useMemo(() => {
    wrapEditorUnmountDetach(editor)
  }, [editor])

  // —— wikiLink 原生渲染的解析上下文注册（editor → pane store api WeakMap，
  // schema 单例拿不到 React Context，render/树刷新经此惰性取值）。
  // 必须在编辑器创建后的同一渲染同步注册：PM 视图在 commit 阶段挂载，
  // 节点 render 早于所有被动 effect——若放到 effect 里注册，首个视图的
  // 全部双链都按「未注册=缺失」渲染，且文件树不再变化时装饰不会重建，
  // 缺失态就此焊死（2026-12-06 生产实证）。反注册仍在被动 effect 清理中，
  // 覆盖编辑器销毁/换绑时点；下方配套 effect setup 会幂等补注册并补刷
  // chip（React 18 StrictMode 会模拟一次 cleanup→remount，仅靠 useMemo
  // 会在模拟卸载后永久失联）。
  useMemo(() => {
    registerWikiLinkEditorPaneApi(editor, wbStoreApi)
  }, [editor, wbStoreApi])

  // AI 接线在编辑器创建之后（导图 headingPath 推导需要 editor.document）。
  // 条目两态同表（对齐划词右键菜单），仅自由工作台隐藏「生成思维导图」（无导图表面）。
  // 伴读动作 → 注入模式：ask 走 raw 引用形态（草稿由用户在面板内补问句），
  // explain/polish/summarize 各有模板；其他（含未来扩展）回落 raw。
  const companionModeOf = (action: string): CompanionMode =>
    action === 'explain' || action === 'polish' || action === 'summarize' ? action : 'raw'
  const sideMenuAiWiring = useMemo<MarkdownSideMenuAiWiring>(
    () => ({
      entries: filePaneId
        ? WORKBENCH_AI_SELECTION_ACTIONS.filter((item) => item.action !== 'mindmap')
        : WORKBENCH_AI_SELECTION_ACTIONS,
      onSelect: (action, text, anchorRect, blockId) => {
        if (filePaneId) return
        const state = wbStoreApi.getState()
        if (action === 'mindmap') {
          const headingPath = blockId ? headingPathForBlock(editor.document as never, blockId) : []
          state.setPendingMindmapSelection({ text, headingPath })
          state.routeKbPanel('mindmap')
          return
        }
        if (action === 'send_to_agent') sendSelectionToWorkbenchAgent(text)
        else state.askAi(text, action as WorkbenchAiAction)
      },
      // 自由工作台伴读注入接线（与选区右键菜单同一契约：只注入输入框/草稿，绝不自动发送）。
      // 目标选择内嵌块菜单二级菜单——≥2 目标时 hover AI 行展开；单/零目标点击直接执行
      // （零目标=新建 AI 面板并注入）。文本模板统一走 formatCompanionQuote（含 polish 扩展），
      // 不得在装配层预包装——injectIntoPane 内部会再套一次，预包装会双重引号。
      companion: filePaneId
        ? {
            getTargets: () => freeCompanionHost.getTargets(),
            resolveAction: (action, text) => {
              if (action === 'send_to_agent') return freeCompanionHost.sendToAgent(text).success
              const mode = companionModeOf(action)
              const targets = freeCompanionHost.getTargets()
              if (targets.length >= 2) return false
              return freeCompanionHost.runQuickAction(text, mode) !== 'ambiguous'
            },
            injectTo: (paneId, action, text) => {
              if (action === 'send_to_agent') {
                void freeCompanionHost.injectIntoPane(paneId, text, 'raw').then((result) => {
                  if (!result.success) console.warn('[block-menu-ai] Agent 注入失败:', result.error)
                })
                return
              }
              void freeCompanionHost.injectIntoPane(paneId, text, companionModeOf(action)).then((result) => {
                if (!result.success) console.warn('[block-menu-ai] 注入失败:', result.error)
              })
            },
            hoverPane: (paneId) => freeCompanionHost.setHoveredPane(paneId),
            fillUnified: (action, text) => {
              freeCompanionHost.injectIntoUnifiedBar(text, companionModeOf(action))
            }
          }
        : undefined
    }),
    [filePaneId, wbStoreApi, editor]
  )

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

    // 切回性能分段计时（保活优化阶段二）
    const perfBag = (window as unknown as { __perfMarks?: Array<{ name: string; t: number }> })
    if (!perfBag.__perfMarks) perfBag.__perfMarks = []
    const perfMark = (name: string): void => {
      perfBag.__perfMarks!.push({ name, t: Math.round(performance.now() * 10) / 10 })
      if (perfBag.__perfMarks!.length > 400) perfBag.__perfMarks!.splice(0, perfBag.__perfMarks!.length - 400)
    }
    perfMark(`wb:mdload:check:${isNewFile ? 'new' : isReturningToWysiwyg ? 'reload' : 'skip'}:${activeFilePath}`)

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

    // 正文首帧先完成编辑器提交，再让批注/目录等附加消费方开始工作，
    // 避免它们与大文档的首次布局落在同一帧。
    const importedTimer = window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('workbench:markdown-imported', {
          detail: { workspaceRoot: wbStoreApi.getState().workspacePath, relativePath: activeFilePath }
        })
      )
    }, 0)
    return () => window.clearTimeout(importedTimer)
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

    // flusher 是真实 store 的单槽：只有活动视图允许注册。
    // 隐藏时不得触碰——保活切换的 effect 次序不稳定，无保护的注销/注册
    // 会串掉当前活动文件的槽位。写读一律走 realApi（门控冻结态的读是旧快照）。
    if (surfaceActive) {
      setMarkdownSyncFlusher(flushSync)
    }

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

      // 查找与定位共用当前 Markdown 快照，查找打开时逐次同步编辑。
      if (syncForFindRef.current) {
        flushSync()
        return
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
      // 身份守卫注销：槽位已被当前活动视图接管时不得清空
      if (realStoreApi.getState().markdownSyncFlusher === flushSync) {
        setMarkdownSyncFlusher(null)
      }
    }
  }, [editor, setMarkdownSyncFlusher, updateActiveContent, wbStoreApi, surfaceActive, realStoreApi])

  // —— readonly 投影（只读下程序化更新仍可行） ——
  useEffect(() => {
    editor.isEditable = !activeFileReadOnly
  }, [editor, activeFileReadOnly])

  // —— BN dragEvents 合成转发拦截（w-dragdrop）：拖到编辑器外目标（AI/Agent
  // 输入框、统一发送栏等）时，BN 会把 drop 合成重派回编辑器造成文末复制污染
  // 并吞掉原生文本插入；拦截器按编辑器实例随生命周期挂摘（实现见 blockDragState）。
  useEffect(() => {
    const dom = liveEditorView(editor)?.dom
    if (!dom) return
    return installDropForwardBlocker(dom)
  }, [editor])

  // —— 装配缝：门面（memo 共享——装配缝与 UX 插件族共用同一实例，pane store 惰性取值） ——
  const facade = useMemo<MarkdownEditorFacade>(
    () =>
      createMarkdownEditorFacade(editor, {
        getMarkdownSource: () => wbStoreApi.getState().activeFileContent ?? ''
      }),
    [editor, wbStoreApi]
  )

  useEffect(() => {
    // 幂等补注册 + 首挂兜底刷新：StrictMode 下 cleanup 会先反注册一次，
    // setup 必须对称重注册，并扫描已挂 DOM 补救窗口期内渲染的双链 chip。
    registerWikiLinkEditorPaneApi(editor, wbStoreApi)
    const view = liveEditorView(editor)
    if (view?.dom?.isConnected) {
      refreshWikiLinkChips(editor, view.dom)
    }
    // 内核注册第一层：门控 store 键始终绑定（视图内消费方——工具栏/目录/旁注/
    // gutter/划词菜单/diff 投影——经 Context 拿门控键，始终看到自己这份编辑器）。
    // 批注桥成员按活动状态并入快照（激活期桥创建后重绑一次，见下方 effect）。
    bindActiveMarkdownKernel(wbStoreApi, editor, facade, annotationBridgeRef.current ?? undefined)
    return () => {
      unbindActiveMarkdownKernel(wbStoreApi, editor)
      unregisterWikiLinkEditorPaneApi(editor, wbStoreApi)
    }
  }, [editor, wbStoreApi, facade])

  // —— 活动态专属注册（保活 2.4）：以下三件「全 pane 只能有一个」——
  //   1. 批注桥：隐藏时整体销毁（不参与 flushDocumentAnnotations、不响应批注 UI/IPC 事件），
  //      激活时重建（重新加载本文件批注并投影；隐藏期磁盘变化由重建自然对齐）；
  //   2. 同步桥：frontmatter 事件桥与 insert-reply 的 envelope 通路；
  //   3. 内核注册第二层：真实 store 键——视图外消费方（Agent 侧栏/快照撤销/插入回复）
  //      只会看到当前文件的内核。
  // workbenchStore 依赖注入用 realApi：桥只在活动期存活，真实状态与门控透传一致，
  // 且 flush 注册的读判不会被门控冻结快照误导。
  useEffect(() => {
    if (!surfaceActive) return
    // 切回性能分段计时（保活优化阶段二）
    const perfBag = (window as unknown as { __perfMarks?: Array<{ name: string; t: number }> })
    if (!perfBag.__perfMarks) perfBag.__perfMarks = []
    perfBag.__perfMarks.push({ name: `wb:activate:start:${activeFilePath}`, t: Math.round(performance.now() * 10) / 10 })
    if (perfBag.__perfMarks.length > 400) perfBag.__perfMarks.splice(0, perfBag.__perfMarks.length - 400)
    // 批注桥（挂接清单 §9.3）：随编辑器激活态实例化/销毁；
    // flush 注册与点击命中委托在桥内自闭环（§9.5/§9.7），UI intent 经总线转发 AnnotationUiHost
    const bridge = createAnnotationBridge({
      editor,
      annotationStore: useAnnotationStore,
      workbenchStore: realStoreApi,
      api: window.api.annotations,
      onIntent: emitAnnotationUiIntent
    })
    perfBag.__perfMarks.push({ name: `wb:activate:bridge-created:${activeFilePath}`, t: Math.round(performance.now() * 10) / 10 })
    annotationBridgeRef.current = bridge
    bindActiveMarkdownKernel(wbStoreApi, editor, facade, bridge)
    bindActiveMarkdownKernel(realStoreApi, editor, facade, bridge)
    // 同步桥注册：frontmatter 事件桥与 insert-reply 的 envelope 通路
    // getEnvelope 惰性解引用——外部重载重建 envelope 后桥自动指向新信封
    const syncBridge: MarkdownSyncBridge = {
      getEnvelope: () => syncStateRef.current?.envelope ?? null,
      getLastSyncedContent: () => lastSyncedContentRef.current,
      setLastSyncedContent: (content) => { lastSyncedContentRef.current = content }
    }
    registerMarkdownSyncBridge(syncBridge)
    return () => {
      bridge.dispose()
      annotationBridgeRef.current = null
      unbindActiveMarkdownKernel(realStoreApi, editor)
      // 门控键快照回退为无桥形态（桥已销毁，快照不能继续暴露死引用）
      bindActiveMarkdownKernel(wbStoreApi, editor, facade)
      // 身份守卫注销：cleanup 次序乱时不得误清新桥槽位（与 flusher/批注 flusher 同一模式）
      unregisterMarkdownSyncBridge(syncBridge)
    }
  }, [editor, wbStoreApi, facade, realStoreApi, surfaceActive])

  // —— wikiLink 缺失态树刷新订阅：文件树变化（创建/删除/重命名/初次加载完成）
  // 时直连同步编辑器 DOM 中签名变化的 chip（装饰通道对叶子 atom 不触发重建，
  // 2026-12-06 PM 1.44 源码实证，详见 wikiLinkInline.tsx 头注）。
  // 视图 DOM 在订阅回调内惰性读取（liveEditorView）——可编辑性切换的 ref 重挂
  // 会重建视图实例，闭包一次性捕获会指向已销毁的旧视图。
  useEffect(() => {
    let prevTree = wbStoreApi.getState().fileTree
    const unsubscribe = wbStoreApi.subscribe((state) => {
      if (state.fileTree === prevTree) return
      prevTree = state.fileTree
      const view = liveEditorView(editor)
      if (!view?.dom?.isConnected) return
      refreshWikiLinkChips(editor, view.dom)
    })
    return unsubscribe
  }, [editor, wbStoreApi])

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

  return (
    <div ref={annotationAnchorRef} className="mc-bn-root relative">
      <AnnotationUiHost getBridge={getAnnotationBridge} anchorRef={annotationAnchorRef} />
      <BlockNoteViewRaw
        editor={editor as never}
        editable={!activeFileReadOnly}
        // data-color-scheme 驱动：dark 画布下 BN 原生 UI（侧菜单/拖拽把手）走深色变量，
        // 编辑区本体配色由 bnTheme.css 按 data-reader-theme/data-reader-canvas 矩阵复刻
        theme={readerTheme.mode}
        formattingToolbar={false}
        // slash 菜单走中文化定制（MarkdownUxPluginSet 内 MarkdownSlashMenu），默认实现关闭
        slashMenu={false}
        // 侧菜单：0.57 的 BN 默认 UI 依赖外部皮肤（ComponentsContext，@blocknote/mantine），
        // 未提供时此布尔开关实际无效且默认组件渲染即崩溃——项目不引皮肤包，
        // 侧菜单由 MarkdownSideMenuController 以原生 Controller + 自定义两按钮组件承载
        // （拖拽手柄 + `+` 菜单，对齐既定交互 形态）
        sideMenu={false}
        linkToolbar={false}
        filePanel={false}
        tableHandles={false}
        emojiPicker={false}
        comments={false}
      >
        <MarkdownSideMenuAiWiringProvider wiring={sideMenuAiWiring}>
          <MarkdownSideMenuController />
        </MarkdownSideMenuAiWiringProvider>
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
