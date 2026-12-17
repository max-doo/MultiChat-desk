/**
 * wikiLink 原生渲染的运行时支持（工作台切换性能优化 1.4）。
 *
 * 四个职责：
 * - editor → pane store api 的 WeakMap 注册表：schema 是跨编辑器共享的单例，
 *   vanilla render 拿不到 React Context，目标解析所需的 fileTree 按编辑器实例
 *   惰性读取所属 pane 的 store（与 pasteContext 的惰性取值同一模式）；
 * - 图标静态 HTML 缓存：文件类型图标按「图标种类」（.mindmap.md 规则 + 扩展名）
 *   用 renderToStaticMarkup 生成一次，之后每个双链节点克隆子树——
 *   不为每个双链挂载 React 根（1200 个双链的 portal 登记平方开销由此消除）；
 * - chip DOM 结构与 class 照搬 WorkbenchFileChip 的 inline 变体，保证视觉一致；
 * - 文件树变化后的 chip 直连同步：缺失/正常态与图标随目标文件增删即时刷新。
 *
 * 直连同步的设计依据（2026-12-06 PM 1.44 源码实证）：
 * 叶子 atom 的装饰 attrs 变化不会重建节点视图——iterDeco 不匹配后
 * ViewTreeUpdater.updateNextNode 走 NodeViewDesc.update 快路径
 * （sameMarkup 成立即 updateInner 原地 patch 装饰 attrs），
 * render 永不重跑，「装饰签名触发重建」的机制对叶子 atom 不成立。
 * 而叶子 atom 的 DOM 内部归节点视图私有：PM 不读其内容、
 * 视图生命周期内也不会重渲染整节点（重建必然重走 render 得到最新解析），
 * 故在节点视图 DOM 内部按解析结果直接同步是唯一正确的刷新路径，
 * 不适用「视图态投影走装饰通道」的装饰 DOM 约束（那条约束针对的是
 * PM 自己管理的文档结构 DOM，节点视图私有 DOM 本就是 render 的产出物）。
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { StoreApi, UseBoundStore } from 'zustand'
import type { WorkbenchStore } from '../../../../store/workbenchStore'
import { FileChipIcon, FileChipMissingIcon } from '../../WorkbenchFileChip'
import { resolveWikiLinkTargetFromTree, wikiLinkDefaultDisplay } from './wikiLinkResolution'

// ———————————————————————————— editor → pane store 注册表 ————————————————————————————

type LooseStoreApi = UseBoundStore<StoreApi<WorkbenchStore>>

const editorPaneApis = new WeakMap<object, LooseStoreApi>()

/** MarkdownEditor 装配期注册：编辑器实例 → 所属 pane store api */
export function registerWikiLinkEditorPaneApi(editor: object, api: LooseStoreApi): void {
  editorPaneApis.set(editor, api)
}

/** 装配期反注册（编辑器销毁/换绑时防止陈旧关联） */
export function unregisterWikiLinkEditorPaneApi(editor: object, api: LooseStoreApi): void {
  if (editorPaneApis.get(editor) === api) editorPaneApis.delete(editor)
}

/** render/插件侧的惰性取值：编辑器实例 → 当前 pane store 状态（未注册时 null） */
export function wikiLinkPaneStateOf(editor: unknown): WorkbenchStore | null {
  if (!editor || typeof editor !== 'object') return null
  return editorPaneApis.get(editor as object)?.getState() ?? null
}

// ———————————————————————————— 图标静态 HTML 缓存 ————————————————————————————

const BITMAP_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.tiff', '.tif', '.ico'
])

function iconCacheKey(name: string): string {
  if (name.toLowerCase().endsWith('.mindmap.md')) return 'kind:mindmap'
  const dot = name.lastIndexOf('.')
  const ext = dot !== -1 ? name.slice(dot).toLowerCase() : ''
  if (BITMAP_EXTENSIONS.has(ext)) return 'kind:image'
  if (ext === '.svg') return 'kind:svg'
  return `ext:${ext}`
}

const iconHtmlCache = new Map<string, string>()
let missingIconHtml: string | null = null

/**
 * 目标文件类型图标的静态 HTML 片段（可 innerHTML 克隆）。
 * 图标种类只由文件名/扩展名决定（FileChipIcon 的分支语义），与路径无关。
 */
export function wikiLinkIconHtml(name: string): string {
  const key = iconCacheKey(name)
  const cached = iconHtmlCache.get(key)
  if (cached) return cached
  const html = renderToStaticMarkup(
    createElement(FileChipIcon, {
      absPath: name,
      name
    })
  )
  iconHtmlCache.set(key, html)
  return html
}

/** 缺失态的琥珀圆点图标（FileChipMissingIcon 同款） */
export function wikiLinkMissingIconHtml(): string {
  if (missingIconHtml) return missingIconHtml
  missingIconHtml = renderToStaticMarkup(createElement(FileChipMissingIcon))
  return missingIconHtml
}

// ———————————————————————————— chip DOM 构建 ————————————————————————————

// 与 WorkbenchFileChip inline 变体逐字对齐：
// 基座结构 class + 正常态/缺失态两组配色 class（hover 变体经 Tailwind 编译产物生效，
// class 以何种方式落到元素上对 CSS 命中无影响）。
// select-none：chip 是 contenteditable=false 的原子节点，选中态不允许文字级
// ::selection 碎块底色，整块底色由 plugins/selectionHighlight 的 decoration 投影。
const CHIP_BASE_CLASSES =
  'mx-0.5 inline-flex items-center gap-1 rounded px-1 -my-0.5 py-0.5 align-baseline font-normal select-none transition-colors'
const CHIP_RESOLVED_COLOR_CLASSES =
  'text-primary hover:bg-primary-fill/10 dark:text-blue-300 dark:hover:bg-primary-fill/25 reader-dark:text-blue-300 reader-dark:hover:bg-primary-fill/25 cursor-pointer'
const CHIP_MISSING_COLOR_CLASSES =
  'text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-400/15 reader-dark:text-amber-400 reader-dark:hover:bg-amber-400/15 cursor-default'

export interface WikiLinkRenderResolution {
  /** 解析到的目标相对路径；null 为缺失 */
  path: string | null
  /** 目标文件名（图标种类推导依据）；缺失时 null */
  nodeName: string | null
}

/** 按当前 pane 的 fileTree 解析目标；无 store 上下文时视为缺失（harness/未注册兜底） */
export function resolveWikiLinkForEditor(editor: unknown, target: string): WikiLinkRenderResolution {
  const state = wikiLinkPaneStateOf(editor)
  if (!state) return { path: null, nodeName: null }
  const resolution = resolveWikiLinkTargetFromTree(target, state.fileTree)
  return { path: resolution.path, nodeName: resolution.node?.name ?? null }
}

// ———————————————————————————— chip DOM 构建 ————————————————————————————

/**
 * 构建行内 chip 的 DOM（render 产物——spec 自身 render 是装饰通道之外的
 * 另一条认可视图投影通道，不涉及插件 update 链路的 DOM 改写）。
 * 结构照搬 WorkbenchFileChip inline 变体：span(chip) > 图标节点 + span(label)。
 * 配色/光标/title 按「当前解析」一次写全：解析变化时整节点经签名装饰机制重建，
 * render 重跑重新写全，不存在两态 class 叠加冲突。
 *
 * data-mc-wiresig 记录本次写全时的解析签名：文件树变化后的直连同步
 * 用它判定哪些 chip 需要重写（解析未变的 chip 零 DOM 触碰）。
 */
export function buildWikiLinkChipDom(
  target: string,
  display: string | undefined,
  resolution: WikiLinkRenderResolution
): HTMLElement {
  const chip = document.createElement('span')
  syncWikiLinkChipDom(chip, target, display, resolution)
  return chip
}

/**
 * 按解析结果把 chip DOM 一次性写全（class/图标/label/title/签名）。
 * render 与树刷新直连同步共用同一实现，杜绝两条写路径的样式漂移。
 */
export function syncWikiLinkChipDom(
  chip: HTMLElement,
  target: string,
  display: string | undefined,
  resolution: WikiLinkRenderResolution
): void {
  const missing = resolution.path === null
  chip.className = `${CHIP_BASE_CLASSES} ${missing ? CHIP_MISSING_COLOR_CLASSES : CHIP_RESOLVED_COLOR_CLASSES}`

  const iconHtml = missing
    ? wikiLinkMissingIconHtml()
    : wikiLinkIconHtml(resolution.nodeName ?? target)
  // FileChipIcon/FileChipMissingIcon 的根节点只有一个，直接提升避免多层包裹
  const iconHolder = document.createElement('span')
  iconHolder.innerHTML = iconHtml
  const iconEl = iconHolder.firstElementChild ?? null

  const labelText = display ?? wikiLinkDefaultDisplay(target)

  // 原子叶子 chip 的内部固定为 [icon, label] 两节点：整体替换子树
  // 比逐个 diff 更简单且写次数相同（PM 不观察也不读取叶子 atom 内部）。
  chip.textContent = ''
  if (iconEl) chip.appendChild(iconEl)
  const label = document.createElement('span')
  label.className = 'truncate max-w-52'
  label.textContent = labelText
  chip.appendChild(label)

  chip.title = missing ? `${target}（未找到目标文件）` : resolution.path ?? target
  chip.setAttribute('data-mc-wiresig', wikiLinkResolutionSignature(resolution))
}

/**
 * 文件树变化后的 chip 直连同步入口（装配层在 fileTree 订阅回调中调用）。
 * 扫描编辑器 DOM 中的全部 wikiLink chip，按当前 pane fileTree 重解析，
 * 签名变化的 chip 原地重写内部结构，未变化零 DOM 触碰。
 *
 * target/display 从节点 props 落点的 data 属性读回（BlockNote 的
 * addInlineContentAttributes 把 propSchema 逐键写为 data-<prop>），
 * 与 render 时解析所用的输入完全一致。
 */
export function refreshWikiLinkChips(editor: unknown, editorDom: HTMLElement): void {
  const chips = editorDom.querySelectorAll<HTMLElement>('[data-inline-content-type="wikiLink"]')
  if (chips.length === 0) return
  for (const chip of chips) {
    const target = chip.getAttribute('data-target') ?? ''
    if (!target) continue
    const display = chip.getAttribute('data-display') ?? undefined
    const resolution = resolveWikiLinkForEditor(editor, target)
    const sig = wikiLinkResolutionSignature(resolution)
    if (chip.getAttribute('data-mc-wiresig') === sig) continue
    syncWikiLinkChipDom(chip, target, display, resolution)
  }
}

/**
 * 解析签名：解析路径 + 图标种类依据的文件名。
 * 签名不变 ⇒ chip 的 class/图标/label/title 全部相同 ⇒ 零 DOM 触碰。
 */
export function wikiLinkResolutionSignature(resolution: WikiLinkRenderResolution): string {
  return resolution.path === null
    ? 'missing'
    : `${resolution.path}|${resolution.nodeName ?? ''}`
}
