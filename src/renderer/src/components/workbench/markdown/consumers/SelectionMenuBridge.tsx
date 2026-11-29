/**
 * 编辑器内选中文本的专属右键/快捷菜单桥（TipTap/BlockNote 内核迁移版）。
 *
 * 对照原版 WorkbenchSelectionMenuPlugin.tsx 逐行移植：
 * - contextmenu 监听挂编辑器根 DOM（prosemirrorView.dom），选区文本提取改走
 *   facade.getSelectedText()，window.getSelection() 降级链保留；
 * - 视口溢出钳制（x: innerWidth-220 / y: innerHeight-260）、Esc/外部点击关闭、
 *   code 文件仅留 mindmap 项、filePaneId 伴读菜单收口——全部逐字对齐；
 * - 共享器件 WorkbenchSelectionMenu / FreeCompanionMenu / store hooks 直接复用不移植。
 *
 * 原版偏差（发现即报，未改动语义）：
 *   handleMindmap 的 headingPath 推导从编辑器根元素向上走 previousElementSibling，
 *   与「选区所在位置」无关——Lexical 版同样如此（大概率一直产出空数组或无关标题），
 *   属原有问题，迁移版逐字保留，不在本波次修复。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { useWorkbenchStore, type WorkbenchAiAction } from '../../../../store/workbenchStore'
import WorkbenchSelectionMenu, { WORKBENCH_AI_SELECTION_ACTIONS } from '../../WorkbenchSelectionMenu'
import FreeCompanionMenu from '../../../free/FreeCompanionMenu'
import { useFilePaneId, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { createBlockElementResolver } from './domResolver'

interface MenuPosition {
  x: number
  y: number
  selectedText: string
}

interface Props {
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
}

/** 视口溢出钳制（原版逐字口径；纯函数抽出以便 headless 实证） */
export function clampMenuPosition(clientX: number, clientY: number, innerWidth: number, innerHeight: number): { x: number; y: number } {
  return {
    x: Math.min(clientX, innerWidth - 220),
    y: Math.min(clientY, innerHeight - 260)
  }
}

export default function SelectionMenuBridge({ editor, facade }: Props): JSX.Element | null {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  // 自由工作台文件面板内（paneId 非空）：选区右键收口为伴读注入菜单（2.6），
  // 全链路只写输入框不自动发送；free 无导图表面，不暴露导图入口。legacy 工作台零改动。
  const filePaneId = useFilePaneId()
  const askAi = useWorkbenchStore((s) => s.askAi)
  const openRightPane = useWorkbenchStore((s) => s.openRightPane)
  const setPendingMindmapSelection = useWorkbenchStore((s) => s.setPendingMindmapSelection)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const resolverRef = useRef<ReturnType<typeof createBlockElementResolver> | null>(null)
  if (!resolverRef.current) {
    resolverRef.current = createBlockElementResolver(editor, facade)
  }
  useEffect(() => {
    const resolver = resolverRef.current
    return () => resolver?.dispose()
  }, [])

  const handleAction = useCallback(
    (action: WorkbenchAiAction) => {
      if (menuPosition?.selectedText) {
        askAi(menuPosition.selectedText, action)
      }
      setMenuPosition(null)
    },
    [askAi, menuPosition]
  )

  const handleCopy = useCallback(async () => {
    if (menuPosition?.selectedText) {
      await navigator.clipboard.writeText(menuPosition.selectedText)
    }
    setMenuPosition(null)
  }, [menuPosition])

  // 只记录选区并切到导图面板，不自动发送；生成动作仍由用户确认。
  const handleMindmap = useCallback(() => {
    const text = menuPosition?.selectedText
    if (!text) return
    const root = resolverRef.current?.rootDom() ?? null
    const headingPath: string[] = []
    if (root) {
      let node: Element | null = root
      while (node && node !== root.parentElement) {
        const previous = node.previousElementSibling
        if (!previous) { node = node.parentElement; continue }
        const heading = previous.matches('h1,h2,h3,h4,h5,h6') ? previous.textContent : null
        if (heading) { headingPath.unshift(heading.trim()); break }
        node = previous
      }
    }
    setPendingMindmapSelection({ text, headingPath })
    openRightPane('mindmap')
    setMenuPosition(null)
  }, [menuPosition, openRightPane, setPendingMindmapSelection])

  useEffect(() => {
    const rootElement = resolverRef.current?.rootDom() ?? null
    if (!rootElement) return

    const handleContextMenu = (e: MouseEvent) => {
      // 检查当前选中文本（门面选区服务；跨块选区以 \n 连接）
      let selectedText = facade.getSelectedText().trim()

      // 如果没有通过门面获取到，降级使用 window.getSelection()
      if (!selectedText) {
        selectedText = window.getSelection()?.toString().trim() || ''
      }

      if (!selectedText) {
        setMenuPosition(null)
        return
      }

      // 阻止默认上下文菜单并弹出专属 AI 划词菜单
      e.preventDefault()
      e.stopPropagation()

      // 约束边界避免溢出视口
      const clamped = clampMenuPosition(e.clientX, e.clientY, window.innerWidth, window.innerHeight)

      setMenuPosition({
        x: clamped.x,
        y: clamped.y,
        selectedText
      })
    }

    rootElement.addEventListener('contextmenu', handleContextMenu)
    return () => {
      rootElement.removeEventListener('contextmenu', handleContextMenu)
    }
  }, [facade])

  // 点击外部或按 Esc 关闭菜单
  useEffect(() => {
    if (!menuPosition) return

    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuPosition(null)
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuPosition(null)
      }
    }

    document.addEventListener('mousedown', handleClickOutside, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuPosition])

  if (!menuPosition) return null

  if (filePaneId) {
    return (
      <FreeCompanionMenu
        x={menuPosition.x}
        y={menuPosition.y}
        text={menuPosition.selectedText}
        onClose={() => setMenuPosition(null)}
      />
    )
  }

  const isCodeFile = wbStoreApi.getState().activeFileCategory === 'code'
  const items = isCodeFile
    ? WORKBENCH_AI_SELECTION_ACTIONS.filter((item) => item.action === 'mindmap')
    : WORKBENCH_AI_SELECTION_ACTIONS

  return (
    <WorkbenchSelectionMenu
      ref={menuRef}
      x={menuPosition.x}
      y={menuPosition.y}
      items={items}
      onSelectAction={(action) => (action === 'mindmap' ? handleMindmap() : handleAction(action))}
      onCopy={() => void handleCopy()}
    />
  )
}