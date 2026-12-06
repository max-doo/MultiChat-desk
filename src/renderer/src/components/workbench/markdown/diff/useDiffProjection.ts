/**
 * useDiffProjection —— diff 投影编排 hook（统一实施文档 3.7/3.8）。
 *
 * 分层职责：
 * - fm/body 两段结构化 diff 的 debounce/worker/IME 计算编排由 useDiffReviewComputation 承担
 *   （同一计算链同时喂大文档源码分支的审阅 pill，避免两份 worker 接线漂移）；
 * - 本 hook 只叠加编辑器侧产物：块归属（facade spans 管道，与 git gutter 同一换算链）、
 *   词级展示映射、decoration 指令集生成、meta-only 事务驱动 PM 投影插件重建
 *   （不进 history、不触发 onChange）、发布 DiffSignal（消亡检测与 pill 计数的数据源）。
 *
 * 模块纪律：markdown/diff/ 内文件严禁 import store——baseline、activeFileContent、
 * publishDiffSignal 等全部经参数注入，装配层（DiffProjectionPlugin）负责 wiring。
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import type { DiffSignal } from '../../../../utils/diffReviewContract'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { extractMarkdownEnvelope } from '../core/envelope'
import {
  buildTopLevelLineSpans,
  computeBodyLineStarts
} from '../consumers/gitGutterMapping'
import { setDiffProjectionActionOnTr } from './diffProjectionDecorations'
import {
  attributeHunksToBlocks,
  buildDiffDecorationCommands,
  buildWordProjectionForBlock,
  type BlockRuntimeInfo
} from './diffProjectionMath'
import type { BlockWordProjection, DiffProjectionData } from './diffProjectionTypes'
import { useDiffReviewComputation } from './useDiffReviewComputation'

export interface UseDiffProjectionParams {
  /** 完整 markdown 源码（store activeFileContent 口径，保留原 EOL） */
  activeFileContent: string
  /**
   * 审阅基线三态：
   * - undefined：记录未加载完成（不计算）；
   * - null：新建文件（空基线语义，全文渲染为插入投影，设计 3.3）；
   * - string：既有文件基线原文。
   * 「无审阅记录」不经过此参数表达——装配层在无记录时根本不挂载本 hook 的消费链。
   */
  baselineText: string | null | undefined
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
  /** saveStatus === 'conflict' 未决时投影暂停更新并清空 */
  conflicted: boolean
  /** 保活隐藏视图等外部惰性闸：与 conflicted 合成 paused，暂停计算并清空投影（重新激活重算恢复） */
  paused?: boolean
  /** diff 摘要信号发布（消亡检测/pill 计数） */
  publishDiffSignal: (signal: DiffSignal) => void
}

export function useDiffProjection(params: UseDiffProjectionParams): DiffProjectionData | null {
  const { activeFileContent, baselineText, editor, facade, conflicted, paused, publishDiffSignal } = params
  const [data, setData] = useState<DiffProjectionData | null>(null)
  const generationRef = useRef(0)
  const publishRef = useRef(publishDiffSignal)
  publishRef.current = publishDiffSignal

  // IME 组合期暂停的宿主：PM 编辑器 DOM（惰性读取，编辑器重建随宿主重渲染换绑）
  // 禁止走 tiptap 的 prosemirrorView 访问器——未挂载/重建窗口期访问器代理
  // 对任意属性读取直接抛错并击穿 React 渲染（[tiptap error]: The editor view
  // is not available，2026-12-06 源码→预览切换生产实证，与 liveEditorView 同源）。
  // 内部字段 editorView 未挂载时为 null，不做代理转发，可安全判空。
  const getCompositionDom = useCallback(
    () =>
      ((editor as unknown as { _tiptapEditor?: { editorView?: { dom?: HTMLElement } | null } })
        ._tiptapEditor?.editorView?.dom ?? null),
    [editor]
  )

  const sections = useDiffReviewComputation({
    activeFileContent,
    baselineText,
    getCompositionDom,
    paused: conflicted || paused === true
  })

  useEffect(() => {
    const dispatchClear = (): void => {
      editor.transact((tr) => {
        setDiffProjectionActionOnTr(tr, { type: 'clear' })
      })
    }

    // 前置闸：计算产物为空（记录未加载/冲突未决/清除中）——投影清空
    if (!sections) {
      dispatchClear()
      setData(null)
      return
    }

    const generation = ++generationRef.current

    // —— 块归属（facade spans 管道，与 git gutter 同一换算链） ——
    const spans = facade.getBlockMarkdownSpans()
    const topBlocks = facade.topLevelBlocks()
    const lineSpans = (() => {
      if (!spans) return []
      const envelope = extractMarkdownEnvelope(activeFileContent)
      const bodyStart = envelope.bom.length + (envelope.frontmatter?.length ?? 0)
      const lineStarts = computeBodyLineStarts(envelope.body)
      const topLevelIndexByKey = new Map<string, number>()
      for (const block of topBlocks) {
        if (block.kind === 'pendingInsert' || block.kind === 'pendingBar') continue
        topLevelIndexByKey.set(block.key, block.topLevelIndex)
      }
      return buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    })()

    const blockInfoByKey = new Map<string, BlockRuntimeInfo>()
    for (const block of facade.walkBlocks()) {
      if (block.depth !== 0) continue
      blockInfoByKey.set(block.key, {
        key: block.key,
        kind: block.kind,
        textHint: block.textHint,
        units: facade.getBlockPosUnits(block.key),
        geometry: facade.getBlockGeometry(block.key)
      })
    }

    const attributed = attributeHunksToBlocks(sections.bodyHunks, lineSpans, blockInfoByKey)

    // —— 词级展示投影（校验失败/降级即整块标识） ——
    const wordProjections = new Map<string, BlockWordProjection>()
    for (const hunk of attributed) {
      if (!hunk.blockKey || hunk.blockOnly) continue
      const info = blockInfoByKey.get(hunk.blockKey)
      if (!info) continue
      const projection = buildWordProjectionForBlock(hunk, info)
      if (projection) wordProjections.set(hunk.blockKey, projection)
    }

    const commands = buildDiffDecorationCommands({
      hunks: attributed,
      wordProjections,
      blockInfoByKey
    })

    // —— meta-only 事务驱动投影重建（不进 history、不触发 onChange） ——
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'set', commands, generation })
    })

    const totalHunks = attributed.length + (sections.frontmatterHunk ? 1 : 0)
    publishRef.current({
      hasChanges: totalHunks > 0,
      totalHunks,
      truncated: sections.truncated,
      generation
    })

    setData({
      hunks: attributed,
      frontmatterHunk: sections.frontmatterHunk,
      wordProjections,
      truncated: sections.truncated,
      generation
    })
  }, [sections, editor, facade, activeFileContent])

  return data
}
