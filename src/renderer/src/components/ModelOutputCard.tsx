import { useState, useRef, useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import type { Components } from 'react-markdown'
import { AppIcon } from './icons/AppIcon'

interface ModelOutputCardProps {
  id: string
  name: string
  logo: string
  content: string
  selected: boolean
  onToggle: () => void
  badge?: string
  onContentChange?: (newContent: string) => void
}

/**
 * 模型输出卡片组件
 * 显示单个模型的输出内容，支持勾选和展开/收起功能
 */
function ModelOutputCard({
  name,
  logo,
  content,
  selected,
  onToggle,
  badge,
  onContentChange
}: ModelOutputCardProps): JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false)
  const [shouldShowExpand, setShouldShowExpand] = useState(false)
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [editedContent, setEditedContent] = useState('')

  // 检测内容是否过长，需要显示展开按钮
  useEffect(() => {
    // 使用 ResizeObserver 监听内容区域高度变化，确保在 Markdown 渲染完成后检查
    if (!contentRef.current) return

    const checkHeight = (): void => {
      if (contentRef.current) {
        const contentHeight = contentRef.current.scrollHeight
        const maxHeight = 200 // 最大显示高度（约 8-10 行）
        setShouldShowExpand(contentHeight > maxHeight)
      }
    }

    // 立即检查一次（处理内容已存在的情况）
    checkHeight()

    // 使用 ResizeObserver 监听 DOM 尺寸变化（Markdown 渲染完成后会触发）
    const resizeObserver = new ResizeObserver(() => {
      checkHeight()
    })

    resizeObserver.observe(contentRef.current)

    // 同时使用 setTimeout 作为兜底方案，确保在异步渲染完成后也能检查
    const timeoutId = setTimeout(() => {
      checkHeight()
    }, 100)

    return () => {
      resizeObserver.disconnect()
      clearTimeout(timeoutId)
    }
  }, [content])

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current)
        toastTimeoutRef.current = null
      }
    }
  }, [])

  // 切换展开/收起状态
  const toggleExpand = (): void => {
    setIsExpanded(!isExpanded)
  }

  const showToast = (type: 'success' | 'error', message: string, autoHide: number = 2000): void => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current)
      toastTimeoutRef.current = null
    }
    setToast({ type, message })
    if (autoHide > 0) {
      toastTimeoutRef.current = setTimeout(() => {
        setToast(null)
        toastTimeoutRef.current = null
      }, autoHide)
    }
  }

  const handleCopyMarkdown = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(content)
      showToast('success', '已复制 Markdown')
    } catch (error) {
      showToast('error', '复制失败')
    }
  }

  /**
   * 自定义链接组件：处理外部链接点击，在系统默认浏览器中打开
   */
  const customLinkComponent: Components['a'] = ({ href, children, ...props }) => {
    const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
      // 如果没有 href，使用默认行为
      if (!href) return

      // 检查是否是外部链接（http/https 协议）
      const isExternalLink = href.startsWith('http://') || href.startsWith('https://')
      
      if (isExternalLink) {
        e.preventDefault()
        e.stopPropagation()
        
        // 通过 IPC 调用主进程，在新窗口中打开链接
        try {
          await window.api.openBrowserWindow(href)
          console.log('[ModelOutputCard] 打开外部链接:', href)
        } catch (error) {
          console.error('[ModelOutputCard] 打开外部链接失败:', error)
        }
      }
      // 内部链接（如锚点链接）使用默认行为
    }

    return (
      <a
        href={href}
        onClick={handleClick}
        className="text-primary no-underline hover:underline"
        {...props}
      >
        {children}
      </a>
    )
  }

  // ReactMarkdown 自定义组件配置
  const markdownComponents: Components = {
    a: customLinkComponent
  }

  return (
    <div className={`relative rounded-lg border transition-colors ${
      selected 
        ? 'bg-sidebar/50 border-primary/50' 
        : 'bg-sidebar/30 border-gray-200 dark:border-white/10'
    }`}>
      {toast && (
        <div className={`absolute top-3 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2 shadow-float z-50 notification-popup backdrop-blur-md transition-all ${
          toast.type === 'success'
            ? 'bg-white/90 border border-green-200 text-green-700 dark:border-green-500/30 dark:bg-neutral-800/95 dark:text-green-300'
            : 'bg-white/90 border border-red-200 text-red-700 dark:border-red-500/30 dark:bg-neutral-800/95 dark:text-red-300'
        }`}>
          <AppIcon name={toast.type === 'success' ? 'check_circle' : 'error'} size={16} className={`text-base flex-shrink-0 ${
 toast.type === 'success' ? 'text-green-500' : 'text-red-500'
 }`} />
          <span className="whitespace-nowrap">{toast.message}</span>
        </div>
      )}
      {/* 卡片头部 */}
      <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-white/10">
        <div className="flex items-center gap-3">
          {/* 勾选框 */}
          <button
            onClick={onToggle}
            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
              selected
                ? 'bg-primary-fill border-primary'
                : 'border-gray-500 hover:border-gray-400 dark:border-gray-500 dark:hover:border-gray-300'
            }`}
          >
            {selected && (
              <AppIcon name="check" size={14} className="text-black" />
            )}
          </button>

          {/* Logo 和名称 */}
          <img src={logo} alt={name} className="w-5 h-5" />
          <span className="font-medium text-text-primary">{name}</span>
          {badge && (
            <span className="ml-2 px-1.5 py-0.5 text-xs bg-amber-100 text-amber-700 rounded dark:bg-amber-500/15 dark:text-amber-300">
              {badge}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {onContentChange && (
            <button
              type="button"
              onClick={() => {
                if (isEditing) {
                  setIsEditing(false)
                } else {
                  setIsEditing(true)
                  setEditedContent(content === '暂无回复内容' ? '' : content)
                }
              }}
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                isEditing
                  ? 'text-primary bg-primary-fill/10'
                  : 'text-text-secondary hover:text-text-primary hover:bg-gray-100/50 dark:hover:bg-white/10'
              }`}
              title={isEditing ? '取消编辑' : '手动粘贴/编辑内容'}
              aria-label={isEditing ? '取消编辑' : '手动粘贴/编辑内容'}
            >
              <AppIcon name="edit" size={16} />
            </button>
          )}
          <button
            onClick={handleCopyMarkdown}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-gray-100/50 dark:hover:bg-white/10 transition-colors"
            title="复制 Markdown"
            aria-label="复制 Markdown"
          >
            <AppIcon name="content_copy" size={16} />
          </button>
        </div>
      </div>

      {/* 输出内容 - 使用 Markdown 渲染 */}
      <div className="p-4">
        {isEditing ? (
          <div className="flex flex-col gap-3">
            <textarea
              value={editedContent}
              onChange={(e) => setEditedContent(e.target.value)}
              placeholder="请在此处粘贴或输入内容作为爬取兜底..."
              className="w-full min-h-[150px] p-3 text-sm text-text-primary bg-sidebar/50 border border-gray-300 rounded-lg focus:outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/30 resize-y dark:border-white/15"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg text-text-secondary hover:bg-gray-100/50 transition-colors dark:border-white/10 dark:hover:bg-white/10"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  onContentChange?.(editedContent)
                  setIsEditing(false)
                  if (!selected && editedContent.trim().length > 0) {
                    onToggle()
                  }
                }}
                className="px-3 py-1.5 text-xs font-medium bg-primary-fill text-white rounded-lg hover:opacity-90 transition-opacity"
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={shouldShowExpand && !isExpanded ? 'relative' : ''}>
              <div 
                ref={contentRef}
                className={`mc-prose text-text-secondary prose prose-invert prose-sm max-w-none 
                  prose-headings:text-text-primary prose-headings:font-semibold
                  prose-p:text-text-secondary prose-p:leading-relaxed
                  prose-a:text-primary prose-a:no-underline hover:prose-a:underline
                  prose-strong:text-text-primary
                  prose-code:text-primary prose-code:bg-sidebar prose-code:px-1 prose-code:rounded
                  prose-pre:bg-app prose-pre:border prose-pre:border-gray-200
                  prose-ul:text-text-secondary prose-ol:text-text-secondary
                  prose-table:text-text-secondary prose-table:border-collapse
                  prose-th:text-text-primary prose-th:font-semibold prose-th:border prose-th:border-gray-300 prose-th:px-4 prose-th:py-2 prose-th:bg-sidebar/50
                  prose-td:text-text-secondary prose-td:border prose-td:border-gray-200 prose-td:px-4 prose-td:py-2
                  prose-tr:border-b prose-tr:border-gray-200 hover:prose-tr:bg-sidebar/30
                  transition-all duration-300 overflow-y-auto custom-scrollbar ${
                    shouldShowExpand && !isExpanded 
                      ? 'max-h-[200px]' 
                      : 'max-h-[60vh]'
                  }`}
              >
                <ReactMarkdown 
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[rehypeRaw]}
                  components={markdownComponents}
                >
                  {content}
                </ReactMarkdown>
              </div>
            </div>

            {/* 展开/收起按钮 */}
            {shouldShowExpand && (
              <button
                onClick={toggleExpand}
                className="mt-3 flex items-center gap-1 text-primary hover:text-primary/80 transition-colors text-sm font-medium"
              >
                <AppIcon name={isExpanded ? 'expand_less' : 'expand_more'} size={16} />
                <span>{isExpanded ? '收起' : '展开'}</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default ModelOutputCard
