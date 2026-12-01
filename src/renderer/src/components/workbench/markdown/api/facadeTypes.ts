/**
 * markdown 内核运行时门面 —— 公共类型契约（w6_api 交付）。
 *
 * 设计铁律：
 * - 消费方（批注/大纲/查找替换/git gutter/工具栏/划词菜单/AI 插入/frontmatter/源码模式）
 *   只允许 import 本文件与 `MarkdownEditorFacade` 接口；type 层面接触不到
 *   BlockNote/ProseMirror/TipTap 的任何类型——下次再换内核时消费方零改动。
 * - 块 key 用 string（binding key 语义，见 BlockCursor）；位置用自定义坐标。
 * - IR 类型（IrInline/IrBlock）属于项目自研中间表示层，天然内核无关，
 *   门面签名可以直接引用（core/irTypes.ts 不依赖任何编辑器）。
 */

import type { IrInline } from '../core/irTypes'

// —————————————————————————————— 块标识与结构 ——————————————————————————————

/**
 * 块语义类型。markdown 内核已知的块映射为 IR 语义名；
 * 非 markdown 内核块（pendingInsert/pendingBar 等）保留原 spec 键名。
 * `(string & NonNullable<unknown>)` 允许未来扩展块类型通过编译而不失类型提示。
 */
export type MarkdownBlockKind =
  | 'paragraph'
  | 'heading'
  | 'quote'
  | 'callout'
  | 'codeBlock'
  | 'listItem'
  | 'table'
  | 'image'
  | 'equationBlock'
  | 'footnoteDef'
  | 'hr'
  | 'htmlTable'
  | 'pendingInsert'
  | 'pendingBar'
  | (string & NonNullable<unknown>)

export type FacadeListType = 'bullet' | 'ordered' | 'check'

/**
 * 块游标：编辑器内定位到「块内可见文本坐标系」的一个点。
 * - blockKey：顶层块为 fidelity 绑定 key（与 assemble/diff 链同一命名空间；
 *   重复 id 按出现次序的 `#n` 后缀规则一致）；嵌套块为 `父key>子id` 路径形式。
 * - textOffset：块内可见文本偏移（见 getVisibleText 的坐标系定义）。
 */
export interface BlockCursor {
  blockKey: string
  textOffset: number
}

/** 编辑器内的文本区间（可见文本坐标系，跨块时 anchor/focus 可属不同块） */
export interface TextRange {
  anchor: BlockCursor
  focus: BlockCursor
}

/** 结构遍历返回的块信息 */
export interface FacadeBlockInfo {
  /** binding key（顶层）或路径 key（嵌套），见 BlockCursor */
  key: string
  /** 编辑器原生块 id（可能出现重复——复制粘贴场景；仅调试/诊断用，勿作身份依据） */
  nativeId: string
  kind: MarkdownBlockKind
  /** 嵌套深度：顶层为 0，每深一层 +1 */
  depth: number
  /** 父块 key（顶层块为 null） */
  parentKey: string | null
  /** 块内可见文本（坐标系定义见 getVisibleText；不递归嵌套子块） */
  textHint: string
  /** 可见文本长度（textHint.length 的便捷冗余） */
  textLength: number
  /** heading 专用：标题级别 1-6 */
  level?: number
  /** listItem 专用 */
  listType?: FacadeListType
  checked?: boolean
  /** codeBlock 专用 */
  language?: string
  /** 块在顶层序列中的序号（嵌套块为 -1；git gutter 对齐用） */
  topLevelIndex: number
}

/** 大纲条目（WorkbenchMinimalToc 消费形态） */
export interface FacadeHeadingItem {
  key: string
  level: number
  text: string
  /** 在 walkBlocks 全文档 DFS 序列中的序号（折叠范围推导用） */
  walkIndex: number
  depth: number
}

// —————————————————————————————— 选区 ——————————————————————————————

/** 选区快照 */
export interface FacadeSelection {
  /** 是否坍缩为光标 */
  empty: boolean
  anchor: BlockCursor
  focus: BlockCursor
  /** 选区可见文本（跨块以 \n 连接；坐标系与 getVisibleText 一致） */
  text: string
  /** 选区覆盖到的块 key（文档序，去重；跨块选择时多于一个） */
  blockKeys: string[]
}

// —————————————————————————————— 格式化 ——————————————————————————————

/** 行内格式标记。code 特殊：inlineCode 是原子 inline 而非 style mark（架构裁定） */
export type InlineFormatMark = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'code'

/** 工具栏回显态：选区/光标处的行内格式状态 */
export interface InlineFormatState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  highlight: boolean
  /** 光标紧贴或选区覆盖 inlineCode 原子时为 true（atom 语义，非 mark） */
  code: boolean
}

/** 块类型信息（工具栏块类型回显） */
export interface FacadeBlockTypeInfo {
  kind: MarkdownBlockKind
  level?: number
  listType?: FacadeListType
  textAlignment?: 'left' | 'center' | 'right' | 'justify'
}

/** 块类型转换目标（WorkbenchToolbar 下拉消费形态） */
export type BlockTypeConversion =
  | { kind: 'paragraph' }
  | { kind: 'heading'; level: number }
  | { kind: 'quote' }
  | { kind: 'callout' }
  | { kind: 'codeBlock' }
  | { kind: 'listItem'; listType: FacadeListType }

// —————————————————————————————— 块插入 ——————————————————————————————

/** 工具栏/菜单插入块的描述（门面自有形态，不暴露内核块 JSON） */
export type FacadeInsertableBlock =
  | { kind: 'table'; rows: number; cols: number }
  | { kind: 'hr' }
  | { kind: 'image'; src: string; alt: string; title?: string; attrs?: string }
  | { kind: 'equationBlock'; latex?: string }
  | { kind: 'footnoteDef'; footnoteId: string }
  | { kind: 'paragraph'; text?: string }

// —————————————————————————————— 全文可见文本坐标系 ——————————————————————————————

/**
 * 全文可见文本（批注锚点的坐标系基础，见 workbench-annotation-anchor-lifecycle-design §6.1）。
 * 定义：按文档 DFS 序连接所有块的可见文本，块间以单个 `\n` 分隔。
 * 块内规则：文本照录；lineBreak/hardBreak 记一个 `\n`；inlineCode 记其原文；
 * mcLink/sup/sub 递归其内部文本；footnoteRef/wikiLink/citation/comment/inlineEquation
 * 等零宽原子不贡献任何字符（与 Lexical 时代装饰/原子节点非文本的口径一致）。
 */
export interface VisibleTextMap {
  /** 全文可见文本 */
  text: string
  /** 每块的可见文本在全文中的起始偏移（与 walkBlocks DFS 序平行） */
  blocks: { key: string; start: number; length: number }[]
}

/**
 * 块内「可见文本偏移 ↔ PM 位置」映射单元（diff 词级投影等消费方）。
 * 每个单元对应一段连续可见文本（普通文本或 lineBreak/hardBreak 贡献的单个 `\n`）：
 * - PM 位置域为 [posStart, posEnd]（文本叶子无 +1；换行原子叶子占 1 个位置）；
 * - visibleStart 为该单元首字符在块内可见文本中的偏移；
 * - 零宽原子（footnoteRef/wikiLink/citation/comment/inlineEquation）不贡献单元。
 * 线性换算规则：pos = posStart + (visibleOffset - visibleStart)，与 w6_api 实证
 * 的选区坐标系规则一致；单元表只读快照，编辑后需重新获取。
 */
export interface BlockPosUnit {
  text: string
  posStart: number
  posEnd: number
  visibleStart: number
}

/**
 * 块在 PM 文档中的几何位置（只读快照；diff decoration 投影、幽灵块锚定等消费方）。
 * - containerPos/blockSize 覆盖完整 blockContainer；
 * - contentPos/contentSize 覆盖内容节点本体（无内容节点时为 -1/0）；
 * - 嵌套子块位于 blockGroup 内，不包含在内容节点尺寸中。
 */
export interface BlockGeometry {
  containerPos: number
  blockSize: number
  contentPos: number
  contentSize: number
}

// —————————————————————————————— markdown 偏移映射 ——————————————————————————————

/**
 * markdown 偏移 ↔ 编辑器坐标 的映射表（一次性快照，编辑后需重建）。
 * 坐标系：markdown 偏移针对**完整文件内容**（含 frontmatter，
 * 即 store.activeFileContent 口径）；frontmatter 与语法间隙区的偏移按
 * 「就近归入」规则映射（见 markdownOffsetMap.ts 实现注释）。
 */
export interface MarkdownOffsetMap {
  /** markdown 偏移 → 编辑器游标；无法定位（空文档）时返回 null */
  cursorAtOffset(mdOffset: number): BlockCursor | null
  /** 编辑器游标 → markdown 偏移（尽力而为；不可映射时返回 null） */
  offsetAtCursor(cursor: BlockCursor): number | null
  /** 每个含文本块的 markdown 覆盖区间（body 内，git gutter 对齐用；按文档序） */
  blockSpans: { key: string; mdStart: number; mdEnd: number }[]
}

// —————————————————————————————— 位置映射占位（批注 Decoration 专项预留） ——————————————————————————————

/**
 * 位置映射能力（占位类型——批注 Decoration 投影专项的设计落点）。
 * 语义草案：编辑发生后，既有文档位置需要随编辑映射（position mapping 同款机制）；
 * 门面将暴露「注册区间 → 随编辑自动迁移 → 查询当前位置」的能力，
 * 批注的 inline decoration 投影建立在其上。本波次只冻结类型名与方向，不实现。
 */
export interface PositionMapping {
  /** 注册一个需要随编辑迁移的区间，返回句柄 */
  track(range: TextRange): PositionHandle
  /** 释放句柄 */
  release(handle: PositionHandle): void
}

/** 被跟踪区间的当前快照（占位） */
export interface PositionHandle {
  readonly id: string
  /** 当前映射后的区间；区间文本被完全删除时为 null */
  current(): TextRange | null
}

// —————————————————————————————— 链接 ——————————————————————————————

/** 光标/选区处的链接状态（浮动工具栏/链接编辑器消费形态） */
export interface FacadeLinkState {
  url: string
  title?: string
  /** 链接文本在块内的可见文本区间 */
  range: TextRange
  text: string
}

// —————————————————————————————— 事件 ——————————————————————————————

export type UnsubscribeFn = () => void

export type { IrInline }
