import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $isAutoLinkNode, $isLinkNode, AutoLinkNode, LinkNode } from '@lexical/link'
import { mergeRegister } from '@lexical/utils'
import type { LexicalNode, NodeKey } from 'lexical'
import {
  formatWorkbenchLinkDisplayUrl,
  isWorkbenchLocalFileLink
} from './workbenchLinks'

interface LinkTip {
  url: string
  left: number
  top: number
  width: number
  placement: 'above' | 'below'
}

const VIEWPORT_MARGIN = 8
const MAX_TIP_WIDTH = 420

function readLinkUrl(anchor: HTMLAnchorElement): string | null {
  const href = anchor.getAttribute('href')
  if (!href || href === 'about:blank') return null
  if (isBareLinkDisplay(anchor)) return null
  return formatWorkbenchLinkDisplayUrl(href)
}

function isBareLinkDisplay(anchor: HTMLAnchorElement): boolean {
  const href = anchor.getAttribute('href')
  const displayText = anchor.textContent?.trim() ?? ''
  if (!href || !displayText || href === 'about:blank') return false
  if (isWorkbenchLocalFileLink(href)) return false
  return normalizeLinkText(displayText) === normalizeLinkText(href)
}

function normalizeLinkText(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/**
 * 链接悬停提示：显示锚点的实际地址，避免依赖浏览器原生 title 的延迟反馈。
 */
export default function WorkbenchLinkHoverPlugin(): JSX.Element | null {
  const [editor] = useLexicalComposerContext()
  const [tip, setTip] = useState<LinkTip | null>(null)
  const activeAnchorRef = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    let cleanup = (): void => {}

    let syncRafId = 0
    let linkMutatedThisCycle = false

    const syncLinkKinds = (): void => {
      syncRafId = 0
      const root = editor.getRootElement()
      if (!root) return
      root.querySelectorAll('a').forEach((anchor) => {
        if (isBareLinkDisplay(anchor)) {
          if (anchor.dataset.workbenchLink !== 'bare') {
            anchor.dataset.workbenchLink = 'bare'
          }
        } else if ('workbenchLink' in anchor.dataset) {
          delete anchor.dataset.workbenchLink
        }
      })
    }

    const scheduleSyncLinkKinds = (): void => {
      if (syncRafId) return
      syncRafId = requestAnimationFrame(syncLinkKinds)
    }

    const hide = (): void => {
      if (!activeAnchorRef.current) return
      activeAnchorRef.current = null
      setTip(null)
    }

    const attach = (root: HTMLElement): (() => void) => {
      const handlePointerOver = (event: PointerEvent): void => {
        const target = event.target
        if (!(target instanceof Element)) return
        const anchor = target.closest('a')
        if (!(anchor instanceof HTMLAnchorElement) || !root.contains(anchor)) {
          hide()
          return
        }

        const url = readLinkUrl(anchor)
        if (!url) {
          hide()
          return
        }

        const rect = anchor.getBoundingClientRect()
        const width = Math.min(MAX_TIP_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
        const left = Math.min(
          Math.max(rect.left + rect.width / 2, width / 2 + VIEWPORT_MARGIN),
          window.innerWidth - width / 2 - VIEWPORT_MARGIN
        )
        const placement = rect.top > 56 ? 'above' : 'below'

        activeAnchorRef.current = anchor
        setTip({
          url,
          left,
          top: placement === 'above' ? rect.top - 8 : rect.bottom + 8,
          width,
          placement
        })
      }

      const handlePointerOut = (event: PointerEvent): void => {
        const anchor = activeAnchorRef.current
        const related = event.relatedTarget
        if (anchor && related instanceof Node && anchor.contains(related)) return
        hide()
      }

      root.addEventListener('pointerover', handlePointerOver)
      root.addEventListener('pointerout', handlePointerOut)
      return () => {
        root.removeEventListener('pointerover', handlePointerOver)
        root.removeEventListener('pointerout', handlePointerOut)
      }
    }

    const attachRoot = (root: HTMLElement | null): void => {
      cleanup()
      cleanup = () => {}
      hide()
      if (!root) {
        return
      }
      cleanup = attach(root)
      syncLinkKinds()
    }

    attachRoot(editor.getRootElement())
    const unregister = mergeRegister(
      editor.registerRootListener((root) => {
        attachRoot(root)
      }),
      editor.registerMutationListener(LinkNode, () => {
        linkMutatedThisCycle = true
      }),
      editor.registerMutationListener(AutoLinkNode, () => {
        linkMutatedThisCycle = true
      }),
      editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves, tags }) => {
        const hadLinkMutation = linkMutatedThisCycle
        linkMutatedThisCycle = false
        if (tags.has('annotation-sync')) return
        if (hadLinkMutation || tags.has('sync-external')) {
          scheduleSyncLinkKinds()
          return
        }
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return

        // 仅当本次编辑触及链接内部文本时再重算裸链标记，避免每键扫全表 <a>
        const touchesLink = editorState.read(() => {
          const hasLinkAncestor = (nodeKey: NodeKey): boolean => {
            let node: LexicalNode | null = editorState._nodeMap.get(nodeKey) ?? null
            while (node) {
              if ($isLinkNode(node) || $isAutoLinkNode(node)) return true
              node = node.getParent()
            }
            return false
          }
          for (const key of dirtyLeaves) {
            if (hasLinkAncestor(key)) return true
          }
          for (const [key] of dirtyElements) {
            if (key !== 'root' && hasLinkAncestor(key)) return true
          }
          return false
        })
        if (touchesLink) {
          scheduleSyncLinkKinds()
        }
      })
    )

    window.addEventListener('scroll', hide, { capture: true, passive: true })
    document.addEventListener('pointerdown', hide, true)

    return () => {
      if (syncRafId) {
        cancelAnimationFrame(syncRafId)
        syncRafId = 0
      }
      unregister()
      cleanup()
      window.removeEventListener('scroll', hide, true)
      document.removeEventListener('pointerdown', hide, true)
    }
  }, [editor])

  if (!tip) return null

  return createPortal(
    // 特例 z-[130]：链接悬浮提示需压在弹窗与弹层之上
    <div
      role="tooltip"
      className="pointer-events-none fixed z-[130] rounded-md bg-gray-900/95 px-2 py-1 text-caption leading-relaxed text-white shadow-lg ring-1 ring-black/10 dark:bg-gray-950/95"
      style={{
        left: tip.left,
        top: tip.top,
        maxWidth: tip.width,
        transform:
          tip.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
      }}
    >
      <span className="break-all">{tip.url}</span>
    </div>,
    document.body
  )
}
