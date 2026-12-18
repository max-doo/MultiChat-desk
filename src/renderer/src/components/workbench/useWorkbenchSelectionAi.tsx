import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useWorkbenchStore, type WorkbenchAiAction } from '../../store/workbenchStore'
import { useFilePaneId } from '../../store/workbenchPaneContext'
import { freeCompanionHost } from '../free-workbench/companion/freeCompanionHost'
import { sendSelectionToWorkbenchAgent } from './agentSelection'
import CompanionMenu from './shared/CompanionMenu'
import WorkbenchSelectionMenu, {
  WORKBENCH_AI_SELECTION_ACTIONS,
  type SelectionMenuActionItem
} from './WorkbenchSelectionMenu'

/**
 * 工作台文档预览的划词链路公共实现（docx 预览同构逻辑的抽取版）：
 * - 容器内选区校验：选区公共祖先必须落在预览容器内，防止误捕文件树/编辑器选区；
 * - 捕获时即完成 AI 文本转换（如表格选区转 Markdown），而不是发送时——
 *   选区折叠后 live Range 已不可用，转换必须在捕获点完成；
 * - 右键 WorkbenchSelectionMenu 为唯一动作入口（AI 动作 + 复制）；
 *   历史上有过右下角"已选 N 字"气泡工具条，动作与右键菜单完全重复，已移除；
 * - 发送动作统一走 workbenchStore.askAi（CustomEvent 注入侧边栏），
 *   侧边栏未就绪的兜底提示由 WorkbenchAiSidebar 自身负责（平台未就绪 toast）。
 */

export interface SelectionCaptureContext {
  /** 捕获瞬间 clone 的选区 Range（脱离 live selection，可安全读 DOM）。无选区时为 null */
  range: Range | null
  plainText: string
}

interface Capture {
  plain: string
  aiText: string
}

interface MenuState {
  x: number
  y: number
  capture: Capture
}

export interface UseWorkbenchSelectionAiOptions {
  /** 预览内容容器：选区合法性校验与鼠标事件都绑定在这棵子树上 */
  containerRef: RefObject<HTMLElement | null>
  /**
   * 程序化选区捕获（Excel 式单元格范围选区）：返回 null 表示当前无选区，
   * 走此通道时完全绕过浏览器 DOM 选区；copy 使用返回的 plain（TSV）写剪贴板。
   */
  captureOverride?: () => { plain: string; aiText: string } | null
  /**
   * 捕获选区时把选中内容转成发给 AI 的文本（xlsx 表格选区转 Markdown）。
   * 缺省直接用纯文本。转换结果只在捕获点计算一次。
   */
  transformForAi?: (ctx: SelectionCaptureContext) => string
  /**
   * copy 行为：'plain' 写纯文本进剪贴板（docx 语义）；
   * 'native' 执行系统原生拷贝（Chromium 对 table 选区自带 TSV/HTML 富格式，
   * 粘贴到 Excel/Sheets 能保住行列结构），失败回退纯文本。
   */
  copyMode?: 'plain' | 'native'
}

export interface WorkbenchSelectionAi {
  onMouseUp: () => void
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void
  /** 右键菜单的渲染节点，直接挂进预览根布局即可 */
  overlay: ReactNode
  /**
   * 程序化动作入口（编辑型表格的右键菜单等自带菜单的场景用）：
   * 先按当前选区捕获文本（与右键菜单同一捕获链），再执行指定 AI 动作；
   * 当前无选区捕获时为空操作。anchor 供伴读选目标菜单定位。
   */
  captureAndRun: (action: WorkbenchAiAction, anchor?: { x: number; y: number }) => void
  /**
   * 清空残留选区状态：预览内容整体替换（如 xlsx 切 sheet）时浏览器只静默折叠
   * DOM 选区、不发 mouseup，菜单/捕获缓存会带陈旧文本挂在新内容上，必须主动清。
   */
  clear: () => void
}

/** 划词右键菜单可用动作（导图不属于文本选区语义）；编辑型网格菜单复用同一清单 */
export const WORKBENCH_SELECTION_AI_ACTIONS: SelectionMenuActionItem[] = WORKBENCH_AI_SELECTION_ACTIONS.filter(
  (item) => item.action !== 'mindmap'
)

export function useWorkbenchSelectionAi(options: UseWorkbenchSelectionAiOptions): WorkbenchSelectionAi {
  const { containerRef, copyMode = 'plain' } = options
  const askAi = useWorkbenchStore((s) => s.askAi)
  // 自由工作台文件面板内（paneId 非空）：划词动作收口为伴读注入（2.6），
  // 不再路由旧三栏侧边栏（其右侧栏在自由工作台不存在）；legacy 工作台零改动。
  const filePaneId = useFilePaneId()

  const menuRef = useRef<HTMLDivElement | null>(null)
  // 选区折叠后 handleContextMenu 要回退到最近一次容器内捕获
  const lastCaptureRef = useRef<Capture | null>(null)
  // 最近一次捕获的视口锚点：伴读选目标菜单（≥2 目标歧义）的定位依据，
  // 气泡移除后不再引用气泡 rect，改用鼠标捕获点
  const lastAnchorRef = useRef<{ x: number; y: number } | null>(null)
  const transformRef = useRef(options.transformForAi)
  transformRef.current = options.transformForAi
  const captureOverrideRef = useRef(options.captureOverride)
  captureOverrideRef.current = options.captureOverride

  const [menu, setMenu] = useState<MenuState | null>(null)

  const captureSelectionInside = useCallback((): Capture | null => {
    const override = captureOverrideRef.current
    if (override) {
      try {
        const result = override()
        if (!result || !result.plain.trim()) return null
        return { plain: result.plain, aiText: result.aiText.trim() || result.plain }
      } catch {
        return null
      }
    }
    const container = containerRef.current
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0) return null
    // 选区跨到文档外时，getSelection 仍会返回整段文本；
    // 以整段 Range 的公共祖先是否在容器内判定，避免把文件树等选区误当作文档内容。
    const range = selection.getRangeAt(0)
    if (!container.contains(range.commonAncestorContainer)) return null
    const plain = selection.toString().trim()
    if (!plain) return null
    // cloneRange 不复制 DOM，只固定端点，转换器内部自行 cloneContents。
    const cloned = range.cloneRange()
    const transform = transformRef.current
    let aiText = plain
    try {
      aiText = transform ? transform({ range: cloned, plainText: plain }).trim() || plain : plain
    } catch {
      aiText = plain
    }
    return { plain, aiText }
  }, [containerRef])

  const handleMouseUp = useCallback(() => {
    const capture = captureSelectionInside()
    lastCaptureRef.current = capture
  }, [captureSelectionInside])

  // 点到文档外清空捕获缓存与菜单；点击菜单自身不算
  useEffect(() => {
    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      // free 模式菜单经 portal 渲染到 body、未挂 menuRef；其自带遮罩负责点外关闭，
      // 此处放行避免文档级捕获监听器在菜单项 onClick 前销毁菜单。
      if ((target as Element).closest?.('[data-companion-menu]')) return
      const container = containerRef.current
      if (container?.contains(target)) {
        // 左键开始新的点选，旧选区不再代表用户意图
        if (event.button === 0) lastCaptureRef.current = null
        setMenu(null)
        return
      }
      lastCaptureRef.current = null
      setMenu(null)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        lastCaptureRef.current = null
        setMenu(null)
      }
    }
    document.addEventListener('mousedown', handleMouseDown, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [containerRef])

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      // 只接管本文档内的选区；选区已被折叠时退回最近一次文档内选区。
      const capture = captureSelectionInside() ?? lastCaptureRef.current
      if (!capture || !capture.plain) return
      event.preventDefault()
      event.stopPropagation()
      lastAnchorRef.current = { x: event.clientX, y: event.clientY }
      setMenu({
        x: Math.min(event.clientX, window.innerWidth - 220),
        y: Math.min(event.clientY, window.innerHeight - 260),
        capture
      })
    },
    [captureSelectionInside]
  )

  useEffect(() => {
    if (!menu) return
    const handleClickOutside = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', handleClickOutside, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menu])

  const clear = useCallback(() => {
    lastCaptureRef.current = null
    setMenu(null)
    window.getSelection()?.removeAllRanges()
  }, [])

  const runAction = (capture: Capture, action: WorkbenchAiAction | 'send_to_agent'): void => {
    if (!capture.aiText) return
    if (filePaneId) {
      if (action === 'send_to_agent') {
        freeCompanionHost.sendToAgent(capture.aiText)
        window.getSelection()?.removeAllRanges()
        lastCaptureRef.current = null
        setMenu(null)
        return
      }
      runFreeCompanionAction(capture, action)
      return
    }
    if (action === 'send_to_agent') {
      sendSelectionToWorkbenchAgent(capture.aiText)
      window.getSelection()?.removeAllRanges()
      lastCaptureRef.current = null
      setMenu(null)
      return
    }
    askAi(capture.aiText, action)
    window.getSelection()?.removeAllRanges()
    lastCaptureRef.current = null
    setMenu(null)
  }
  // 闭包镜像：程序化入口 captureAndRun 的 useCallback 依赖固定，经 ref 读最新动作链
  const runActionRef = useRef(runAction)
  runActionRef.current = runAction

  /** 伴读快捷动作：0 目标新建 AI 面板注入；1 目标直接注入；≥2 目标展开伴读菜单选目标 */
  const runFreeCompanionAction = (capture: Capture, action: WorkbenchAiAction): void => {
    const mode = action === 'explain' ? 'explain' : action === 'summarize' ? 'summarize' : 'raw'
    const outcome = freeCompanionHost.runQuickAction(capture.aiText, mode)
    if (outcome === 'ambiguous') {
      // ≥2 目标存在歧义：展开伴读菜单让用户选目标（锚定最近一次捕获的鼠标位置，
      // 无锚点（程序化入口未传坐标）时回落视口中心）
      const anchor = lastAnchorRef.current
      setMenu({
        x: Math.min(anchor ? anchor.x : window.innerWidth / 2 - 120, window.innerWidth - 250),
        y: Math.max(10, anchor ? anchor.y : window.innerHeight / 2 - 120),
        capture
      })
      return
    }
    window.getSelection()?.removeAllRanges()
    lastCaptureRef.current = null
    setMenu(null)
  }

  const captureAndRun = useCallback(
    (action: WorkbenchAiAction, anchor?: { x: number; y: number }): void => {
      const capture = captureSelectionInside() ?? lastCaptureRef.current
      if (!capture || !capture.plain) return
      if (anchor) lastAnchorRef.current = anchor
      runActionRef.current(capture, action)
    },
    [captureSelectionInside]
  )

  const copyCapture = async (capture: Capture): Promise<void> => {
    if (!capture.plain) return
    if (copyMode === 'native') {
      // 原生拷贝保留系统剪贴板的富格式（table 选区 → TSV/HTML），
      // 前提是选区尚未被动作链路清除；失效时回退纯文本。
      const selection = window.getSelection()
      if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
        try {
          if (document.execCommand('copy')) {
            setMenu(null)
            return
          }
        } catch {
          // 继续走纯文本兜底
        }
      }
    }
    await navigator.clipboard.writeText(capture.plain)
    setMenu(null)
  }

  const overlay: ReactNode = (
    <>
      {menu && (
        filePaneId ? (
          <CompanionMenu
            host={freeCompanionHost}
            x={menu.x}
            y={menu.y}
            text={menu.capture.aiText}
            plainText={menu.capture.plain}
            onCopy={() => void copyCapture(menu.capture)}
            onClose={() => setMenu(null)}
          />
        ) : (
          <WorkbenchSelectionMenu
            ref={menuRef}
            x={menu.x}
            y={menu.y}
            items={WORKBENCH_SELECTION_AI_ACTIONS}
            onSelectAction={(action) => {
              if (action !== 'mindmap') runAction(menu.capture, action)
            }}
            onCopy={() => void copyCapture(menu.capture)}
          />
        )
      )}
    </>
  )

  return {
    onMouseUp: handleMouseUp,
    onContextMenu: handleContextMenu,
    overlay,
    captureAndRun,
    clear
  }
}
