/**
 * 批注 UI 宿主：评论卡渲染（create/edit 两态）/ hint 吐司（2800ms 自动消失）/
 * 外部点击取消 / 未保存草稿的撤回联动 / 删除确认的文案分叉
 * （语义沿用历史既定的 popover 机器）。
 *
 * 数据与命令通道：
 * - 命令全部走 bridge（saveComment/deleteAnnotation/discardDraft——IPC 编排在桥内封装）；
 * - 位置以本宿主锚元素（编辑器装配层传入的包装 div）计算
 *   （clientX/Y 减锚点 rect + clampPopoverPosition 防溢出）；
 * - create-intent 不含坐标（bridge 无 DOM），宿主用 window.getSelection 首 range 矩形
 *   定位——选区在创建瞬间仍然存在，取矩形无竞争。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import AnnotationCommentCard from '../../../AnnotationCommentCard'
import { useAnnotationStore } from '../../../../store/annotationStore'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import { clampPopoverPosition } from '../../../../utils/noteInteractions'
import type { AnnotationBridge, AnnotationBridgeIntent } from './annotationBridge'
import { subscribeAnnotationUiIntents } from './annotationIntents'

interface PopoverState {
  id: string
  quote: string
  left: number
  top: number
  mode: 'create' | 'edit'
}

interface Props {
  /** 批注桥访问器（bridge 随编辑器生命周期重建，读取时可能为 null） */
  getBridge: () => AnnotationBridge | null
  /** 弹层锚元素（portal 目标 + 坐标基准），须为相对定位容器 */
  anchorRef: React.RefObject<HTMLDivElement | null>
}

export default function AnnotationUiHost({ getBridge, anchorRef }: Props): JSX.Element | null {
  // 保活门控：旁注栏窄屏入口事件不带文件路由，隐藏视图弹评论卡即串文件（2.5）
  const surfaceActiveRef = useRef(true)
  surfaceActiveRef.current = useSurfaceActive()
  const [popover, setPopover] = useState<PopoverState | null>(null)
  const [comment, setComment] = useState('')
  const [commentError, setCommentError] = useState<string | null>(null)
  const [savingComment, setSavingComment] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const popoverRef = useRef<PopoverState | null>(null)
  popoverRef.current = popover

  const showHint = useCallback((text: string) => {
    setHint(text)
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current)
    hintTimerRef.current = setTimeout(() => setHint(null), 2800)
  }, [])

  useEffect(() => () => {
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current)
  }, [])

  /** 锚内坐标换算（锚元素坐标换算逻辑） */
  const clampInAnchor = useCallback(
    (clientX: number, clientY: number): { left: number; top: number } => {
      const anchorElem = anchorRef.current
      const rect = anchorElem?.getBoundingClientRect()
      if (!rect) return { left: 8, top: 8 }
      return clampPopoverPosition(clientX - rect.left, clientY - rect.top, {
        width: rect.width,
        height: rect.height
      })
    },
    [anchorRef]
  )

  const openEditCard = useCallback(
    (id: string, clientX: number, clientY: number): void => {
      const bridge = getBridge()
      const state = useAnnotationStore.getState()
      const annotation = [...state.documentAnnotations, ...state.sourceAnnotations].find(
        (item) => item.id === id
      )
      if (!annotation) return
      state.setSelected(annotation.id)
      // 打开另一条时，先前的未保存草稿撤回（openCommentCard 语义）
      const previous = popoverRef.current
      if (previous && previous.mode === 'create' && previous.id !== annotation.id) {
        bridge?.discardDraft(previous.id)
      }
      // x = clientX - 24，y = clientY + 12（卡片落在点击点左后略下方）
      const pos = clampInAnchor(clientX - 24, clientY + 12)
      setComment(annotation.comment)
      setCommentError(null)
      setPopover({ id: annotation.id, quote: annotation.quote, ...pos, mode: 'edit' })
    },
    [clampInAnchor, getBridge]
  )

  // intent 订阅：create-intent 开新建卡 / open-annotation 开编辑卡 / blank-click 关卡撤草稿 / hint 吐司
  useEffect(() => {
    return subscribeAnnotationUiIntents((intent: AnnotationBridgeIntent) => {
      if (intent.type === 'hint') {
        showHint(intent.text)
        return
      }
      if (intent.type === 'blank-click') {
        const draft = popoverRef.current
        if (draft?.mode === 'create') {
          getBridge()?.discardDraft(draft.id)
        }
        setPopover(null)
        setComment('')
        return
      }
      if (intent.type === 'create-intent') {
        const previous = popoverRef.current
        if (previous && previous.mode === 'create' && previous.id !== intent.id) {
          getBridge()?.discardDraft(previous.id)
        }
        // DOM 选区首 range 矩形定位（底缘 +8）；取不到矩形退化锚内左上角
        const domSelection = window.getSelection()
        const rect = domSelection?.rangeCount ? domSelection.getRangeAt(0).getBoundingClientRect() : null
        // create 卡无 x 偏移补偿：rect.left 直取，底缘 +8
        const pos = rect
          ? clampInAnchor(rect.left, rect.bottom + 8)
          : { left: 8, top: 8 }
        setComment('')
        setCommentError(null)
        setPopover({ id: intent.id, quote: intent.quote, ...pos, mode: 'create' })
        return
      }
      if (intent.type === 'open-annotation') {
        openEditCard(intent.id, intent.clientX, intent.clientY)
      }
    })
  }, [clampInAnchor, getBridge, openEditCard, showHint])

  // 旁注栏窄屏入口（workbench:annotation-open 自定义事件，挂接清单第 7 条桥接）
  useEffect(() => {
    const handler = (event: Event): void => {
      if (!surfaceActiveRef.current) return
      const detail = (event as CustomEvent<{ id?: string; clientX?: number; clientY?: number }>).detail
      if (!detail?.id) return
      openEditCard(detail.id, detail.clientX ?? 0, detail.clientY ?? 0)
    }
    window.addEventListener('workbench:annotation-open', handler)
    return () => window.removeEventListener('workbench:annotation-open', handler)
  }, [openEditCard])

  const cancelPopover = useCallback(() => {
    const current = popoverRef.current
    if (!current) return
    setPopover(null)
    setComment('')
    setCommentError(null)
    if (current.mode === 'create') {
      getBridge()?.discardDraft(current.id)
    }
  }, [getBridge])

  // 点击浮层外部关闭；新建标注被取消时同时撤回尚未保存的空标注
  useEffect(() => {
    if (!popover) return
    const handler = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-annotation-popover]')) return
      cancelPopover()
    }
    document.addEventListener('pointerdown', handler, true)
    return () => document.removeEventListener('pointerdown', handler, true)
  }, [cancelPopover, popover])

  const commitComment = async (): Promise<void> => {
    const current = popoverRef.current
    const bridge = getBridge()
    if (!current || !bridge || savingComment) return
    // 保存失败时保留评论卡和草稿，让用户直接重试；成功后才关闭
    setSavingComment(true)
    setCommentError(null)
    const result = await bridge.saveComment(current.id, comment, current.mode)
    setSavingComment(false)
    if (!result.saved) {
      const message = result.error || '标注保存失败'
      setCommentError(message)
      showHint(message)
      return
    }
    setPopover(null)
    setComment('')
    setCommentError(null)
  }

  const deletePopoverAnnotation = async (): Promise<void> => {
    const current = popoverRef.current
    const bridge = getBridge()
    if (!current || !bridge) return
    const state = useAnnotationStore.getState()
    const annotation = [...state.documentAnnotations, ...state.sourceAnnotations].find(
      (item) => item.id === current.id
    )
    if (!annotation) {
      setPopover(null)
      setComment('')
      return
    }
    const message =
      annotation.scope === 'source'
        ? '删除后所有工作区的原文高亮都会消失，确定删除？'
        : '删除这条文档标注？正文中的标记会一起移除。'
    if (!window.confirm(message)) return
    const ok = await bridge.deleteAnnotation(annotation.id)
    if (!ok) return
    setPopover(null)
    setComment('')
  }

  const anchorElem = anchorRef.current

  return (
    <>
      {hint && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-popover px-3 py-1.5 rounded-lg bg-warning-fill text-on-fill text-label shadow-lg">
          {hint}
        </div>
      )}
      {popover &&
        anchorElem &&
        createPortal(
          <div data-annotation-popover="">
            <AnnotationCommentCard
              surface="solid"
              className="absolute z-popover"
              style={{ left: popover.left, top: popover.top }}
              clampBounds="parent"
              title={popover.mode === 'create' ? '标注' : '修改评论'}
              quote={popover.quote}
              value={comment}
              onChange={setComment}
              onCancel={cancelPopover}
              onSave={() => void commitComment()}
              busy={savingComment}
              error={commentError}
              saveLabel="保存标注"
              placeholder="添加评论…"
              footerStart={
                popover.mode === 'edit' ? (
                  <button
                    type="button"
                    className="text-caption text-danger hover:underline"
                    onClick={() => void deletePopoverAnnotation()}
                  >
                    删除标注
                  </button>
                ) : null
              }
            />
          </div>,
          anchorElem
        )}
    </>
  )
}
