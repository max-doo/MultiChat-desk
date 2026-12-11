/**
 * Agent Diff Review 的 ProseMirror Decoration 投影插件（纯 prosemirror-state 层）。
 *
 * 架构约束（仓内冻结实证）：
 * - 投影只经 Decoration 进入视图，绝不进入文档模型；写盘序列化、undo 栈、剪贴板天然无感；
 * - 禁止在插件链路直写编辑器 DOM（setAttribute/classList 会触发 PM 回读死循环）；
 * - 投影更新一律使用 meta-only 事务（tr.setMeta），无 step、不进 prosemirror-history、
 *   不触发 BlockNote onChange；
 * - diff 是 700ms 重算即自愈的纯派生态，不做标注系统那套跨事务端点 tracker；
 *   重算间隙仅让 DecorationSet 随 PM 映射自然漂移。
 *
 * 本文件不 import 任何 store/facade/React 依赖，输入是纯数据「decoration 指令集」，
 * 因此可在 Node headless vitest 中直接验证 PM 插件状态机。
 */

import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Extension } from '@tiptap/core'

/** 块级标识的视觉类型：insert=新增块；modify=内容修改块；format=格式修改块（琥珀色） */
export type DiffBlockMarkKind = 'insert' | 'modify' | 'format'

/**
 * Decoration 指令集。所有位置都是事务应用时刻的 PM 文档位置。
 * key 必须稳定：同一 diff 区间重算后沿用同 key，PM 渲染层按 key 复用 DOM，减少闪烁。
 */
export type DiffDecorationCommand =
  | {
      type: 'inline-ins'
      key: string
      from: number
      to: number
    }
  | {
      type: 'widget-del-inline'
      key: string
      pos: number
      text: string
    }
  | {
      type: 'widget-ghost-block'
      key: string
      /** 顶层块间位置（不是内容节点内部位置），幽灵块在该处插入显示 */
      pos: number
      /** 被删块的原始 markdown 源码（仅作展示文本，不进文档模型） */
      markdown: string
      /** hover 操作委托的 hunk 标识（写入 data-diff-hunk attr） */
      hunkId: string
    }
  | {
      type: 'node-block'
      key: string
      /** 锚定内容节点完整区间（from=内容节点 pos，to=pos+nodeSize）；attr 落在 .bn-block-content */
      from: number
      to: number
      kind: DiffBlockMarkKind
      /** hover 操作委托的 hunk 标识（写入 data-diff-hunk attr） */
      hunkId: string
      /** false 时省略 hoverable 类——该 hunk 不可逐块操作（归属完全失败），只作可见性标识 */
      hoverable?: boolean
      /** 跨块 hunk 的首个覆盖块（文档序）：hunk 类型角标只在该块渲染，避免同 hunk 重复胶囊 */
      tagAnchor?: boolean
    }

export interface DiffProjectionPluginState {
  commands: readonly DiffDecorationCommand[]
  decorations: DecorationSet
  generation: number
  /** 当前 hover 强调的 hunk（跨块联动预告操作范围）；null/undefined 为无强调 */
  emphasisHunkId: string | null
  /** 导航定位点亮的 hunk（审阅 pill 跳转的当前变更）；null/undefined 为无定位 */
  focusHunkId: string | null
}

export type DiffProjectionAction =
  | { type: 'set'; commands: DiffDecorationCommand[]; generation?: number }
  | { type: 'clear' }
  | { type: 'emphasis'; hunkId: string | null }
  | { type: 'focus'; hunkId: string | null }

export const DIFF_PROJECTION_META_KEY = 'mcDiffReviewProjection'

export const diffProjectionPluginKey = new PluginKey<DiffProjectionPluginState>('mcDiffReviewProjection')

function clampPos(pos: number, maxPos: number): number {
  return Math.max(0, Math.min(pos, maxPos))
}

function makeInlineDeletedDom(text: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'mc-diff-word-del'
  el.textContent = text
  el.setAttribute('contenteditable', 'false')
  return el
}

function makeGhostBlockDom(markdown: string, hunkId: string, focused: boolean): HTMLElement {
  const el = document.createElement('div')
  el.className = 'mc-diff-ghost-block'
  if (focused) el.classList.add('mc-diff-block-nav-focus')
  // 内层 span 承载删除线文本：原型 ghost-text 语义（块容器 padding 1px + 文本 padding 3px 0）
  const text = document.createElement('span')
  text.className = 'mc-diff-ghost-text'
  text.textContent = markdown.trim().length > 0 ? markdown : '（空行）'
  el.appendChild(text)
  el.setAttribute('contenteditable', 'false')
  el.setAttribute('data-diff-hunk', hunkId)
  return el
}

/** 指令集 → DecorationSet。非法/越界指令静默剔除（投影是纯派生态，宁缺不错）。 */
export function buildDiffProjectionDecorations(
  doc: { content: { size: number } },
  commands: readonly DiffDecorationCommand[],
  emphasisHunkId: string | null = null,
  focusHunkId: string | null = null
): DecorationSet {
  const maxPos = doc.content.size
  const decorations: Decoration[] = []

  for (const command of commands) {
    if (command.type === 'inline-ins') {
      const from = clampPos(command.from, maxPos)
      const to = clampPos(command.to, maxPos)
      // inline decoration 空区间会被 InlineType.map 丢弃；这里直接不生成
      if (from >= to) continue
      decorations.push(
        Decoration.inline(
          from,
          to,
          { class: 'mc-diff-word-ins' },
          { key: `diff-ins-${command.key}` }
        )
      )
      continue
    }

    if (command.type === 'widget-del-inline') {
      if (!command.text) continue
      const pos = clampPos(command.pos, maxPos)
      decorations.push(
        Decoration.widget(
          pos,
          () => makeInlineDeletedDom(command.text),
          {
            key: `diff-del-${command.key}`,
            // prosemirror-view 口径：side 为负时，恰在该位置插入的新内容出现在 widget 之后，
            // 幽灵保持在删除位置的文本流原位（删除点正是高频续写位置）。
            side: -1,
            ignoreSelection: true
          }
        )
      )
      continue
    }

    if (command.type === 'widget-ghost-block') {
      const pos = clampPos(command.pos, maxPos)
      decorations.push(
        Decoration.widget(
          pos,
          () => {
            const el = makeGhostBlockDom(
              command.markdown,
              command.hunkId,
              focusHunkId !== null && command.hunkId === focusHunkId
            )
            if (emphasisHunkId !== null && command.hunkId === emphasisHunkId) {
              el.classList.add('mc-diff-block-hover-emphasis')
            }
            return el
          },
          {
            key: `diff-ghost-${command.key}`,
            side: -1,
            ignoreSelection: true
          }
        )
      )
      continue
    }

    const from = clampPos(command.from, maxPos)
    const to = clampPos(command.to, maxPos)
    if (from >= to) continue
    decorations.push(
      Decoration.node(
        from,
        to,
        {
          class:
            `mc-diff-block mc-diff-block-${command.kind}` +
            (command.hoverable === false ? '' : ' mc-diff-block-hoverable') +
            (command.tagAnchor ? ' mc-diff-block-tag-anchor' : '') +
            (emphasisHunkId !== null && command.hunkId === emphasisHunkId
              ? ' mc-diff-block-hover-emphasis'
              : '') +
            (focusHunkId !== null && command.hunkId === focusHunkId ? ' mc-diff-block-nav-focus' : ''),
          'data-diff-hunk': command.hunkId
        },
        { key: `diff-node-${command.key}` }
      )
    )
  }

  return decorations.length > 0 ? DecorationSet.create(doc as never, decorations) : DecorationSet.empty
}

function initialState(): DiffProjectionPluginState {
  return {
    commands: [],
    decorations: DecorationSet.empty,
    generation: 0,
    emphasisHunkId: null,
    focusHunkId: null
  }
}

/** 创建 diff 投影 PM 插件实例（每个编辑器实例单独创建，不复用 Plugin 对象） */
export function createDiffProjectionPmPlugin(): Plugin<DiffProjectionPluginState> {
  return new Plugin<DiffProjectionPluginState>({
    key: diffProjectionPluginKey,
    state: {
      init: () => initialState(),
      apply(tr, prev): DiffProjectionPluginState {
        const meta = tr.getMeta(DIFF_PROJECTION_META_KEY) as DiffProjectionAction | null
        if (!tr.docChanged && !meta) return prev

        if (meta?.type === 'clear') {
          return {
            commands: [],
            decorations: DecorationSet.empty,
            generation: prev.generation + 1,
            emphasisHunkId: null,
            focusHunkId: null
          }
        }

        if (meta?.type === 'set') {
          return {
            commands: meta.commands,
            decorations: buildDiffProjectionDecorations(tr.doc, meta.commands, prev.emphasisHunkId, prev.focusHunkId),
            generation: meta.generation ?? prev.generation + 1,
            emphasisHunkId: prev.emphasisHunkId,
            focusHunkId: prev.focusHunkId
          }
        }

        // hover 强调是瞬态视图态：经同一 meta-only 事务通道重建 DecorationSet——
        // 仓内实证（端到端观测）：对 PM 管理的 DOM 直写 classList 会触发
        // MutationObserver 回读 → 重渲染销毁元素 → 再写入的自激死循环（每 17ms
        // 销毁重建一次），一切块级视觉态必须经过 Decoration 通道。
        if (meta?.type === 'emphasis') {
          if (meta.hunkId === prev.emphasisHunkId) return prev
          return {
            commands: prev.commands,
            decorations: buildDiffProjectionDecorations(tr.doc, prev.commands, meta.hunkId, prev.focusHunkId),
            generation: prev.generation,
            emphasisHunkId: meta.hunkId,
            focusHunkId: prev.focusHunkId
          }
        }

        // 导航定位与 hover 强调同通道同构：瞬态视图态、meta-only、随 set 重算延续。
        if (meta?.type === 'focus') {
          if (meta.hunkId === prev.focusHunkId) return prev
          return {
            commands: prev.commands,
            decorations: buildDiffProjectionDecorations(tr.doc, prev.commands, prev.emphasisHunkId, meta.hunkId),
            generation: prev.generation,
            emphasisHunkId: prev.emphasisHunkId,
            focusHunkId: meta.hunkId
          }
        }

        // 非 meta 的文档变更：仅做 PM 事务映射兜底，700ms 后由新一轮 diff 指令精确重建。
        return {
          commands: prev.commands,
          decorations: prev.decorations.map(tr.mapping, tr.doc),
          generation: prev.generation,
          emphasisHunkId: prev.emphasisHunkId,
          focusHunkId: prev.focusHunkId
        }
      }
    },
    props: {
      decorations(state) {
        return diffProjectionPluginKey.getState(state)?.decorations ?? DecorationSet.empty
      }
    }
  })
}

/** tiptap Extension 包装：经 `_tiptapOptions.extensions` 注入编辑器 */
export function createDiffProjectionExtension(): Extension {
  return Extension.create({
    name: 'mcDiffReviewProjection',
    addProseMirrorPlugins() {
      return [createDiffProjectionPmPlugin()]
    }
  })
}

/** 读取插件状态；插件未注册时返回 null（调用方不得静默当作无 diff） */
export function getDiffProjectionPluginState(state: object): DiffProjectionPluginState | null {
  return diffProjectionPluginKey.getState(state as never) ?? null
}

/** 在当前事务上写入投影动作（调用方负责 dispatch；必须保持 meta-only，不得附加 step） */
export function setDiffProjectionActionOnTr(tr: unknown, action: DiffProjectionAction): void {
  const tx = tr as { setMeta: (key: string, value: unknown) => void }
  tx.setMeta(DIFF_PROJECTION_META_KEY, action)
}
