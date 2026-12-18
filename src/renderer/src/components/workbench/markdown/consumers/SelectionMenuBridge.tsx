/**
 * 编辑器内选中文本的专属右键/快捷菜单桥。
 *
 * 语义规格：
 * - contextmenu 监听挂编辑器根 DOM（prosemirrorView.dom），选区文本提取改走
 *   facade.getSelectedText()，window.getSelection() 降级链保留；
 * - 视口溢出钳制（x: innerWidth-220 / y: innerHeight-260）、Esc/外部点击关闭、
 *   code 文件仅留 mindmap 项、filePaneId 伴读菜单收口——全部逐字对齐；
 * - 共享器件 WorkbenchSelectionMenu / CompanionMenu / store hooks 直接复用不移植。
 *
 * 沿用原有问题（有意不改）：
 *   handleMindmap 的 headingPath 推导从编辑器根元素向上走 previousElementSibling，
 *   与「选区所在位置」无关（大概率一直产出空数组或无关标题）——
 *   属历史遗留问题，有意逐字保留待专门处理。
 *
 * 新增能力：选区捕获点同步提取 markdown 原文切片（facade.getSelectedMarkdown，
 * 边界吞噬紧邻行内语法）；AI 动作/导图/伴读注入一律发送 markdown 形态，
 * 「复制选中文本」保持纯文本原语义，「复制 Markdown」为新增菜单项（切片提取失败时不显示）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlockNoteEditor } from '@blocknote/core'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { useWorkbenchStore, type WorkbenchAiAction } from '../../../../store/workbenchStore'
import WorkbenchSelectionMenu, { WORKBENCH_AI_SELECTION_ACTIONS } from '../../WorkbenchSelectionMenu'
import CompanionMenu from '../../shared/CompanionMenu'
import { freeCompanionHost } from '../../../free-workbench/companion/freeCompanionHost'
import { useFilePaneId, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { createBlockElementResolver } from './domResolver'
import { sendSelectionToWorkbenchAgent } from '../../agentSelection'

interface MenuPosition {
  x: number
  y: number
  selectedText: string
  /** 选区对应的 markdown 原文切片（facade.getSelectedMarkdown）；提取失败/降级链时为 null */
  selectedMarkdown: string | null
}

interface Props {
  editor: BlockNoteEditor
  facade: MarkdownEditorFacade
}

/** 视口溢出钳制（纯函数抽出以便 headless 实证） */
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
  const routeKbPanel = useWorkbenchStore((s) => s.routeKbPanel)
  const setPendingMindmapSelection = useWorkbenchStore((s) => s.setPendingMindmapSelection)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // resolver 必须跟随 editor/facade 身份换绑（文件切换即重建编辑器）——
  // useRef 一次性捕获会让 contextmenu 监听挂到首个编辑器已 detached 的 DOM 上。
  const resolver = useMemo(() => createBlockElementResolver(editor, facade), [editor, facade])
  useEffect(() => () => resolver.dispose(), [resolver])

  const handleAction = useCallback(
    (action: WorkbenchAiAction | 'send_to_agent') => {
      const text = menuPosition?.selectedMarkdown ?? menuPosition?.selectedText
      if (text) {
        if (action === 'send_to_agent') {
          sendSelectionToWorkbenchAgent(text)
        } else {
          askAi(text, action)
        }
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

  const handleCopyMarkdown = useCallback(async () => {
    if (menuPosition?.selectedMarkdown) {
      await navigator.clipboard.writeText(menuPosition.selectedMarkdown)
    }
    setMenuPosition(null)
  }, [menuPosition])

  // 只记录选区并切到导图面板，不自动发送；生成动作仍由用户确认。
  const handleMindmap = useCallback(() => {
    const text = menuPosition?.selectedMarkdown ?? menuPosition?.selectedText
    if (!text) return
    const root = resolver.rootDom()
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
    routeKbPanel('mindmap')
    setMenuPosition(null)
  }, [menuPosition, routeKbPanel, resolver, setPendingMindmapSelection])

  useEffect(() => {
    const rootElement = resolver.rootDom()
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

      // markdown 原文切片与纯文本在同一捕获点提取（选区折叠前）；
      // 降级链（window.getSelection）拿到的文本没有门面选区坐标，切片必为 null，
      // 此时 AI 注入/复制 Markdown 回退为纯文本，行为与改动前一致。
      const selectedMarkdown = facade.getSelectedMarkdown()

      setMenuPosition({
        x: clamped.x,
        y: clamped.y,
        selectedText,
        selectedMarkdown
      })
    }

    rootElement.addEventListener('contextmenu', handleContextMenu)
    return () => {
      rootElement.removeEventListener('contextmenu', handleContextMenu)
    }
  }, [facade, resolver])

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
      <CompanionMenu
        host={freeCompanionHost}
        x={menuPosition.x}
        y={menuPosition.y}
        text={menuPosition.selectedMarkdown ?? menuPosition.selectedText}
        plainText={menuPosition.selectedText}
        markdownText={menuPosition.selectedMarkdown ?? undefined}
        onClose={() => setMenuPosition(null)}
      />
    )
  }

  const isCodeFile = wbStoreApi.getState().activeFileCategory === 'code'
  const items = isCodeFile
    ? WORKBENCH_AI_SELECTION_ACTIONS.filter((item) => item.action === 'mindmap' || item.action === 'send_to_agent')
    : WORKBENCH_AI_SELECTION_ACTIONS

  return (
    <WorkbenchSelectionMenu
      ref={menuRef}
      x={menuPosition.x}
      y={menuPosition.y}
      items={items}
      onSelectAction={(action) => (action === 'mindmap' ? handleMindmap() : handleAction(action))}
      onCopy={() => void handleCopy()}
      onCopyMarkdown={menuPosition.selectedMarkdown ? () => void handleCopyMarkdown() : undefined}
      surface="solid"
    />
  )
}
