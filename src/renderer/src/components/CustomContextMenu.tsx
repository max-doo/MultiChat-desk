import { useEffect, useState, useCallback, useMemo } from 'react'
import type {
  ContextMenuItem,
  WebviewContextMenuData,
  WorkbenchHtmlContextMenuData
} from '../../../shared/types/contextMenu'
import { WORKBENCH_HTML_ANNOTATION_EVENT } from '../../../shared/types/htmlAnnotations'
import { useWorkbenchStore } from '../store/workbenchStore'
import { getAgentSessionStore, type AgentInstanceKey } from '../store/agentSessionStore'
import { captureContextOf } from '../utils/annotationCaptureContext'
import { useAppStore } from '../store/appStore'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../store/freeWorkbenchStore'
import CompanionMenu from './workbench/shared/CompanionMenu'
import { formatCompanionQuote } from './workbench/shared/companion'
import { freeCompanionHost } from './free-workbench/companion/freeCompanionHost'
import { AppIcon } from './icons/AppIcon'
import { requestAskWebview, requestSendImageToAi } from './workbench/workbenchAiEvents'
import { kbAgentKeyOfPanel } from './workbench/kbPanelKeys'
import {
  copyHtmlImageToClipboard,
  copyImageElementToClipboard
} from '../utils/imageClipboard'
import { WEBCLIP_START_FLOW_EVENT, type WebClipStartFlowDetail } from './webclip/webclipFlowBus'
import {
  WEB_SEARCH_ENGINES,
  webSearchEngineUrlPrefix
} from './pane-surfaces/web/webTabUtils'

export { copyImageElementToClipboard }

interface ExtendedMenuItem extends ContextMenuItem {
  action?: () => void
}

/**
 * 浏览器型菜单的渲染层改写（P0-3）：
 * - search_selection：按当前搜索引擎改写文案并拼出搜索网址，动作经
 *   open_url_new_tab 前台新标签打开（主进程校验 http(s)）；
 * - sidebar_ask：自由工作台无侧边 AI 栏拓扑（伴读菜单的既有隔离逻辑同款），
 *   浏览器菜单直渲场景下滤除避免死入口。
 */
function rewriteBrowserMenuItems(
  items: WebviewContextMenuData['items'],
  wcId: number,
  selectionText?: string
): ExtendedContextMenuEntry[] {
  const engine = useFreeWorkbenchStore.getState().webSearchEngine
  const engineLabel = WEB_SEARCH_ENGINES[engine]?.label ?? WEB_SEARCH_ENGINES.bing.label
  const trimmed = (selectionText ?? '').trim()
  const inFreeMode = useAppStore.getState().productMode === 'free_workbench'
  const out: ExtendedContextMenuEntry[] = []
  for (const entry of items) {
    if ('type' in entry) {
      out.push(entry)
      continue
    }
    if (entry.key === 'sidebar_ask' && inFreeMode) continue
    if (entry.key === 'search_selection' && trimmed) {
      const truncLabel = trimmed.length > 12 ? `${trimmed.slice(0, 12)}…` : trimmed
      const searchUrl = `${webSearchEngineUrlPrefix(engine)}${encodeURIComponent(trimmed)}`
      out.push({
        ...entry,
        label: `使用${engineLabel}搜索“${truncLabel}”`,
        action: () => {
          void window.api.executeWebviewContextMenuAction({
            wcId,
            actionKey: 'open_url_new_tab',
            data: { url: searchUrl }
          })
        }
      })
      continue
    }
    out.push(entry)
  }
  return out
}

type ExtendedContextMenuEntry = ExtendedMenuItem | { type: 'separator' }

function isSeparator(entry: ExtendedContextMenuEntry): entry is { type: 'separator' } {
  return 'type' in entry && (entry as { type?: unknown }).type === 'separator'
}

interface MenuState {
  visible: boolean
  x: number
  y: number
  items: ExtendedContextMenuEntry[]
  wcId?: number
  /** webview 菜单透传的页面 URL（剪藏动作抓取目标） */
  pageURL?: string
  workbenchStyle?: boolean
}

function isEditableEl(el: HTMLElement | null): boolean {
  if (!el) return false
  const tag = el.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || el.isContentEditable
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
const cmdOrCtrl = isMac ? '⌘' : 'Ctrl+'

function appendWorkbenchAiItems(
  items: ExtendedContextMenuEntry[],
  selectedText: string
): void {
  const askAi = useWorkbenchStore.getState().askAi
  items.push(
    {
      key: 'ask_ai',
      label: '向 AI 提问',
      icon: 'chat',
      color: 'text-blue-500',
      action: () => askAi(selectedText, 'ask')
    },
    {
      key: 'explain_ai',
      label: '解释此内容',
      icon: 'psychology',
      color: 'text-purple-500',
      action: () => askAi(selectedText, 'explain')
    },
    {
      key: 'polish_ai',
      label: '语言润色',
      icon: 'auto_fix_high',
      color: 'text-emerald-500',
      action: () => askAi(selectedText, 'polish')
    },
    {
      key: 'summarize_ai',
      label: '提取关键要点',
      icon: 'format_list_bulleted',
      color: 'text-cyan-500',
      action: () => askAi(selectedText, 'summarize')
    }
  )
}

export default function CustomContextMenu(): JSX.Element | null {
  const [menuState, setMenuState] = useState<MenuState>({
    visible: false,
    x: 0,
    y: 0,
    items: []
  })
  // 自由工作台伴读右键（2.6）：webview 选区右键时接管整条菜单渲染，
  // 注入/填入统一发送栏走渲染层，标注/摘录/导图委托主进程并透传 targetPaneId
  const [freeMenu, setFreeMenu] = useState<{
    x: number
    y: number
    wcId: number
    text: string
    entries: Array<{
      key: string
      label: string
      icon: string
      color?: string
      disabled?: boolean
      /** 渲染层本地执行（HTML 预览标注等无主进程 wcId 目标的条目）；缺省走 wcId 委托主进程 */
      run?: () => void
    }>
  } | null>(null)

  const closeMenu = useCallback(() => {
    setMenuState((prev) => (prev.visible ? { ...prev, visible: false } : prev))
    setFreeMenu(null)
  }, [])

  // dev-only 验收探针：CDP 合成右键无法触发 Electron 的 context-menu 主进程事件
  // （仅真实输入才产生），验收时经 window.__showCompanionMenuForTest 直驱伴读菜单渲染，
  // 走与 IPC 入口完全相同的 freeMenu 渲染与动作链路。生产构建不暴露。
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__showCompanionMenuForTest = (opts: {
      x?: number
      y?: number
      text?: string
    }) => {
      setFreeMenu({
        x: opts.x ?? 200,
        y: opts.y ?? 200,
        wcId: 0,
        text: opts.text ?? '划词验收测试文本',
        entries: []
      })
    }
    return () => {
      delete (window as unknown as Record<string, unknown>).__showCompanionMenuForTest
    }
  }, [])

  // 1. 监听来自 WebView 的 IPC 上下文菜单事件
  useEffect(() => {
    if (!window.api?.onWebviewContextMenu) return
    const removeListener = window.api.onWebviewContextMenu((data: WebviewContextMenuData) => {
      if (!data.items || data.items.length === 0) return
      // 浏览器型面板菜单（P0-3 Chrome 规格）：跳过自由工作台的伴读收口——
      // 伴读菜单无法承载复制/搜索/检查等浏览器必备项，划词"问 AI"语义改由
      // 菜单内的标注/摘录/提问条目表达。
      if (data.browserMenu) {
        const items = rewriteBrowserMenuItems(data.items, data.wcId, data.selectionText)
        if (!items.length) return
        setMenuState({
          visible: true,
          x: data.x,
          y: data.y,
          items,
          wcId: data.wcId,
          pageURL: data.pageURL
        })
        return
      }
      // 自由工作台模式：有选区时整条菜单收口为伴读菜单（2.6 单入口收口）。
      // 无选区的编辑/链接/图片菜单保持主进程条目直渲，零行为变化。
      if (useAppStore.getState().productMode === 'free_workbench' && data.selectionText?.trim()) {
        // 「加入导图」路由到自由工作台 mindmap 面板：queueMindmapSelection 全局总线，
        // MindmapWorkspace 按 webContentsId 消费；annotate/excerpt 走文件面板目标。
        const workspaceKeys = new Set(['annotate', 'excerpt', 'mindmap'])
        const entries = data.items
          .filter((entry): entry is ContextMenuItem => 'key' in entry && workspaceKeys.has(entry.key))
          .map((entry) => ({
            key: entry.key,
            label: entry.label,
            icon: entry.icon,
            color: entry.color,
            disabled: entry.disabled
          }))
        setFreeMenu({
          x: data.x,
          y: data.y,
          wcId: data.wcId,
          text: data.selectionText.trim(),
          entries
        })
        return
      }
      // 摘录为文档会落到工作台工作区，只有工作台内的 AI webview 才有上下文；
      // 其他宿主（多 AI 视图、快捷窗口）下隐藏，避免用户找不到文档落点。
      let items =
        captureContextOf(data.wcId) !== 'workbench'
          ? data.items.filter((entry) => !('key' in entry && entry.key === 'excerpt'))
          : data.items
      // 作用域隔离兜底：整页剪藏（clip_*）是页面级动作，不属于划词菜单。
      // 主进程按 !selectedText 门控注入，渲染层再按 selectionText 过滤一遍——
      // 选区语义的最后防线，主侧任何回归都不至于把整页动作混进划词菜单。
      if (data.selectionText?.trim()) {
        items = items.filter(
          (entry) => !('key' in entry && (entry.key === 'clip_send' || entry.key === 'clip_save_note'))
        )
      }
      // 自由工作台无选区菜单：侧边栏提问不适用于 pane 拓扑（2.6 伴读菜单取代之）
      if (useAppStore.getState().productMode === 'free_workbench') {
        items = items.filter((entry) => !('key' in entry && entry.key === 'sidebar_ask'))
      }
      // 文档工作台：划词直发本地 Agent 输入框（只写草稿不自动发送）。
      // 渲染层注入而非主进程条目——路由/草稿/聚焦全部是渲染层 store 语义，
      // 且其他产品模式（快捷窗口/任务/辩论）没有 Agent 面板不该出现该入口。
      const selectionPayload = data.selectionText?.trim()
      if (selectionPayload && useAppStore.getState().productMode === 'workbench') {
        const agentItem: ExtendedMenuItem = {
          key: 'agent_append',
          label: '发送到 Agent',
          icon: 'smart_toy',
          action: () => {
            const workbench = useWorkbenchStore.getState()
            const panelId = workbench.routeKbPanel('agent')
            if (!panelId) return
            const panel = useWorkbenchStore.getState().kbPanels[panelId]
            if (!panel) return
            // 引号包装与自由伴读注入同一格式，标识这是引用内容而非用户指令
            getAgentSessionStore(kbAgentKeyOfPanel(panel) as AgentInstanceKey)
              .getState()
              .appendPromptText(formatCompanionQuote(selectionPayload))
            window.requestAnimationFrame(() => {
              const host = document.querySelector(`[data-kb-panel="${panelId}"]`)
              const textarea = host?.querySelector('textarea')
              if (textarea instanceof HTMLTextAreaElement) {
                textarea.focus()
                textarea.setSelectionRange(textarea.value.length, textarea.value.length)
              }
            })
          }
        }
        const askIndex = items.findIndex((entry) => 'key' in entry && entry.key === 'sidebar_ask')
        if (askIndex >= 0) {
          items.splice(askIndex + 1, 0, agentItem)
        } else {
          items.push(agentItem)
        }
      }
      if (items.length === 0) return
      setMenuState({
        visible: true,
        x: data.x,
        y: data.y,
        items,
        wcId: data.wcId,
        pageURL: data.pageURL
      })
    })
    return removeListener
  }, [])

  // 2. HTML 预览 iframe 的右键选区由主进程转发，iframe 事件不会冒泡到宿主 DOM
  useEffect(() => {
    if (!window.api?.workbench?.onHtmlContextMenu) return
    const removeListener = window.api.workbench.onHtmlContextMenu(
      (data: WorkbenchHtmlContextMenuData) => {
        const selectedText = data.selectedText.trim()
        const image = data.image
        if (!selectedText && !image) return

        const items: ExtendedContextMenuEntry[] = []
        if (selectedText && !useWorkbenchStore.getState().htmlVisualEditing) {
          const annotateAction = (): void => {
            // 携带光标坐标：多 HTML 预览并存时仅命中面板响应捕获（见 preview 过滤）
            window.dispatchEvent(
              new CustomEvent(WORKBENCH_HTML_ANNOTATION_EVENT, {
                detail: { x: data.x, y: data.y }
              })
            )
          }
          // 自由工作台：AI 提问类条目收口为伴读菜单（2.6），标注作为工作区条目并入
          if (useAppStore.getState().productMode === 'free_workbench') {
            setFreeMenu({
              x: data.x,
              y: data.y,
              wcId: 0,
              text: selectedText,
              entries: [
                {
                  key: 'annotate',
                  label: '标注',
                  icon: 'annotation',
                  color: 'text-amber-500',
                  run: annotateAction
                }
              ]
            })
            return
          }
          items.push({
            key: 'annotate',
            label: '标注',
            icon: 'annotation',
            color: 'text-amber-500',
            action: annotateAction
          })
          items.push({ type: 'separator' })
        }
        if (selectedText) {
          appendWorkbenchAiItems(items, selectedText)
          items.push({ type: 'separator' })
          items.push({
            key: 'copy',
            label: '复制',
            icon: 'content_copy',
            shortcut: `${cmdOrCtrl}C`,
            action: async () => {
              await navigator.clipboard.writeText(selectedText)
            }
          })
        }
        if (image?.srcURL) {
          if (items.length) items.push({ type: 'separator' })
          if (useAppStore.getState().productMode !== 'free_workbench') {
          items.push({
            key: 'send_image_to_ai',
            label: '发送到 AI 侧边栏',
            icon: 'send',
            color: 'text-blue-500',
            action: () => {
              requestSendImageToAi({ srcURL: image.srcURL })
            }
          })
          }
          items.push({
            key: 'copy_image',
            label: '复制图片',
            icon: 'image',
            action: async () => {
              try {
                await copyHtmlImageToClipboard(image.srcURL, { x: image.x, y: image.y })
              } catch (err) {
                console.error('[ContextMenu] 复制 HTML 图片失败:', err)
              }
            }
          })
          items.push({
            key: 'save_image',
            label: '图片另存为...',
            icon: 'download',
            action: () => {
              const workspacePath = useWorkbenchStore.getState().workspacePath || undefined
              void window.api?.saveImageFromURL?.(image.srcURL, workspacePath)
            }
          })
        }
        if (!items.length) return
        setMenuState({
          visible: true,
          x: data.x,
          y: data.y,
          items,
          workbenchStyle: true
        })
      }
    )
    return removeListener
  }, [])

  // 3. 监听宿主非 WebView DOM 元素的原生右键菜单
  useEffect(() => {
    const handleDomContextMenu = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return
      // 如果发生在 webview 标签内部，交给 webContents 的 context-menu 事件处理
      if (target.closest('webview')) return
      // docx 编辑器（genoffice 内核）自带统一右键菜单，其容器内右键已在
      // onDocContextMenu 无条件 preventDefault——此处是双保险：shell 覆盖不到的
      // 剩余区域（异常态/加载态占位等）也不弹本菜单，避免两套菜单叠加。
      if (target.closest('.docx-document-root')) return
      // 如果事件已经被组件阻止（如思维导图画布自定义右键），不显示全局菜单
      if (e.defaultPrevented) return

      const selectionText = window.getSelection()?.toString().trim() || ''
      const editable = isEditableEl(target)
      const linkEl = target.closest('a') as HTMLAnchorElement | null
      const imgEl = target.closest('img') as HTMLImageElement | null

      const items: ExtendedContextMenuEntry[] = []

      const isWorkbenchEditor = Boolean(target.closest('[data-workbench-editor="true"]'))
      const activeFileCategory = useWorkbenchStore.getState().activeFileCategory
      const isNonCodeWorkbenchEditor = isWorkbenchEditor && activeFileCategory !== 'code'
      if (isNonCodeWorkbenchEditor && selectionText) {
        appendWorkbenchAiItems(items, selectionText)
        items.push({ type: 'separator' })
      }

      // Agent 侧边栏消息区：选中内容可以回填 Agent 输入框，或投到网页平台侧边栏提问。
      // 输入控件（Composer）自身保留剪切/粘贴原生语义，不出现这两项。
      // 面板实例模型的会话键不再局限于 'ai'/'ai2'（kb-panel-{id} 多开）：
      // 以容器属性存在为命中条件，键原样传给实例 store 寻址。
      const agentInstanceEl = target.closest('[data-agent-instance]') as HTMLElement | null
      const agentInstance = agentInstanceEl?.dataset.agentInstance
      if (selectionText && !editable && agentInstance) {
        items.push({
          key: 'append_to_agent',
          label: '添加到对话',
          icon: 'annotation',
          color: 'text-emerald-500',
          action: () => {
            // 与「发送到 Agent」/ 划词胶囊同一引号包装格式
            getAgentSessionStore(agentInstance as AgentInstanceKey).getState().appendPromptText(formatCompanionQuote(selectionText))
            window.requestAnimationFrame(() => {
              const textarea = agentInstanceEl?.querySelector('textarea')
              if (!(textarea instanceof HTMLTextAreaElement)) return
              textarea.focus()
              textarea.setSelectionRange(textarea.value.length, textarea.value.length)
            })
          }
        })
        items.push({
          key: 'ask_in_webview',
          label: '在侧边聊天中提问',
          icon: 'chat',
          color: 'text-blue-500',
          action: () => {
            // 目标解析收敛为路由：AI 面板矩阵定位（主栏零打扰），没有则副栏创建
            const targetPanel = useWorkbenchStore.getState().routeKbPanel('ai')
            requestAskWebview({ text: selectionText, target: targetPanel })
          }
        })
        items.push({ type: 'separator' })
      }

      if (selectionText || editable) {
        items.push({
          key: 'copy',
          label: '复制',
          icon: 'content_copy',
          shortcut: `${cmdOrCtrl}C`,
          disabled: !selectionText && !editable,
          action: async () => {
            if (selectionText) {
              await navigator.clipboard.writeText(selectionText)
              return
            }
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
              const start = target.selectionStart ?? 0
              const end = target.selectionEnd ?? target.value.length
              const text = start !== end ? target.value.slice(start, end) : target.value
              if (text) await navigator.clipboard.writeText(text)
              return
            }
            const text = target.innerText || target.textContent || ''
            if (text) await navigator.clipboard.writeText(text)
          }
        })
      }

      if (editable) {
        if (items.length > 0) items.push({ type: 'separator' })
        items.push({
          key: 'cut',
          label: '剪切',
          icon: 'content_cut',
          shortcut: `${cmdOrCtrl}X`,
          action: () => {
            document.execCommand('cut')
          }
        })
        items.push({
          key: 'paste',
          label: '粘贴',
          icon: 'content_paste',
          shortcut: `${cmdOrCtrl}V`,
          action: async () => {
            try {
              const text = await navigator.clipboard.readText()
              if (!text) return
              if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
                target.focus()
                const start = target.selectionStart ?? target.value.length
                const end = target.selectionEnd ?? target.value.length
                target.setRangeText(text, start, end, 'end')
                target.dispatchEvent(new Event('input', { bubbles: true }))
                return
              }
              if (target.isContentEditable) {
                target.focus()
                document.execCommand('insertText', false, text)
              }
            } catch (err) {
              console.error('[ContextMenu] 粘贴失败:', err)
            }
          }
        })
        items.push({
          key: 'select_all',
          label: '全选',
          icon: 'select_all',
          shortcut: `${cmdOrCtrl}A`,
          action: () => {
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
              target.select()
              return
            }
            if (target.isContentEditable) {
              document.execCommand('selectAll')
            }
          }
        })
      }

      if (linkEl?.href) {
        if (items.length > 0) items.push({ type: 'separator' })
        items.push({
          key: 'copy_link',
          label: '复制链接',
          icon: 'link',
          action: () => {
            void navigator.clipboard.writeText(linkEl.href)
          }
        })
      }

      if (imgEl?.src) {
        if (items.length > 0) items.push({ type: 'separator' })
        const inComposerImages = Boolean(imgEl.closest('[data-agent-composer-images]'))
        const inHistoryImages = Boolean(imgEl.closest('[data-agent-history-images]'))
        if (inHistoryImages) {
          items.push({
            key: 'attach_image_to_agent',
            label: '添加到当前输入框',
            icon: 'annotation',
            color: 'text-blue-500',
            action: () => {
              const mimeMatch = imgEl.src.match(/^data:([^;]+);/i)
              const hostInstance = imgEl.closest('[data-agent-instance]') as HTMLElement | null
              const instanceKey: AgentInstanceKey = hostInstance?.dataset.agentInstance || 'ai'
              getAgentSessionStore(instanceKey).getState().addImageAttachment({
                dataUrl: imgEl.src,
                mimeType: mimeMatch?.[1] || 'image/png',
                name: 'image'
              })
            }
          })
        } else if (!inComposerImages) {
          // 自由工作台无侧边 AI 栏：隐藏"发送到 AI 侧边栏"，避免静默失效
          const hideSidebarTarget = useAppStore.getState().productMode === 'free_workbench'
          if (!hideSidebarTarget) {
          items.push({
            key: 'send_image_to_ai',
            label: '发送到 AI 侧边栏',
            icon: 'send',
            color: 'text-blue-500',
            action: () => {
              requestSendImageToAi({ srcURL: imgEl.src })
            }
          })
          }
        }
        items.push({
          key: 'copy_image',
          label: '复制图片',
          icon: 'image',
          action: async () => {
            try {
              if (imgEl.src.startsWith('workbench-file://') && imgEl.naturalWidth > 0) {
                // 走主进程 copyImageAt，保留原图编码
                const rect = imgEl.getBoundingClientRect()
                const x = rect.left + rect.width / 2
                const y = rect.top + rect.height / 2
                const result = await window.api?.workbench?.copyHtmlImageAt?.(x, y)
                if (result?.success) return
              }
              await copyImageElementToClipboard(imgEl)
            } catch (err) {
              console.error('[ContextMenu] 复制图片失败:', err)
            }
          }
        })
        items.push({
          key: 'save_image',
          label: '图片另存为...',
          icon: 'download',
          action: () => {
            const workspacePath = useWorkbenchStore.getState().workspacePath || undefined
            void window.api?.saveImageFromURL?.(imgEl.src, workspacePath)
          }
        })
      }

      if (!items.length) {
        closeMenu()
        return
      }

      e.preventDefault()
      setMenuState({
        visible: true,
        x: e.clientX,
        y: e.clientY,
        items,
        workbenchStyle: isNonCodeWorkbenchEditor
      })
    }

    document.addEventListener('contextmenu', handleDomContextMenu)
    return () => {
      document.removeEventListener('contextmenu', handleDomContextMenu)
    }
  }, [closeMenu])

  // 4. 点击外部、窗口失焦、按下 Esc 键关闭菜单
  useEffect(() => {
    if (!menuState.visible) return

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeMenu()
    }
    const handleBlur = (): void => closeMenu()

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('blur', handleBlur)
    window.addEventListener('resize', closeMenu)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('blur', handleBlur)
      window.removeEventListener('resize', closeMenu)
    }
  }, [menuState.visible, closeMenu])

  // 点击菜单项
  const handleItemClick = useCallback(
    (item: ExtendedMenuItem) => {
      if (item.disabled) return
      // 浏览器面板剪藏动作：渲染层接管交互式流程（目标选择/工作区两级菜单），
      // 不委托主进程一次性动作。URL 用菜单透传的右键页面地址（剪藏引擎是全新抓取，
      // 与右键所在帧无关）。
      if ((item.key === 'clip_send' || item.key === 'clip_save_note') && menuState.pageURL) {
        closeMenu()
        window.dispatchEvent(
          new CustomEvent<WebClipStartFlowDetail>(WEBCLIP_START_FLOW_EVENT, {
            detail: {
              action: item.key === 'clip_send' ? 'send' : 'note',
              url: menuState.pageURL,
              x: menuState.x,
              y: menuState.y
            }
          })
        )
        return
      }
      closeMenu()

      if (item.action) {
        item.action()
        return
      }

      if (menuState.wcId !== undefined) {
        void window.api?.executeWebviewContextMenuAction?.({
          wcId: menuState.wcId,
          actionKey: item.key
        })
      }
    },
    [closeMenu, menuState.wcId]
  )

  // 坐标边界检测
  const menuPosition = useMemo(() => {
    const menuWidth = 208
    const itemHeight = 36
    const separatorHeight = 9
    const estimatedHeight =
      menuState.items.reduce(
        (acc, it) => acc + (isSeparator(it) ? separatorHeight : itemHeight),
        0
      ) + 16

    const left = Math.max(8, Math.min(menuState.x, window.innerWidth - menuWidth - 8))
    const top = Math.max(8, Math.min(menuState.y, window.innerHeight - estimatedHeight - 8))
    return { x: left, y: top }
  }, [menuState.x, menuState.y, menuState.items])

  // 自由工作台伴读菜单：独立于条目式菜单渲染（遮罩/边界/二级菜单自管）
  if (freeMenu) {
    const fwState = useFreeWorkbenchStore.getState()
    const filePanes = selectOrderedPanes({ layout: fwState.layout, panes: fwState.panes }).filter(
      (p) => p.type === 'file'
    )
    const targetPaneId = filePanes[0]?.id
    const executeEntry = (key: string): void => {
      void window.api?.executeWebviewContextMenuAction?.({
        wcId: freeMenu.wcId,
        actionKey: key,
        ...(targetPaneId ? { data: { targetPaneId } } : {})
      })
    }
    // 「加入导图」与文件面板解耦：mindmap 条目不进 extraEntries（extraEntries 依赖 file 面板存在），
    // 改经 onMindmap 通道渲染。主进程对该 wcId 采集页面身份后投递 mindmaps:selection 总线，
    // MindmapWorkspace 按 webContentsId 消费——有导图面板时插入当前图/新建图，没有时静默丢弃。
    const hasMindmapEntry = freeMenu.entries.some((entry) => entry.key === 'mindmap')
    const mindmapTargetPanes = selectOrderedPanes({ layout: fwState.layout, panes: fwState.panes }).filter(
      (p) => p.type === 'mindmap'
    )
    const insertSelectionToMindmap = (): void => {
      // 优先主进程链路（带 URL/标题身份）；webContents 已销毁时静默失败，与标注/摘录一致。
      void window.api?.executeWebviewContextMenuAction?.({
        wcId: freeMenu.wcId,
        actionKey: 'mindmap'
      })
    }
    return (
      <CompanionMenu
        host={freeCompanionHost}
        x={freeMenu.x}
        y={freeMenu.y}
        text={freeMenu.text}
        showWorkspaceEntries={filePanes.length > 0}
        extraEntries={
          filePanes.length > 0
            ? freeMenu.entries
                .filter((entry) => entry.key !== 'mindmap')
                .map((entry) => ({
                  ...entry,
                  onClick: entry.run ? entry.run : () => executeEntry(entry.key)
                }))
            : []
        }
        onMindmap={hasMindmapEntry && mindmapTargetPanes.length > 0 ? insertSelectionToMindmap : undefined}
        onClose={closeMenu}
      />
    )
  }

  if (!menuState.visible || !menuState.items.length) return null

  return (
    <>
      {/* 全屏透明捕获遮罩，覆盖在 webview 和 DOM 上，点击任意处关闭菜单 */}
      <div
          className="fixed inset-0 z-40 bg-transparent no-drag"
        onMouseDown={closeMenu}
        onContextMenu={(e) => {
          e.preventDefault()
          closeMenu()
        }}
      />

      {/* 自绘上下文菜单浮层 */}
      <div
        key={`${menuState.x}-${menuState.y}-${menuState.items.length}`}
        className={`fixed z-50 select-none context-menu-animate ${
          menuPosition.y < menuState.y - 8 ? 'context-menu-animate-up ' : ''
        }${
          menuState.workbenchStyle
            ? 'min-w-[190px] py-1.5 md-solid-menu rounded-xl text-sm'
            : 'w-52 rounded-2xl liquid-glass-menu p-1.5'
        }`}
        style={{ left: menuPosition.x, top: menuPosition.y }}
        onMouseDown={(e) => e.stopPropagation()}
        role="menu"
      >
        {menuState.items.map((item, idx) => {
          if (isSeparator(item)) {
            return (
              <div
                key={`sep-${idx}`}
                className={`my-1 border-t ${
                  menuState.workbenchStyle
                    ? 'border-black/5 dark:border-white/5'
                    : 'border-gray-100 dark:border-gray-700/60 mx-1'
                }`}
                role="separator"
              />
            )
          }

          return (
            <button
              key={item.key}
              disabled={item.disabled}
              role="menuitem"
              onMouseDown={(e) => {
                e.stopPropagation()
                e.preventDefault()
                handleItemClick(item)
              }}
              className={
                menuState.workbenchStyle
                  ? `group w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary transition-colors ${
                      item.disabled
                        ? 'opacity-40 cursor-not-allowed'
                        : 'hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer'
                    }`
                  : `group w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-xs sm:text-sm text-text-primary transition-all duration-150 ${
                      item.disabled
                        ? 'opacity-40 cursor-not-allowed'
                        : 'hover:bg-primary-fill/10 hover:text-primary active:scale-[0.98] cursor-pointer'
                    }`
              }
            >
              <AppIcon
                name={item.icon}
                size={menuState.workbenchStyle ? 19 : 18}
                className={
                  menuState.workbenchStyle
                    ? `shrink-0 ${item.color ?? 'text-text-secondary'}`
                    : 'text-text-secondary group-hover:text-primary transition-colors shrink-0'
                }
              />
              <span className={menuState.workbenchStyle ? 'font-medium' : 'flex-1 text-left font-medium truncate'}>
                {item.label}
              </span>
              {item.shortcut && !menuState.workbenchStyle && (
                <span className="text-caption font-mono text-text-secondary/60 group-hover:text-primary/70 tracking-wider">
                  {item.shortcut}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </>
  )
}
