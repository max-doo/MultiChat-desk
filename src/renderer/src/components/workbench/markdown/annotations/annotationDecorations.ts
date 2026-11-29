/**
 * 批注 PM 插件：position tracker + DecorationSet 事务映射引擎（纯 prosemirror-state 层）。
 *
 * 设计依据《markdown-annotation-tiptap-design》§4.2：
 * - 双轨状态：trackers 是位置真相（含坍缩态，永不因空区间删除），
 *   decorations 是视图投影（仅非空区间）；
 * - inline decoration 空区间会被 prosemirror-view 的映射逻辑丢弃（`InlineType.map`
 *   `from >= to ? null`），因此位置跟踪不能依赖 DecorationSet.map，必须自行逐端点映射；
 * - 每笔事务：先 `tr.mapping` 映射全部 tracker 端点（bias +1/-1，不含 inclusive——
 *   边界键入不扩展标注，对齐 Lexical MarkNode 边界语义），再应用 meta 动作，
 *   最后从 trackers 全量重建 DecorationSet（O(N) 数组构建，比 diff 语义严格且更便宜）；
 * - meta-only 事务无 step，prosemirror-history 不记录——投影天然不进 undo 栈，
 *   不需要 Lexical 时代的 HISTORIC_TAG 纪律性防护。
 *
 * undo 正确性：undo 重放 inverted step，照常走 tr.mapping——对 tracker 而言 undo
 * 与正向编辑无任何区别；全删后 undo 的重插入恰在坍缩点，端点逆映射自动复活。
 */

import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Extension } from '@tiptap/core'

// —————————————————————————————— 类型 ——————————————————————————————

/** 单条批注的位置跟踪器（PM 位置域 [from, to)） */
export interface AnnotationTracker {
  from: number
  to: number
  /** from >= to：区间文字被完全删除，端点坍缩；tracker 仍占位等待逆映射复活或重解析裁决 */
  empty: boolean
}

export interface AnnotationPluginState {
  /** id → 位置跟踪器 */
  trackers: ReadonlyMap<string, AnnotationTracker>
  /** 视图投影（只含非空 tracker；交叠检测已写入 attrs） */
  decorations: DecorationSet
  /** 状态代数（bridge 侧增量比对用） */
  generation: number
}

export type AnnotationPluginAction =
  | { type: 'upsert'; id: string; fromPos: number; toPos: number }
  | { type: 'remove'; id: string }
  | { type: 'reset'; entries: Array<{ id: string; fromPos: number; toPos: number }> }

/** meta 键：tr.setMeta(ANNOTATION_META_KEY, action | action[]) */
export const ANNOTATION_META_KEY = 'mcAnnotationProjection'

export const annotationPluginKey = new PluginKey<AnnotationPluginState>('mcAnnotation')

// —————————————————————————————— Decoration 构建 ——————————————————————————————

/** decoration spec 通过 attrs 携带 id；渲染层凭此命中/测量 */
export const ANNOTATION_ID_ATTR = 'data-annotation-id'

function buildDecorations(
  doc: { content: { size: number } },
  trackers: ReadonlyMap<string, AnnotationTracker>
): DecorationSet {
  const maxPos = doc.content.size
  const entries: { id: string; from: number; to: number }[] = []
  for (const [id, tracker] of trackers) {
    if (tracker.empty) continue
    const from = Math.max(0, Math.min(tracker.from, maxPos))
    const to = Math.max(0, Math.min(tracker.to, maxPos))
    if (from >= to) continue
    entries.push({ id, from, to })
  }
  if (entries.length === 0) return DecorationSet.empty

  // 交叠检测：按 from 排序后滑动判定。attrs 附加 data-overlap（对齐 Lexical markOverlap 视觉基线）。
  const sorted = entries.slice().sort((a, b) => a.from - b.from || a.to - b.to)
  const overlapped = new Set<string>()
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].from >= sorted[i].to) break
      overlapped.add(sorted[i].id)
      overlapped.add(sorted[j].id)
    }
  }

  const decorations = entries.map((entry) =>
    Decoration.inline(
      entry.from,
      entry.to,
      {
        [ANNOTATION_ID_ATTR]: entry.id,
        class: 'mc-annotation',
        ...(overlapped.has(entry.id) ? { 'data-overlap': 'true' } : {})
      },
      // spec：默认 bias（inclusive 关闭）——边界键入不扩展标注，对齐 Lexical MarkNode 边界语义。
      // key 使 PM 渲染 diff 能按 id 复用 DOM，减少交叠重排闪烁。
      { key: `mc-annotation-${entry.id}` }
    )
  )
  return DecorationSet.create(doc as never, decorations)
}

// —————————————————————————————— 插件状态迁移 ——————————————————————————————

function applyActions(
  trackers: Map<string, AnnotationTracker>,
  actions: AnnotationPluginAction[],
  maxPos: number
): boolean {
  let changed = false
  for (const action of actions) {
    if (action.type === 'upsert') {
      const from = Math.max(0, Math.min(action.fromPos, maxPos))
      const to = Math.max(0, Math.min(action.toPos, maxPos))
      const prev = trackers.get(action.id)
      if (prev && prev.from === from && prev.to === to && prev.empty === from >= to) continue
      trackers.set(action.id, { from, to, empty: from >= to })
      changed = true
      continue
    }
    if (action.type === 'remove') {
      if (trackers.delete(action.id)) changed = true
      continue
    }
    // reset：不在 entries 中的全部移除，其余 upsert 语义
    const keep = new Set<string>()
    for (const entry of action.entries) {
      keep.add(entry.id)
      const from = Math.max(0, Math.min(entry.fromPos, maxPos))
      const to = Math.max(0, Math.min(entry.toPos, maxPos))
      const prev = trackers.get(entry.id)
      if (!prev || prev.from !== from || prev.to !== to) {
        trackers.set(entry.id, { from, to, empty: from >= to })
        changed = true
      }
    }
    for (const id of [...trackers.keys()]) {
      if (!keep.has(id) && trackers.delete(id)) changed = true
    }
  }
  return changed
}

function initialState(): AnnotationPluginState {
  return {
    trackers: new Map(),
    decorations: DecorationSet.empty,
    generation: 0
  }
}

/** 事务 step 的最小结构面（ReplaceStep 形态；其他 step 类型无 from/to/slice 键） */
interface StepLike {
  from?: number
  to?: number
  slice?: { size: number }
  getMap: () => { map: (pos: number, bias?: number) => number }
}

/**
 * 逐 step 映射单条 tracker。
 *
 * 坍缩复活机制（设计文档 §5.1 的实现细节）：
 * 纯端点映射下，「全部删除 → undo」无法复活——删除使两端点坍缩到同一位置后，
 * undo 的原位重插入对 bias +1 的 from 映射到插入内容之后、对 bias -1 的 to 停在插入点之前，
 * 区间永远空转。因此做逐 step 检查：当 tracker 处于坍缩态，且某 step 是恰在坍缩点的
 * 纯插入（ReplaceStep from===to===坍缩点，slice 非空）时，把区间扩展到覆盖插入内容，
 * 替代该 step 的常规端点映射。undo 删除的逆操作正是这种原位插入，于是高亮即时复活；
 * 在坍缩点键入全新文本也会扩展投影，但重解析的 retention/精确校验会在 600ms 内裁决
 * （文本不符则回到 unlocated），视觉暂态代价换 undo 即时恢复的确定性收益。
 */
function mapTrackerThroughSteps(
  tracker: AnnotationTracker,
  steps: StepLike[]
): AnnotationTracker {
  let { from, to } = tracker
  let empty = tracker.empty
  for (const step of steps) {
    const insertionAtCollapse =
      empty &&
      typeof step.from === 'number' &&
      step.from === step.to &&
      step.from === from &&
      (step.slice?.size ?? 0) > 0
    if (insertionAtCollapse) {
      // 复活扩展：位置已是 post-step 坐标，跳过本 step 的端点映射
      to = from + step.slice!.size
      empty = false
      continue
    }
    const stepMap = step.getMap()
    from = stepMap.map(from, 1)
    to = stepMap.map(to, -1)
    empty = from >= to
  }
  return { from, to, empty }
}

/** 创建批注 PM 插件实例（每次装配调用一次；Plugin 实例不可复用） */
export function createAnnotationPmPlugin(): Plugin<AnnotationPluginState> {
  return new Plugin<AnnotationPluginState>({
    key: annotationPluginKey,
    state: {
      init: () => initialState(),
      apply(tr, prev): AnnotationPluginState {
        const meta = tr.getMeta(ANNOTATION_META_KEY) as AnnotationPluginAction | AnnotationPluginAction[] | null
        const actions = meta ? (Array.isArray(meta) ? meta : [meta]) : []
        if (!tr.docChanged && actions.length === 0) return prev

        const maxPos = tr.doc.content.size
        // 复制并映射 tracker（PM 文档不可变，state 亦不可变——写前拷贝）
        const trackers = new Map<string, AnnotationTracker>()
        let trackersChanged = false
        const steps = tr.docChanged ? (tr.steps as unknown as StepLike[]) : []
        for (const [id, tracker] of prev.trackers) {
          if (!tr.docChanged) {
            trackers.set(id, tracker)
            continue
          }
          const next = mapTrackerThroughSteps(tracker, steps)
          if (next.from !== tracker.from || next.to !== tracker.to || next.empty !== tracker.empty) {
            trackersChanged = true
          }
          trackers.set(id, next)
        }

        if (applyActions(trackers, actions, maxPos)) trackersChanged = true

        const decorations = buildDecorations(tr.doc, trackers)
        const decorationsChanged = tr.docChanged || trackersChanged || actions.length > 0
        return {
          trackers,
          decorations: decorationsChanged ? decorations : prev.decorations,
          generation: prev.generation + 1
        }
      }
    },
    props: {
      decorations(state) {
        return annotationPluginKey.getState(state)?.decorations ?? DecorationSet.empty
      }
    }
  })
}

// —————————————————————————————— tiptap 扩展包装（装配通道） ——————————————————————————————

/**
 * tiptap Extension 包装：经 `_tiptapOptions.extensions` 注入编辑器（spike 实证通道二）。
 * 装配清单第 1 条的落地形态；Plugin 本体亦可直接取 createAnnotationPmPlugin()。
 */
export function createAnnotationExtension(): Extension {
  return Extension.create({
    name: 'mcAnnotationProjection',
    addProseMirrorPlugins() {
      return [createAnnotationPmPlugin()]
    }
  })
}

// —————————————————————————————— 宿主侧驱动器 ——————————————————————————————

/**
 * 读取插件状态。state 为任意带 plugins 的 PM EditorState 形态。
 * 插件未注册（装配遗漏/headless 未补丁）时返回 null——调用方必须显式处理，
 * 不允许静默降级成无投影（那会掩盖装配错误）。
 */
export function getAnnotationPluginState(state: object): AnnotationPluginState | null {
  return annotationPluginKey.getState(state as never) ?? null
}

/** 在当前事务上写入投影动作（调用方负责 dispatch） */
export function setAnnotationActionOnTr(tr: unknown, actions: AnnotationPluginAction | AnnotationPluginAction[]): void {
  (tr as { setMeta: (key: string, value: unknown) => void }).setMeta(ANNOTATION_META_KEY, actions)
}
