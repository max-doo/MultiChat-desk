import { useState, type RefObject } from 'react'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import type { ModelSelector } from '../config/selectors'
import type { WebviewCardRef } from '../components/WebviewCard'
import {
  generateSendMessageScript,
  generateInsertTextScript,
  generateInsertTextAtPointScript,
  generateSendOnlyScript,
  generateClearInputScript,
  generateGetInputTextScript,
  generateEnableDeepResearchScript,
  generateDisableDeepResearchScript,
  generateEnableImageGenerationScript,
  generateDisableImageGenerationScript,
  generateExtractImagesScript,
  generateClickDownloadButtonsScript,
  generateGetLatestResponseScript,
  generateMindmapPageStateScript,
  generateFileDropPointScript,
  generateFileUploadStateScript,
  type FileUploadData
} from '../utils/webviewScripts'
import { extractGeminiCanvasContent } from '../utils/geminiCanvasExtractor'
import { extractQwenReportContent } from '../utils/qwenReportExtractor'
import { buildProbeScript, parseProbeResult, type ProbeReport, buildResearchProbeScript, parseResearchProbeResult, type ResearchProbeReport, buildPickerScript, parseDomProbeResult, type DomProbeReport, type DomProbeOptions } from '../utils/selectorDiagnostics'
import { buildActionBarProbeScript, parseActionBarProbeResult, type ActionBarProbeReport } from '../utils/selectorDiagnostics'
import { assistantReplyConfigs } from '../config/selectors'

/** 任务分配两段式发送：注入后等待 host 端延时，再点发送按钮（给千问 React 收敛窗口） */
const TWO_PHASE_SEND_DELAY_MS = 1000
const UPLOAD_READY_TIMEOUT_MS = 90_000
const UPLOAD_READY_POLL_MS = 400
const UPLOAD_READY_STABLE_CHECKS = 3
const UPLOAD_SCRIPT_TIMEOUT_MS = 5_000
const UPLOAD_DROP_TIMEOUT_MS = 15_000

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    operation.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}


// 创建 Turndown 实例用于 HTML 转 Markdown
const turndownService = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-'
})

// 使用 GFM 插件支持表格、删除线、任务列表等
turndownService.use(gfm)

interface UseWebviewActionsParams {
  webviewRef: RefObject<Electron.WebviewTag>
  id: string
  name: string
  selectors: ModelSelector | undefined
  isReady: boolean
  isLoading: boolean
  isHibernated: boolean
}

type WebviewActions = Pick<WebviewCardRef,
  | 'getWebContentsId'
  | 'getWebview'
  | 'getConversationIdentity'
  | 'sendMessage'
  | 'insertText'
  | 'insertTextAtPoint'
  | 'clearInput'
  | 'getInputText'
  | 'uploadFile'
  | 'enableDeepResearch'
  | 'disableDeepResearch'
  | 'enableImageGeneration'
  | 'disableImageGeneration'
  | 'extractGeneratedImages'
  | 'clickDownloadButtons'
  | 'getLatestResponse'
  | 'probeMessageContainer'
  | 'probeResearchMode'
  | 'probeDomStructure'
  | 'probeActionBar'
>

/** 平台网页操作；页面加载、导航和休眠由 useWebviewLifecycle 管理。 */
export function useWebviewActions({
  webviewRef, id, name, selectors, isReady, isLoading, isHibernated
}: UseWebviewActionsParams) {
  const [sendStatus, setSendStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle')
  const actions: WebviewActions = {
    getWebContentsId: () => {
      try { return webviewRef.current?.getWebContentsId() || null } catch { return null }
    },
    // 只读暴露内部 webview（Workbench 侧边栏注入按钮 / console-message 监听用）
    getWebview: () => webviewRef.current,
    getConversationIdentity: async () => {
      const webview = webviewRef.current
      if (!webview || !isReady || isHibernated) return null
      try { return await webview.executeJavaScript('({url: location.href, title: document.title})') as { url: string; title: string } }
      catch { return null }
    },
    sendMessage: async (
      message: string,
      twoPhase = false
    ): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        console.warn(`[${name}] sendMessage: webview ref 为空`)
        return { success: false, error: `Webview ref 为空` }
      }
      if (!isReady) {
        console.warn(`[${name}] sendMessage: webview 未就绪 (isReady: ${isReady}, isLoading: ${isLoading})`)
        return { success: false, error: `Webview 未就绪 (加载中: ${isLoading})` }
      }
      if (!selectors) {
        console.warn(`[${name}] sendMessage: 选择器配置不存在`)
        return { success: false, error: `选择器配置不存在` }
      }

      setSendStatus('sending')

      try {
        if (twoPhase) {
          // 两段式发送：先注入文本，等待 1000ms 给千问等平台 React 收敛，再点发送按钮
          const insertCode = generateInsertTextScript(message, id, selectors)
          const insertResult = await webview.executeJavaScript(insertCode)
          if (!insertResult?.success) {
            setSendStatus('error')
            setTimeout(() => setSendStatus('idle'), 3000)
            return { success: false, error: insertResult?.error || '注入失败' }
          }
          await new Promise((resolve) => setTimeout(resolve, TWO_PHASE_SEND_DELAY_MS))
          const sendCode = generateSendOnlyScript(id, selectors)
          const result = await webview.executeJavaScript(sendCode)
          if (result.success) {
            setSendStatus('success')
            setTimeout(() => setSendStatus('idle'), 3000)
            return { success: true }
          }
          setSendStatus('error')
          setTimeout(() => setSendStatus('idle'), 3000)
          return { success: false, error: result.error }
        }

        // 原单脚本路径（主界面 slot / summary 等默认走此路径）
        const code = generateSendMessageScript(message, id, selectors)
        const result = await webview.executeJavaScript(code)

        if (result.success) {
          setSendStatus('success')
          // 3秒后恢复状态
          setTimeout(() => setSendStatus('idle'), 3000)
          return { success: true }
        } else {
          setSendStatus('error')
          setTimeout(() => setSendStatus('idle'), 3000)
          return { success: false, error: result.error }
        }
      } catch (error) {
        console.error(`[${name}] sendMessage 异常:`, error)
        setSendStatus('error')
        setTimeout(() => setSendStatus('idle'), 3000)
        return { success: false, error: String(error) }
      }
    },

    insertText: async (message: string): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        console.warn(`[${name}] insertText: webview ref 为空`)
        return { success: false, error: `Webview ref 为空` }
      }
      if (!isReady) {
        console.warn(`[${name}] insertText: webview 未就绪 (isReady: ${isReady}, isLoading: ${isLoading})`)
        return { success: false, error: `Webview 未就绪 (加载中: ${isLoading})` }
      }
      if (!selectors) {
        console.warn(`[${name}] insertText: 选择器配置不存在`)
        return { success: false, error: `选择器配置不存在` }
      }

      try {
        const code = generateInsertTextScript(message, id, selectors)
        const result = await webview.executeJavaScript(code)
        return { success: result.success, error: result.error }
      } catch (error) {
        console.error(`[${name}] insertText 异常:`, error)
        return { success: false, error: String(error) }
      }
    },

    /**
     * 拖拽注入：在 caret/落点处插入文本，不覆盖既有草稿（markdown 块拖入场景）。
     * point 为 guest 视口坐标（宿主坐标减去 webview 元素偏移后除以 zoomFactor），
     * 缺省时按「当前光标或末尾」处理。
     */
    insertTextAtPoint: async (
      message: string,
      point?: { x: number; y: number }
    ): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        return { success: false, error: 'Webview ref 为空' }
      }
      if (!isReady) {
        return { success: false, error: 'Webview 未就绪，请等待页面加载完成' }
      }
      if (!selectors) {
        return { success: false, error: '选择器配置不存在' }
      }

      try {
        const code = generateInsertTextAtPointScript(message, id, selectors, point)
        const result = await withTimeout(
          webview.executeJavaScript(code) as Promise<{ success?: boolean; error?: string }>,
          UPLOAD_SCRIPT_TIMEOUT_MS,
          '注入超时，页面可能正在重载'
        )
        return { success: !!result?.success, error: result?.error }
      } catch (error) {
        console.error(`[${name}] insertTextAtPoint 异常:`, error)
        return { success: false, error: String(error) }
      }
    },

    clearInput: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      try {
        const code = generateClearInputScript(selectors)
        const result = await Promise.race([
          webview.executeJavaScript(code),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('执行超时')), 400))
        ])
        return { success: result.success, error: result.error }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    getInputText: async (): Promise<{ success: boolean; text?: string; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, text: '', error: 'Webview 未就绪' }
      }

      try {
        const code = generateGetInputTextScript(selectors)
        const result = await Promise.race([
          webview.executeJavaScript(code),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('执行超时')), 400))
        ])
        return { success: result.success, text: result.text || '', error: result.error }
      } catch (error) {
        console.error(`[${name}] getInputText 异常:`, error)
        return { success: false, text: '', error: String(error) }
      }
    },

    uploadFile: async (fileData: FileUploadData): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      try {
        const webContentsId = typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null
        if (!window.api?.dispatchFileDrop) {
          return { success: false, error: '缺少 dispatchFileDrop，无法拖拽上传' }
        }
        if (!fileData?.filePath) {
          return { success: false, error: '缺少 filePath，无法拖拽上传' }
        }
        if (typeof webContentsId !== 'number') {
          return { success: false, error: '无法获取 webContentsId，无法拖拽上传' }
        }

        const point = await withTimeout(
          webview.executeJavaScript(generateFileDropPointScript(selectors)),
          UPLOAD_SCRIPT_TIMEOUT_MS,
          '读取上传落点超时，页面可能正在重载'
        ) as {
          found?: boolean
          x: number
          y: number
        }
        if (!point || point.found === false) {
          return { success: false, error: '未找到可接收文件的输入区域，请确认已登录且页面已加载完成' }
        }

        const stateScript = generateFileUploadStateScript(selectors, fileData.fileName)
        let baseline: { nameMatched?: boolean; attachmentCount?: number } = {}
        try {
          baseline = (await withTimeout(
            webview.executeJavaScript(stateScript),
            UPLOAD_SCRIPT_TIMEOUT_MS,
            '读取附件基线超时'
          )) as {
            nameMatched?: boolean
            attachmentCount?: number
          }
        } catch {
          // 基线读取失败不阻断上传，后续仍以新增附件信号判断。
        }

        const dropResult = await withTimeout(
          window.api.dispatchFileDrop(webContentsId, fileData.filePath, point?.x ?? 10, point?.y ?? 10),
          UPLOAD_DROP_TIMEOUT_MS,
          '文件拖拽派发超时，请确认 AI 页面仍可交互'
        )
        if (!dropResult?.success) {
          return { success: false, error: dropResult?.error || '文件拖拽上传失败' }
        }

        const deadline = Date.now() + UPLOAD_READY_TIMEOUT_MS
        let stable = 0
        let lastReason = '未检测到本轮附件'
        while (Date.now() < deadline) {
          const state = (await withTimeout(
            webview.executeJavaScript(stateScript),
            UPLOAD_SCRIPT_TIMEOUT_MS,
            '读取附件状态超时，页面可能正在重载'
          )) as {
            found?: boolean
            busy?: boolean
            error?: string
            nameMatched?: boolean
            attachmentCount?: number
          }
          if (state?.error) {
            return { success: false, error: state.error }
          }
          const nameAppeared = state?.nameMatched === true && baseline.nameMatched !== true
          const countIncreased = (state?.attachmentCount ?? 0) > (baseline.attachmentCount ?? 0)
          const hasNewAttachment = nameAppeared || countIncreased
          stable = hasNewAttachment && !state?.busy ? stable + 1 : 0
          if (stable >= UPLOAD_READY_STABLE_CHECKS) {
            return { success: true }
          }
          lastReason = state?.busy ? '附件仍在上传或解析' : '未检测到本轮附件'
          await new Promise((resolve) => setTimeout(resolve, UPLOAD_READY_POLL_MS))
        }
        return {
          success: false,
          error: `等待附件「${fileData.fileName}」上传就绪超时（${Math.round(UPLOAD_READY_TIMEOUT_MS / 1000)} 秒）：${lastReason}`
        }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    enableDeepResearch: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      const researchMode = selectors.researchMode
      if (!researchMode || (!researchMode.button && !researchMode.steps)) {
        return { success: false, error: '此模型不支持 Deep Research' }
      }

      try {
        const code = generateEnableDeepResearchScript(researchMode)
        const result = await webview.executeJavaScript(code)
        return { success: result.success, error: result.error }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    disableDeepResearch: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      const researchMode = selectors.researchMode
      if (!researchMode || !researchMode.cancelSteps) {
        return { success: false, error: '此模型不支持取消 Deep Research' }
      }

      try {
        const code = generateDisableDeepResearchScript(researchMode)
        const result = await webview.executeJavaScript(code)
        return { success: result.success, error: result.error }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    enableImageGeneration: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      const imageGeneration = selectors.imageGeneration
      if (!imageGeneration || !imageGeneration.steps) {
        return { success: false, error: '此模型不支持 AI 生图' }
      }

      try {
        const code = generateEnableImageGenerationScript(imageGeneration)
        const result = await webview.executeJavaScript(code)
        return { success: result.success, error: result.error }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    disableImageGeneration: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { success: false, error: 'Webview 未就绪' }
      }

      const imageGeneration = selectors.imageGeneration
      if (!imageGeneration || !imageGeneration.cancelSteps) {
        return { success: false, error: '此模型不支持取消 AI 生图' }
      }

      try {
        const code = generateDisableImageGenerationScript(imageGeneration)
        const result = await webview.executeJavaScript(code)
        return { success: result.success, error: result.error }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    },

    extractGeneratedImages: async () => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { images: [], wcId: null, error: 'Webview 未就绪' }
      }
      const wcId = typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null
      try {
        const code = generateExtractImagesScript(selectors)
        const result = await webview.executeJavaScript(code)
        if (result && result.success) {
          return { images: result.images || [], wcId }
        }
        return { images: [], wcId, error: result?.error || '提取失败' }
      } catch (error) {
        return { images: [], wcId, error: String(error) }
      }
    },

    /**
     * 按平台 imageDownload.steps 触发网页内置下载（hover/click），返回 {clicked, wcId}
     * dryRun=true 时只校验配置并返回 wcId，不执行点击（主进程 ctx 必须先于点击建立）
     */
    clickDownloadButtons: async (dryRun = false): Promise<{ clicked: number; wcId: number | null; error?: string }> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return { clicked: 0, wcId: null, error: 'Webview 未就绪' }
      }
      if (!selectors.imageDownload?.steps?.length) {
        return { clicked: 0, wcId: null, error: '此模型未配置下载步骤' }
      }
      const wcId = typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null
      if (dryRun) {
        // 只校验配置 + 拿 wcId，不点击；clicked 用 1 表示"配置就绪可触发"
        return { clicked: 1, wcId, error: undefined }
      }
      try {
        const code = generateClickDownloadButtonsScript(selectors)
        const result = await webview.executeJavaScript(code)
        return { clicked: result?.clicked ?? 0, wcId, error: result?.error }
      } catch (error) {
        return { clicked: 0, wcId, error: String(error) }
      }
    },

    getLatestResponse: async (options?: { interactive?: boolean }): Promise<string> => {
      const webview = webviewRef.current
      if (!webview || !isReady || !selectors) {
        return ''
      }

      try {
        if (options?.interactive === false) {
          const state = await webview.executeJavaScript(generateMindmapPageStateScript(selectors, id))
          if (state?.busy) return '' // 页面仍在生成，不能用短暂稳定的旧文本推进任务。
        }
        if (id === 'gemini' && options?.interactive !== false) {
          const canvasContent = await extractGeminiCanvasContent(
            webview,
            window.api,
            turndownService
          )
          if (canvasContent) {
            return canvasContent
          }
          // Canvas 模式提取失败，回退到普通 DOM 爬取
        }

        if (id === 'qwen' && options?.interactive !== false) {
          const reportContent = await extractQwenReportContent(
            webview,
            window.api,
            turndownService
          )
          if (reportContent) {
            return reportContent
          }
          // 报告页未打开或提取失败，回退到普通 DOM 爬取
        }

        // assistantOnly=true：回复采集语义恒为 AI 侧；豆包等平台用户气泡与 AI 回复
        // 共用 message_text_content/md-box-root 类名，false 时 union 采到最末用户提问
        const code = generateGetLatestResponseScript(selectors, true)
        const content = await webview.executeJavaScript(code)
        if (typeof content === 'string' && content.trim()) {
          return content.trim()
        }

        return ''
      } catch (error) {
        console.error('获取回复失败:', error)
        return ''
      }
    },

    probeMessageContainer: async (): Promise<ProbeReport> => {
      const webview = webviewRef.current
      if (!webview) {
        return { ok: false, candidates: [], error: 'Webview ref 为空' }
      }
      const list = selectors?.messageContainer ?? []
      if (list.length === 0) {
        return { ok: false, candidates: [], error: '该平台无 messageContainer 配置' }
      }
      try {
        const raw = await webview.executeJavaScript(buildProbeScript(list))
        return parseProbeResult(raw)
      } catch (error) {
        return { ok: false, candidates: [], error: `页面未就绪或执行失败: ${String(error)}` }
      }
    },

    probeResearchMode: async (): Promise<ResearchProbeReport> => {
      const webview = webviewRef.current
      if (!webview) {
        return { ok: false, steps: [], error: 'Webview ref 为空' }
      }
      const steps = selectors?.researchMode?.steps ?? []
      if (steps.length === 0) {
        return { ok: false, steps: [], error: '该平台无 researchMode 配置' }
      }
      try {
        const raw = await webview.executeJavaScript(buildResearchProbeScript(steps))
        return parseResearchProbeResult(raw)
      } catch (error) {
        return { ok: false, steps: [], error: `页面未就绪或执行失败: ${String(error)}` }
      }
    },

    /**
     * dev-only：进入检拾模式，鼠标点选平台页元素后返回其 DOM 结构（祖先链 + 子树）。
     * 注入 picker 脚本（覆盖层 + 高亮 + click 选中 + Esc/超时取消），单次 executeJavaScript 往返。
     * mode 参数预留扩展（当前仅 'pick'）。
     */
    probeDomStructure: async (_mode: 'pick', opts?: DomProbeOptions): Promise<DomProbeReport> => {
      const webview = webviewRef.current
      if (!webview) {
        return { ok: false, error: 'Webview ref 为空' }
      }
      try {
        const raw = await webview.executeJavaScript(buildPickerScript(opts))
        return parseDomProbeResult(raw)
      } catch (error) {
        return { ok: false, error: `页面未就绪或执行失败: ${String(error)}` }
      }
    },

    probeActionBar: async (): Promise<ActionBarProbeReport> => {
      const webview = webviewRef.current
      if (!webview) {
        return { ok: false, error: 'Webview ref 为空' }
      }
      try {
        const cfg = assistantReplyConfigs[id] || {}
        const raw = await webview.executeJavaScript(
          buildActionBarProbeScript(id, cfg, selectors?.messageContainer ?? [])
        )
        return parseActionBarProbeResult(raw)
      } catch (error) {
        return { ok: false, error: `页面未就绪或执行失败: ${String(error)}` }
      }
    }
  }

  return { actions, sendStatus }
}
