import { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle, type DragEvent } from 'react'
import { useAppStore, DEEP_RESEARCH_UNSUPPORTED_ERROR } from '../store/appStore'
import TaskModePanel from './modes/TaskModePanel'
import DebateModePanel from './modes/DebateModePanel'
import { AppIcon } from './icons/AppIcon'

/** 辩论轮次 stepper：input + 减号 + 加号；非 idle 置灰禁用但不消失 */
function DebateRoundStepper(): JSX.Element {
  const totalRounds = useAppStore((s) => s.debateTotalRounds)
  const setDebateTotalRounds = useAppStore((s) => s.setDebateTotalRounds)
  const phase = useAppStore((s) => s.debateState.phase)
  const disabled = phase !== 'idle'
  return (
    <div className={`flex flex-col items-center justify-center gap-2 text-xs font-medium ${disabled ? 'opacity-45 pointer-events-none' : 'text-text-secondary hover:text-primary'}`}>
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => setDebateTotalRounds(totalRounds - 1)}
          disabled={disabled}
          className="w-7 h-7 rounded-full glass-panel shadow-soft flex items-center justify-center border border-transparent hover:border-blue-200 dark:hover:border-blue-400/30 disabled:cursor-not-allowed"
        >
          <AppIcon name="remove" size={16} />
        </button>
        <input
          type="number"
          min={1}
          max={10}
          value={totalRounds}
          disabled={disabled}
          onChange={(e) => setDebateTotalRounds(parseInt(e.target.value, 10) || 1)}
          className="w-12 text-center bg-transparent border-0 focus:ring-0 focus:outline-none text-text-primary font-bold disabled:cursor-not-allowed"
        />
        <button
          onClick={() => setDebateTotalRounds(totalRounds + 1)}
          disabled={disabled}
          className="w-7 h-7 rounded-full glass-panel shadow-soft flex items-center justify-center border border-transparent hover:border-blue-200 dark:hover:border-blue-400/30 disabled:cursor-not-allowed"
        >
          <AppIcon name="add" size={16} />
        </button>
      </div>
      <span>辩论轮次</span>
    </div>
  )
}

interface ControlBarProps {
  onGenerateReport: () => void
}

export interface ControlBarRef {
  setMessage: (message: string) => void
  showNotification: (type: 'success' | 'error' | 'info', message: string, autoHide?: number) => void
  clearNotification: () => void
}

const ControlBar = forwardRef<ControlBarRef, ControlBarProps>(
  function ControlBar({ onGenerateReport }, ref) {
    const [message, setMessage] = useState('')
    const historySaveError = useAppStore(state => state.historySaveError)
    const [isActivatingResearch, setIsActivatingResearch] = useState(false)
    const [isCancellingResearch, setIsCancellingResearch] = useState(false)
    const [notification, setNotification] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null)
    const [isFileDragOver, setIsFileDragOver] = useState(false)
    const dragCounterRef = useRef(0)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const [isNewChatLoading, setIsNewChatLoading] = useState(false)
    const notificationTimeoutRef = useRef<NodeJS.Timeout | null>(null)

    // 用于追踪输入法状态（必须在 handleKeyDown 之前定义）
    const isComposingRef = useRef(false)

    const productMode = useAppStore((s) => s.productMode)
    const debateState = useAppStore((s) => s.debateState)
    const {
      sendMessageToAll,
      insertTextToAll,
      clearInputToAll,
      uploadFileToAll,
      enableDeepResearchForAll,
      disableDeepResearchForAll,
      isSending,
      lastSendResults,
      models,
      textInserted,
      setTextInserted,
      isUploading,
      isDeepResearch,
      setDeepResearch,
      isImageGeneration,
      setImageGeneration,
      triggerNativeDownloads,
      webviewRefs
    } = useAppStore()

    const clearNotification = () => {
      if (notificationTimeoutRef.current) {
        clearTimeout(notificationTimeoutRef.current)
        notificationTimeoutRef.current = null
      }
      setNotification(null)
    }

    const showNotification = (type: 'success' | 'error' | 'info', msg: string, autoHide: number = 4000) => {
      if (notificationTimeoutRef.current) {
        clearTimeout(notificationTimeoutRef.current)
      }

      setNotification({ type, message: msg })

      if (autoHide > 0) {
        notificationTimeoutRef.current = setTimeout(() => {
          setNotification(null)
          notificationTimeoutRef.current = null
        }, autoHide)
      }
    }

    // 切换产品模式时立即清除残留通知（如辩论结束 toast 泄漏到其他模式）。
    // 仅依赖 productMode：clearNotification 每次渲染重建，不应入 deps，否则每次渲染都清通知。
    useEffect(() => {
      clearNotification()
    }, [productMode])

    const hasFileInDragEvent = (event: DragEvent): boolean => {
      const types = Array.from(event.dataTransfer?.types || [])
      if (types.includes('Files')) return true

      const items = Array.from(event.dataTransfer?.items || [])
      return items.some((item) => item.kind === 'file')
    }

    const handleFileDrop = async (event: DragEvent): Promise<void> => {
      event.preventDefault()
      event.stopPropagation()
      dragCounterRef.current = 0
      setIsFileDragOver(false)

      if (isSending || isUploading) {
        showNotification('info', '正在处理任务，请稍后再试')
        return
      }

      const files = Array.from(event.dataTransfer?.files || [])
      if (files.length === 0) return

      const file = files[0]
      if (!window.api?.createTempUploadFile || !window.api?.cleanupUploadTemp) {
        showNotification('error', 'API 不可用')
        return
      }

      if (files.length > 1) {
        showNotification('info', `检测到 ${files.length} 个文件，将上传第 1 个`)
      } else {
        showNotification('info', '正在读取拖拽文件...')
      }

      let fileData: NonNullable<Awaited<ReturnType<typeof window.api.createTempUploadFile>>['data']>
      try {
        const fileBuffer = await file.arrayBuffer()
        const tempResult = await window.api.createTempUploadFile({
          fileName: file.name,
          mimeType: file.type || undefined,
          data: fileBuffer
        })
        if (!tempResult.success || !tempResult.data) {
          showNotification('error', `准备拖拽文件失败: ${tempResult.error || '未知错误'}`)
          return
        }
        fileData = tempResult.data
      } catch (error) {
        showNotification('error', `读取拖拽文件失败: ${String(error)}`)
        return
      }

      showNotification('info', `正在上传 ${fileData.fileName} 到所有模型...`)

      let results: Awaited<ReturnType<typeof uploadFileToAll>>
      try {
        results = await uploadFileToAll(fileData)
      } finally {
        await window.api.cleanupUploadTemp(fileData.filePath)
      }

      const successCount = results.filter(r => r.success).length
      const failCount = results.filter(r => !r.success).length

      if (failCount === 0) {
        showNotification('success', `文件已上传到 ${successCount} 个模型`)
      } else if (successCount === 0) {
        const failed = results
          .filter(r => !r.success)
          .map(r => {
            const name = models.find(m => m.id === r.modelId)?.name || r.modelId
            const err = (r.error || '').toString().slice(0, 120)
            return err ? `${name}: ${err}` : name
          })
          .join(' | ')
        showNotification('error', failed ? `所有模型上传失败：${failed}` : '所有模型上传失败')
      } else {
        const failedModels = results
          .filter(r => !r.success)
          .map(r => models.find(m => m.id === r.modelId)?.name || r.modelId)
          .join(', ')
        showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failedModels})`)
      }
    }

    useImperativeHandle(ref, () => ({
      setMessage: (msg: string) => {
        setMessage(msg)
        setTimeout(() => {
          textareaRef.current?.focus()
        }, 100)
      },
      showNotification: (type: 'success' | 'error' | 'info', msg: string, autoHide?: number) => {
        showNotification(type, msg, autoHide)
      },
      clearNotification: () => {
        clearNotification()
      }
    }))

    useEffect(() => {
      const handlePaste = async (event: ClipboardEvent): Promise<void> => {
        if (isSending || isUploading) return

        const clipboardData = event.clipboardData
        if (!clipboardData) return

        const items = Array.from(clipboardData.items)
        const imageItem = items.find((item) => item.type.startsWith('image/'))

        if (!imageItem) {
          return
        }

        // 阻止默认行为，防止图片被插入到输入框
        event.preventDefault()

        if (!window.api?.readClipboardImage) {
          showNotification('error', '剪贴板图片读取 API 不可用')
          return
        }

        showNotification('info', '正在读取剪贴板图片...')

        const result = await window.api.readClipboardImage()
        if (!result.success || !result.data) {
          showNotification('error', `读取剪贴板图片失败: ${result.error}`)
          return
        }

        const fileData = result.data
        showNotification('info', `正在上传 ${fileData.fileName} 到所有模型...`)

        try {
          const results = await uploadFileToAll(fileData)

          const successCount = results.filter(r => r.success).length
          const failCount = results.filter(r => !r.success).length

          if (failCount === 0) {
            showNotification('success', `图片已粘贴并上传到 ${successCount} 个模型`)
          } else if (successCount === 0) {
            const failed = results
              .filter(r => !r.success)
              .map(r => {
                const name = models.find(m => m.id === r.modelId)?.name || r.modelId
                const err = (r.error || '').toString().slice(0, 120)
                return err ? `${name}: ${err}` : name
              })
              .join(' | ')
            showNotification('error', failed ? `所有模型上传失败：${failed}` : '所有模型上传失败')
          } else {
            const failedModels = results
              .filter(r => !r.success)
              .map(r => models.find(m => m.id === r.modelId)?.name || r.modelId)
              .join(', ')
            showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failedModels})`)
          }
        } finally {
          // 上传完成（成功或失败）后清理 paste 临时目录，避免 %TEMP% 堆积 multideck-paste-*
          const pasteFilePath = fileData.filePath
          if (pasteFilePath) window.api?.cleanupPasteTemp?.(pasteFilePath)
        }
      }

      window.addEventListener('paste', handlePaste)
      return () => {
        window.removeEventListener('paste', handlePaste)
      }
    }, [isSending, isUploading, uploadFileToAll, models, showNotification])

    useEffect(() => {
      if (lastSendResults.length > 0 && !isSending) {
        const successCount = lastSendResults.filter(r => r.success).length
        const failCount = lastSendResults.filter(r => !r.success).length

        if (failCount === 0) {
          showNotification('success', `消息已发送到 ${successCount} 个模型`)
        } else if (successCount === 0) {
          showNotification('error', '所有模型发送失败')
        } else {
          const failedModels = lastSendResults
            .filter(r => !r.success)
            .map(r => models.find(m => m.id === r.modelId)?.name || r.modelId)
            .join(', ')
          showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failedModels})`)
        }
      }
    }, [lastSendResults, isSending, models])

    const handleSend = useCallback(async (): Promise<void> => {
      if (!message.trim() || isSending) return

      let messageToSend = message.trim()
      if (isImageGeneration) {
        messageToSend = `请严格按照以下要求生成一张或多张高质量图片：\n\n${messageToSend}`
      }

      if (!textInserted) {
        const results = await insertTextToAll(messageToSend)
        const successCount = results.filter(r => r.success).length

        if (successCount > 0) {
          showNotification('success', `文字已输入到 ${successCount} 个模型的输入框，按 Enter 确认发送`)
          setTimeout(() => {
            textareaRef.current?.focus()
          }, 100)
        } else {
          showNotification('error', '输入文字失败，请重试')
        }
        return
      }

      setMessage('')
      setTextInserted(false)

      await sendMessageToAll(messageToSend)
      textareaRef.current?.focus()
    }, [message, isSending, textInserted, isImageGeneration, insertTextToAll, sendMessageToAll, setMessage, setTextInserted, showNotification])

    // 一键下载所有窗口生图
    // 时序：dryRun 收集 wcId → 主进程 prepare（建 ctx + 弹目录）→ 真点击 → wait 等回执
    // ctx 必须先于点击建立，否则 will-download 早于 ctx 触发会放行弹系统框
    const handleDownloadAllImages = async () => {
      try {
        const readiness = await triggerNativeDownloads(true)
        const items = readiness
          .filter(r => r.clicked > 0 && r.wcId != null)
          .map(r => ({ modelId: r.modelId, wcId: r.wcId as number, clicked: r.clicked }))
        const noImageCount = readiness.length - items.length
        if (items.length === 0) {
          showNotification('info', '未检测到生图（或该平台不支持一键下载按钮）')
          return
        }
        const prep = await window.api?.triggerNativeDownloads?.({ items })
        if (!prep?.success) {
          showNotification('error', prep?.error || '下载失败')
          return
        }
        const wcIds = prep.data?.wcIds ?? []
        await triggerNativeDownloads(false)
        const res = await window.api?.waitNativeDownloads?.({ wcIds })
        if (!res?.success) {
          showNotification('error', res?.error || '下载失败')
          return
        }
        const saved = (res.data?.perModel ?? []).reduce((s, p) => s + p.saved, 0)
        const failed = (res.data?.perModel ?? []).reduce((s, p) => s + p.failed, 0)
        const errList = (res.data?.perModel ?? []).flatMap(p => p.errors ?? []).filter(Boolean)
        const errHint = errList.length ? `（${errList.slice(0, 2).join('；')}${errList.length > 2 ? ` 等${errList.length}条` : ''}）` : ''
        showNotification(
          saved && !failed ? 'success' : 'info',
          `已下载 ${saved} 张${failed ? `，失败 ${failed} 张` : ''}${noImageCount ? `，${noImageCount} 个窗口未触发` : ''}${errHint}`,
          6000
        )
      } catch (error) {
        showNotification('error', `下载异常: ${String(error)}`)
      }
    }

    useEffect(() => {
      if (!textInserted) {
        return
      }

      const handleGlobalKeyDown = (e: KeyboardEvent): void => {
        const activeElement = document.activeElement
        const isTextareaFocused = activeElement === textareaRef.current ||
          (textareaRef.current && textareaRef.current.contains(activeElement as Node))

        if (!isTextareaFocused) {
          return
        }

        if (isComposingRef.current) {
          return
        }

        // Enter 键确认发送，Shift+Enter 不做任何操作（因为此时是只读状态）
        if (e.key === 'Enter' && !e.shiftKey && !isSending && message.trim()) {
          e.preventDefault()
          e.stopPropagation()
          handleSend()
        }
      }

      window.addEventListener('keydown', handleGlobalKeyDown, true)
      return () => {
        window.removeEventListener('keydown', handleGlobalKeyDown, true)
      }
    }, [textInserted, isSending, handleSend, message])

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
      if (isComposingRef.current) {
        return
      }

      // Enter 发送消息，Shift+Enter 换行
      // 支持两种状态：1. 未输入文字时，Enter 先输入文字；2. 已输入文字时，Enter 确认发送
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    }

    // 注意：完全禁用动态高度调整，使用固定高度，避免干扰 Electron 中的 IME
    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>): void => {
      if (textInserted) {
        return
      }

      const newValue = e.target.value
      setMessage(newValue)
    }

    const handleCancel = async (): Promise<void> => {
      setTextInserted(false)

      await clearInputToAll()

      textareaRef.current?.focus()

      showNotification('info', '已取消，可以继续编辑')
    }

    // 处理文件选择和上传
    const handleFileSelect = async (): Promise<void> => {
      if (!window.api?.selectFile || !window.api?.getFileInfo) {
        showNotification('error', 'API 不可用')
        return
      }

      // 选择文件
      const filePath = await window.api.selectFile()
      if (!filePath) return

      showNotification('info', '正在获取文件信息...')

      const infoResult = await window.api.getFileInfo(filePath)
      if (!infoResult.success || !infoResult.data) {
        showNotification('error', `获取文件信息失败: ${infoResult.error}`)
        return
      }

      const fileData = infoResult.data
      showNotification('info', `正在上传 ${fileData.fileName} 到所有模型...`)

      // 上传到所有模型
      const results = await uploadFileToAll(fileData)
      console.warn('[Upload] uploadFileToAll results:', results)

      // 统计结果
      const successCount = results.filter(r => r.success).length
      const failCount = results.filter(r => !r.success).length

      if (failCount === 0) {
        showNotification('success', `文件已上传到 ${successCount} 个模型`)
      } else if (successCount === 0) {
        const failed = results
          .filter(r => !r.success)
          .map(r => {
            const name = models.find(m => m.id === r.modelId)?.name || r.modelId
            const err = (r.error || '').toString().slice(0, 120)
            return err ? `${name}: ${err}` : name
          })
          .join(' | ')
        showNotification('error', failed ? `所有模型上传失败：${failed}` : '所有模型上传失败')
      } else {
        const failedModels = results
          .filter(r => !r.success)
          .map(r => models.find(m => m.id === r.modelId)?.name || r.modelId)
          .join(', ')
        showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failedModels})`)
      }
    }

    // 开启新对话
    const handleNewChat = async (): Promise<void> => {
      if (isNewChatLoading) return
      const { setNewSession } = useAppStore.getState()
      setMessage('')
      setTextInserted(false)
      setDeepResearch(false) // 重置深度研究状态
      setImageGeneration(false) // 重置 AI 生图状态
      setNewSession(true) // 显式标记开启新会话
      const uniqueRefs = Array.from(new Set(webviewRefs.values()))
      if (uniqueRefs.length === 0) {
        showNotification('error', '未找到可用的模型窗口')
        return
      }
      setIsNewChatLoading(true)
      showNotification('info', '正在重新加载模型的初始页面...')
      try {
        const results = await Promise.all(uniqueRefs.map(ref => ref.resetToInitial()))
        const successCount = results.filter(r => r.success).length
        const failCount = results.length - successCount
        if (failCount === 0) {
          showNotification('success', `已重新加载 ${successCount} 个模型初始页面`)
        } else if (successCount === 0) {
          showNotification('error', '所有模型重新加载失败')
        } else {
          showNotification('info', `${successCount} 个成功，${failCount} 个失败`)
        }
      } catch (error) {
        showNotification('error', '重新加载时发生错误')
      } finally {
        setIsNewChatLoading(false)
      }
    }

    return (
      <footer className="mt-0 mx-auto flex flex-col gap-4 w-full max-w-7xl">
        {/* 控制栏主体 */}
        <div className="relative flex items-center gap-6">
          {/* 左侧：功能按钮 */}
          <div className="flex items-center gap-6 shrink-0">
            {productMode === 'debate' ? (
              <DebateRoundStepper />
            ) : (
              <>
                {/* AI 生图切换 */}
                <button
                  onClick={() => {
                    if (isImageGeneration) {
                      setImageGeneration(false)
                      showNotification('info', '已关闭 AI 生图模式')
                    } else {
                      // 互斥逻辑：如果当前开启了深度研究，先关闭深度研究
                      if (isDeepResearch) {
                        setIsCancellingResearch(true)
                        showNotification('info', '正在切换至 AI 生图模式（关闭深度研究）...')
                        disableDeepResearchForAll().catch(error => console.error('自动关闭深度研究失败:', error)).finally(() => {
                          setDeepResearch(false)
                          setIsCancellingResearch(false)
                        })
                      }
                      setImageGeneration(true)
                      showNotification('success', '已启用 AI 生图模式（提示词自动增强）')
                    }
                  }}
                  disabled={textInserted || isSending || isActivatingResearch || isCancellingResearch}
                  className="flex flex-col items-center justify-center gap-2 text-xs font-medium text-text-secondary hover:text-primary group transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span
                    className={`flex items-center justify-center w-10 h-10 rounded-full border shadow-soft transition-all duration-200 ${isImageGeneration
                      ? 'bg-blue-50/80 text-primary border-blue-200 scale-105 glass-panel dark:border-blue-400/30 dark:bg-blue-500/15 dark:text-blue-300'
                      : 'glass-panel border-transparent group-hover:bg-blue-50/50 group-hover:text-primary group-hover:border-blue-200 dark:group-hover:border-blue-400/30 dark:group-hover:bg-blue-500/10 dark:group-hover:text-blue-300'
                      }`}
                  >
                    <AppIcon name="image" size={24} />
                  </span>
                  <span className={isImageGeneration ? 'text-primary' : ''}>
                    AI 生图
                  </span>
                </button>

                {/* 深度研究切换 */}
                <button
                  onClick={async () => {
                    if (isDeepResearch) {
                      setIsCancellingResearch(true)
                      showNotification('info', '正在关闭深度研究模式...')
                      try {
                        const results = await disableDeepResearchForAll()
                        const actionableResults = results.filter(r => r.error !== DEEP_RESEARCH_UNSUPPORTED_ERROR)
                        if (actionableResults.length === 0) {
                          setDeepResearch(false)
                          showNotification('info', '当前页面模型不支持深度研究，无需关闭')
                          return
                        }
                        const successCount = results.filter(r => r.success).length
                        if (successCount > 0) {
                          setDeepResearch(false)
                          showNotification('success', `已在 ${successCount} 个模型中关闭深度研究`)
                        } else {
                          // 关闭失败时，也将按钮状态置为 false，让用户可以重新点击
                          setDeepResearch(false)
                          showNotification('info', '未检测到取消按钮，已手动关闭')
                        }
                      } catch (error) {
                        console.error('关闭深度研究失败:', error)
                        // 发生错误时，也重置按钮状态，让用户可以重新尝试
                        setDeepResearch(false)
                        showNotification('error', '关闭深度研究模式时发生错误')
                      } finally {
                        setIsCancellingResearch(false)
                      }
                      return
                    }

                    // 互斥逻辑：如果当前开启了AI生图，直接关闭AI生图
                    if (isImageGeneration) {
                      setImageGeneration(false)
                      showNotification('info', '正在切换至深度研究模式（已关闭 AI 生图）...')
                    }

                    // 如果当前是关闭状态，点击则开启
                    // 1. 设置为"正在激活"状态，并禁用按钮防止重复点击
                    setIsActivatingResearch(true)
                    showNotification('info', '正在启用深度研究模式...')

                    try {
                      // 2. 尝试在各 webview 中激活
                      const results = await enableDeepResearchForAll()
                      const actionableResults = results.filter(r => r.error !== DEEP_RESEARCH_UNSUPPORTED_ERROR)
                      if (actionableResults.length === 0) {
                        setDeepResearch(false)
                        showNotification('info', '当前页面模型不支持深度研究')
                        return
                      }
                      const successCount = results.filter(r => r.success).length

                      // 3. 只有当至少一个模型成功激活时，才将状态置为 true 并高亮按钮
                      if (successCount > 0) {
                        setDeepResearch(true)
                        showNotification('success', `已在 ${successCount} 个模型中启用深度研究`)
                      } else {
                        // 如果全部失败，保持关闭状态
                        setDeepResearch(false)
                        showNotification('info', '未能自动开启深度研究，请手动操作')
                      }
                    } catch (error) {
                      console.error('开启深度研究失败:', error)
                      showNotification('error', '开启深度研究模式时发生错误')
                      setDeepResearch(false)
                    } finally {
                      // 4. 恢复按钮可点击状态
                      setIsActivatingResearch(false)
                    }
                  }}
                  disabled={textInserted || isSending || isActivatingResearch || isCancellingResearch}
                  className="flex flex-col items-center justify-center gap-2 text-xs font-medium text-text-secondary hover:text-primary group transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span
                    className={`flex items-center justify-center w-10 h-10 rounded-full border shadow-soft transition-all duration-200 ${isDeepResearch
                      ? 'bg-blue-50/80 text-primary border-blue-200 scale-105 glass-panel dark:border-blue-400/30 dark:bg-blue-500/15 dark:text-blue-300'
                      : isActivatingResearch
                        ? 'glass-panel border-gray-200 animate-pulse text-text-primary dark:border-white/15'
                        : 'glass-panel border-transparent group-hover:bg-blue-50/50 group-hover:text-primary group-hover:border-blue-200 dark:group-hover:border-blue-400/30 dark:group-hover:bg-blue-500/10 dark:group-hover:text-blue-300'
                      }`}
                  >
                    <AppIcon name={(isActivatingResearch || isCancellingResearch) ? 'sync' : 'biotech'} size={24} className={`text-2xl ${(isActivatingResearch || isCancellingResearch) ? 'animate-spin' : ''}`} />
                  </span>
                  <span className={isDeepResearch ? 'text-primary' : ''}>
                    {isActivatingResearch ? '开启中...' : isCancellingResearch ? '关闭中...' : '深度研究'}
                  </span>
                </button>

                {/* 新对话按钮 */}
                <button
                  onClick={handleNewChat}
                  disabled={isNewChatLoading}
                  className="flex flex-col items-center justify-center gap-2 text-xs font-medium text-text-secondary hover:text-primary group transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span className="flex items-center justify-center w-10 h-10 glass-panel shadow-soft rounded-full group-hover:bg-blue-50/50 group-hover:text-primary border border-transparent group-hover:border-blue-200 dark:group-hover:border-blue-400/30 dark:group-hover:bg-blue-500/10 dark:group-hover:text-blue-300 transition-all duration-200">
                    <AppIcon name={isNewChatLoading ? 'sync' : 'add'} size={24} className={`text-2xl ${isNewChatLoading ? 'animate-spin' : ''}`} />
                  </span>
                  开启新对话
                </button>
              </>
            )}
          </div>

          {/* 中间：输入框（按模式分流） */}
          {productMode === 'task_assignment' ? (
            <TaskModePanel showNotification={showNotification} />
          ) : productMode === 'debate' ? (
            <DebateModePanel showNotification={showNotification} />
          ) : (
            <div
              className={`relative flex-grow min-w-0 flex gap-4 p-3 rounded-[24px] glass-panel-heavy shadow-float focus-within:border-gray-200 focus-within:ring-1 focus-within:ring-gray-200 dark:focus-within:border-white/15 dark:focus-within:ring-white/10 ${isFileDragOver ? 'border-primary/70 ring-2 ring-primary/30 bg-blue-50/50 dark:bg-blue-500/10' : ''
                } ${message.trim() && !textInserted ? 'items-start' : 'items-center'}`}
              onDragEnter={(event) => {
                if (!hasFileInDragEvent(event)) return
                event.preventDefault()
                event.stopPropagation()
                dragCounterRef.current += 1
                setIsFileDragOver(true)
              }}
              onDragOver={(event) => {
                if (!hasFileInDragEvent(event)) return
                event.preventDefault()
                event.stopPropagation()
                setIsFileDragOver(true)
              }}
              onDragLeave={(event) => {
                if (!hasFileInDragEvent(event)) return
                event.preventDefault()
                event.stopPropagation()
                dragCounterRef.current -= 1
                if (dragCounterRef.current <= 0) {
                  dragCounterRef.current = 0
                  setIsFileDragOver(false)
                }
              }}
              onDrop={handleFileDrop}
            >
              {/* 通知弹窗 - 在输入框上方居中显示 */}
              {notification && (
                <div className={`absolute bottom-full left-1/2 transform -translate-x-1/2 mb-3 px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2 shadow-float z-50 notification-popup backdrop-blur-md transition-all ${notification.type === 'success'
                  ? 'bg-white/90 border border-green-200 text-green-700 dark:border-green-500/30 dark:bg-neutral-800/95 dark:text-green-300'
                  : notification.type === 'error'
                    ? 'bg-white/90 border border-red-200 text-red-700 dark:border-red-500/30 dark:bg-neutral-800/95 dark:text-red-300'
                    : 'bg-white/90 border border-blue-200 text-blue-700 dark:border-blue-500/30 dark:bg-neutral-800/95 dark:text-blue-300'
                  }`}>
                  <AppIcon
                    name={notification.type === 'success' ? 'check_circle' : notification.type === 'error' ? 'error' : 'info'}
                    size={16}
                    className={notification.type === 'success' ? 'text-green-500' : notification.type === 'error' ? 'text-red-500' : 'text-blue-500'}
                  />
                  <span className="whitespace-nowrap">{notification.message}</span>
                </div>
              )}
              {/* 附件按钮 */}
              <button
                onClick={handleFileSelect}
                disabled={isUploading || isSending}
                className={`transition-colors flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed self-end ${isUploading ? 'text-primary animate-pulse' : 'text-text-secondary hover:text-primary'
                  }`}
                title={isUploading ? '正在上传文件...' : '上传文件'}
              >
                <AppIcon name={isUploading ? 'upload' : 'attachment'} className={`${isUploading ? '' : '-rotate-45'}`} />
              </button>

              {/* 输入框 */}
              <textarea
                ref={textareaRef}
                value={message}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                placeholder={textInserted ? "文字已输入到所有模型，按 Enter 确认发送或点击取消" : "向 AI 模型提问..."}
                className={`flex-grow bg-transparent border-0 focus:ring-0 focus:outline-none text-text-primary placeholder-text-secondary p-0 resize-none disabled:cursor-not-allowed disabled:caret-transparent ${textInserted ? 'cursor-not-allowed caret-transparent' : ''
                  }`}
                disabled={isSending}
                readOnly={textInserted}
                rows={1}
                tabIndex={0}
                onCompositionStart={() => {
                  // 标记 IME 正在组合输入
                  isComposingRef.current = true
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false
                }}
                style={{
                  lineHeight: '24px',
                  // 使用固定高度，禁用动态调整，解决 Electron IME 问题
                  height: '72px',
                  overflowY: 'auto'
                }}
              />

              {/* 取消按钮（仅在文字已输入时显示） */}
              {textInserted && (
                <button
                  onClick={handleCancel}
                  disabled={isSending}
                  className="px-3 py-1.5 rounded-xl bg-gray-200 text-gray-600 hover:bg-gray-300 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm flex-shrink-0 self-end dark:bg-white/10 dark:text-gray-200 dark:hover:bg-white/15"
                  title="取消发送，清空所有输入框"
                >
                  取消
                </button>
              )}

              {/* 发送按钮 */}
              <button
                onClick={handleSend}
                disabled={!message.trim() || isSending}
                className={`rounded-full disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex-shrink-0 self-end ${message.trim()
                  ? textInserted
                    ? 'bg-primary-fill text-white hover:opacity-90 px-3 py-3'
                    : 'bg-primary-fill text-white hover:opacity-90 h-12 w-12 p-3'
                  : 'h-12 w-12 bg-gray-100 hover:bg-gray-200 text-text-secondary p-3 dark:bg-white/10 dark:hover:bg-white/15'
                  }`}
                title={textInserted ? '点击发送消息' : message.trim() ? '点击输入文字到所有模型' : '输入消息后点击发送'}
              >
                {isSending ? (
                  <AppIcon name="hourglass_empty" />
                ) : textInserted ? (
                  <span className="flex items-center gap-1.5 text-sm font-bold">
                    <AppIcon name="arrow_upward" />
                    <span>确认发送</span>
                  </span>
                ) : (
                  <AppIcon name="arrow_upward" />
                )}
              </button>
            </div>
          )}

          {historySaveError && <button className="text-sm text-red-600 dark:text-red-300" title={historySaveError} onClick={() => void useAppStore.getState().retryHistorySave()}>历史保存失败，点击重试</button>}
          {/* 右侧：生成总结 / 裁判评析按钮 */}
          {(() => {
            const debateDisabled = productMode === 'debate' && debateState.phase !== 'finished'
            const summaryDisabled = debateDisabled
            return (
          <button
            onClick={() => {
              if (summaryDisabled) return
              if (productMode === 'debate') {
                if (debateState.phase !== 'finished') return
                onGenerateReport()
              } else if (isImageGeneration) {
                handleDownloadAllImages()
              } else {
                onGenerateReport()
              }
            }}
            disabled={summaryDisabled}
            className={`flex-shrink-0 px-4 py-2 text-sm font-bold rounded-[24px] shadow-soft transition-opacity whitespace-nowrap flex items-center gap-2 ${
              summaryDisabled
                ? 'bg-gray-200 text-gray-400 cursor-not-allowed dark:bg-white/10 dark:text-gray-500'
                : 'bg-primary-fill text-white hover:opacity-90'
            }`}
          >
            <AppIcon name={productMode === 'debate' ? 'gavel' : isImageGeneration ? 'download' : 'auto_awesome'} size={20} />
            {productMode === 'debate' ? '裁判评析' : isImageGeneration ? '一键下载' : '生成总结'}
          </button>
            )
          })()}
        </div>
      </footer>
    )
  })

export default ControlBar
