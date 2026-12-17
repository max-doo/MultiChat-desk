import { useState, useMemo } from 'react'
import { parseDiff, Diff, Hunk } from 'react-diff-view'
import 'react-diff-view/style/index.css'
import { AppIcon } from '../../icons/AppIcon'
import type { PiContentPart } from '../../../types/agent'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { agentChipOpenOptions, resolveAbsolute, toWorkspaceRelative } from './filePathUtils'
import { SubagentWorkerCard } from './SubagentWorkerCard'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../WorkbenchImageLightbox'

interface ToolGroupProps {
  parts: PiContentPart[]
  isRunning?: boolean
  /** 会话 cwd：read/edit 工具行的文件名点击时用于把工具上报路径
   *  归一到 workspace 相对路径再 openFile + 侧边栏定位。 */
  cwd?: string
}

interface SingleItemProps {
  part: PiContentPart
  isRunning?: boolean
  defaultExpanded?: boolean
  cwd?: string
}

// 编辑类工具名集合（与 AgentSessionService 的文件改动捕获保持一致）
const EDIT_TOOL_NAMES = new Set(['edit', 'write', 'edit_file', 'str_replace', 'multi_edit', 'apply_patch'])

function shellHeaderLabel(toolName: string): string {
  if (toolName === 'powershell') return 'PowerShell'
  if (toolName === 'bash') return 'Bash'
  if (toolName === 'cmd') return 'CMD'
  return toolName
}

function shellCommandPrompt(toolName: string): string {
  if (toolName === 'powershell') return 'PS>'
  if (toolName === 'cmd') return '>'
  return '$'
}

// 从工具入参中提取路径（覆盖 path / filePath / file_path 三种形态）
function extractArgPath(args: unknown): string {
  if (typeof args !== 'object' || args === null) return ''
  const obj = args as { path?: string; filePath?: string; file_path?: string }
  return obj.path || obj.filePath || obj.file_path || ''
}

// 把 write 工具的 content 参数包装成 unified diff，复用 Diff 视图展示"新文件全文"
function buildWriteDiff(filePath: string, content: string): string {
  if (!content) return ''
  const lines = content.split('\n')
  const name = filePath || 'file'
  const body = lines.map((line) => `+${line}`).join('\n')
  return `--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${body}`
}

/** 提取工具结果内联图片（browser_screenshot 等工具会直接把图片放进 content）。 */
function extractToolResultImages(result: unknown): Array<{ src: string; mimeType: string }> {
  const obj = result as { content?: unknown } | null | undefined
  const content = obj && typeof obj === 'object' && Array.isArray(obj.content) ? obj.content : Array.isArray(result) ? result : []
  return content
    .filter((item): item is { type: 'image'; data: string; mimeType?: string } =>
      !!item && typeof item === 'object' && (item as { type?: unknown }).type === 'image' &&
      typeof (item as { data?: unknown }).data === 'string')
    .map((item) => ({
      src: item.data.startsWith('data:') ? item.data : `data:${item.mimeType || 'image/png'};base64,${item.data}`,
      mimeType: item.mimeType || 'image/png'
    }))
}

// 深度提取与格式化工具调用输出文本（支持 pi-agent-core 的 content 数组及各种结构）
function extractToolResultText(result: unknown): string {
  if (result === undefined || result === null) return ''
  if (typeof result === 'string') return result

  if (Array.isArray(result)) {
    const texts = result
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object') {
          if ('text' in item && typeof (item as { text?: unknown }).text === 'string') {
            return (item as { text: string }).text
          }
          if ('content' in item) {
            return extractToolResultText((item as { content: unknown }).content)
          }
        }
        return ''
      })
      .filter(Boolean)
    if (texts.length > 0) return texts.join('\n')
  }

  if (typeof result === 'object') {
    const obj = result as Record<string, unknown>

    // 1. content 数组或嵌套对象（pi-agent-core 标准结构）
    if ('content' in obj) {
      const extracted = extractToolResultText(obj.content)
      if (extracted) return extracted
    }

    // 2. diff 字段（针对文件修改）
    if ('diff' in obj && typeof obj.diff === 'string') {
      return obj.diff
    }

    // 3. 直接 output / stdout / text 字段
    if (typeof obj.output === 'string') return obj.output
    if (typeof obj.stdout === 'string') return obj.stdout
    if (typeof obj.text === 'string') return obj.text

    // 4. details 内部包含
    if ('details' in obj && obj.details && typeof obj.details === 'object') {
      const det = obj.details as Record<string, unknown>
      if (typeof det.output === 'string') return det.output
      if (typeof det.stdout === 'string') return det.stdout
    }

    try {
      return JSON.stringify(result, null, 2)
    } catch {
      return String(result)
    }
  }

  return String(result)
}

// 单条工具调用的渲染项（默认折叠，展开后显示内嵌结果）
function ToolItem({ part, isRunning = false, defaultExpanded = false, cwd }: SingleItemProps): JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [copied, setCopied] = useState(false)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const openFile = useWorkbenchStore((s) => s.openFile)

  const toolName = (part.toolName || 'tool').toLowerCase()
  const isError = Boolean(part.isError)
  const isPartRunning = isRunning && part.result === undefined && !isError
  const isEditTool = EDIT_TOOL_NAMES.has(toolName)

  // 运行中展示流式中间输出，终态到达后 result 接管；partialResult 不参与完成态判定。
  const outputText = useMemo(
    () => extractToolResultText(part.result ?? part.partialResult),
    [part.result, part.partialResult]
  )

  const command = useMemo(() => {
    if (typeof part.args === 'string') return part.args
    const obj = part.args as { command?: string; cmd?: string } | undefined
    return obj?.command || obj?.cmd || ''
  }, [part.args])

  const filePath = useMemo(() => {
    return extractArgPath(part.args)
  }, [part.args])

  const fileName = filePath ? filePath.split(/[/\\]/).pop() || filePath : ''

  // 点击文件名：优先在工作区内 openFile（触发侧边栏定位），落不到
  // workspace 内时退回系统资源管理器定位所在目录。
  const handleFileNameClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (!filePath) return
    const rel = cwd && workspacePath ? toWorkspaceRelative(workspacePath, cwd, filePath) : null
    if (rel) {
      void openFile(rel, agentChipOpenOptions(e)).then((opened) => {
        if (!opened) void window.api.agentRevealFile(resolveAbsolute(cwd!, filePath))
      })
    } else if (cwd) {
      void window.api.agentRevealFile(resolveAbsolute(cwd, filePath))
    }
  }

  const handleFileNameAuxClick = (e: React.MouseEvent): void => {
    if (e.button !== 1) return
    e.preventDefault()
    handleFileNameClick(e)
  }

  const inlineArg = useMemo(() => {
    if (typeof part.args !== 'object' || part.args === null) return ''
    const obj = part.args as { query?: string; prompt?: string; pattern?: string; url?: string }
    return obj.query || obj.prompt || obj.pattern || obj.url || ''
  }, [part.args])

  // write_memory 的展示摘要：target/action/key 三要素，比展开全部参数更扫读友好。
  const memoryArg = useMemo(() => {
    if (toolName !== 'write_memory' || typeof part.args !== 'object' || part.args === null) return ''
    const obj = part.args as { target?: unknown; action?: unknown; key?: unknown }
    const parts = [obj.target, obj.action, obj.key].filter((v): v is string => typeof v === 'string' && !!v)
    return parts.join(' · ')
  }, [toolName, part.args])

  const writeDiff = useMemo(() => {
    if (toolName !== 'write' || typeof part.args !== 'object' || part.args === null) return ''
    const content = (part.args as { content?: unknown }).content
    return typeof content === 'string' ? buildWriteDiff(filePath, content) : ''
  }, [toolName, part.args, filePath])

  const parsedDiff = useMemo(() => {
    if (!isEditTool) return []
    const resultDetails = (typeof part.result === 'object' && part.result !== null && 'details' in part.result)
      ? (part.result as { details?: unknown }).details
      : undefined
    const detailsDiff = (resultDetails && typeof resultDetails === 'object')
      ? (resultDetails as { patch?: unknown; diff?: unknown })
      : undefined
    const patchStr =
      (typeof detailsDiff?.patch === 'string' && detailsDiff.patch) ||
      ((typeof part.args === 'object' && part.args && 'diff' in part.args)
        ? String((part.args as { diff: unknown }).diff || '')
        : '')
    const diffStr = patchStr || writeDiff || outputText
    if (!diffStr) return []
    try {
      return parseDiff(diffStr)
    } catch {
      return []
    }
  }, [isEditTool, part.args, part.result, outputText, writeDiff])

  // 展示用 diff 文本：parseDiff 失败时把 details.diff 原样展示，比 "Successfully replaced…" 更有信息量
  const displayDiffText = useMemo(() => {
    if (!isEditTool) return ''
    if (parsedDiff.length > 0) return ''
    const resultDetails = (typeof part.result === 'object' && part.result !== null && 'details' in part.result)
      ? (part.result as { details?: unknown }).details
      : undefined
    if (resultDetails && typeof resultDetails === 'object') {
      const d = (resultDetails as { diff?: unknown }).diff
      if (typeof d === 'string' && d) return d
    }
    return ''
  }, [isEditTool, part.result, parsedDiff])

  // 无 diff 可解析时的 write 兜底：直接展示写入内容，比 "(无返回内容)" 更有信息量
  const writeContentFallback = useMemo(() => {
    if (toolName !== 'write' || parsedDiff.length > 0 || displayDiffText) return ''
    if (typeof part.args !== 'object' || part.args === null) return ''
    const content = (part.args as { content?: unknown }).content
    return typeof content === 'string' ? content : ''
  }, [toolName, parsedDiff, displayDiffText, part.args])

  const handleCopy = (e: React.MouseEvent): void => {
    e.stopPropagation()
    const content = outputText ? `${command || filePath}\n\n${outputText}` : (command || filePath || toolName)
    void navigator.clipboard.writeText(content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const renderItemHeader = (): JSX.Element => {
    if (toolName === 'bash' || toolName === 'powershell' || toolName === 'cmd' || toolName === 'terminal' || toolName === 'shell') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="terminal" size={14} className="text-slate-500 dark:text-slate-400 shrink-0" />
          <span className="font-mono text-body text-slate-800 dark:text-gray-200 truncate">
            {command || '运行了命令'}
          </span>
        </div>
      )
    }

    if (isEditTool) {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="file_edit" size={14} className="text-purple-600 dark:text-purple-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium">已编辑</span>
          <button
            type="button"
            onClick={handleFileNameClick}
            onAuxClick={handleFileNameAuxClick}
            title={filePath}
            className="font-mono text-body text-slate-700 dark:text-gray-300 truncate underline decoration-slate-300 dark:decoration-slate-600 underline-offset-2 hover:text-primary transition-colors"
          >
            {fileName || filePath || '文件'}
          </button>
        </div>
      )
    }

    if (toolName === 'web_search') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="public" size={14} className="text-sky-600 dark:text-sky-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">联网搜索</span>
          {inlineArg && (
            <span className="text-body text-slate-600 dark:text-gray-400 truncate">{inlineArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'image_gen') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="image" size={14} className="text-violet-600 dark:text-violet-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">生成图片</span>
          {inlineArg && (
            <span className="text-body text-slate-600 dark:text-gray-400 truncate">{inlineArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'web_fetch') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="travel_explore" size={14} className="text-cyan-600 dark:text-cyan-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">抓取网页</span>
          {inlineArg && (
            <span className="text-body text-slate-600 dark:text-gray-400 truncate">{inlineArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'write_memory') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="bookmark" size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">写入记忆</span>
          {memoryArg && (
            <span className="font-mono text-body text-slate-600 dark:text-gray-400 truncate">{memoryArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'grep') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="search" size={14} className="text-teal-600 dark:text-teal-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">搜索</span>
          {inlineArg && (
            <span className="font-mono text-body text-slate-700 dark:text-gray-300 truncate">{inlineArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'find') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="find_in_page" size={14} className="text-teal-600 dark:text-teal-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">查找</span>
          {inlineArg && (
            <span className="font-mono text-body text-slate-700 dark:text-gray-300 truncate">{inlineArg}</span>
          )}
        </div>
      )
    }

    if (toolName === 'ls') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="folder_open" size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium shrink-0">列出目录</span>
          {filePath && (
            <span className="font-mono text-body text-slate-700 dark:text-gray-300 truncate">{filePath}</span>
          )}
        </div>
      )
    }

    if (toolName === 'read' || toolName === 'read_file') {
      return (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <AppIcon name="description" size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-body text-slate-800 dark:text-gray-200 font-medium">已读取</span>
          <button
            type="button"
            onClick={handleFileNameClick}
            onAuxClick={handleFileNameAuxClick}
            title={filePath}
            className="font-mono text-body text-slate-700 dark:text-gray-300 truncate underline decoration-slate-300 dark:decoration-slate-600 underline-offset-2 hover:text-primary transition-colors"
          >
            {fileName || filePath || '文件'}
          </button>
        </div>
      )
    }

    return (
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <AppIcon name="build" size={14} className="text-slate-500 dark:text-slate-400 shrink-0" />
        <span className="text-body text-slate-800 dark:text-gray-200 font-medium">调用了 {toolName}</span>
      </div>
    )
  }

  return (
    <div className="text-body select-none">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between py-1 px-1.5 rounded-md hover:bg-slate-100/70 dark:hover:bg-white/5 transition-colors text-left group cursor-pointer"
      >
        <div className={`flex items-center gap-2 min-w-0 flex-1 ${isPartRunning ? 'text-shimmer' : ''}`}>
          {isError ? (
            <AppIcon name="error" size={14} className="text-rose-500 shrink-0" />
          ) : null}

          {renderItemHeader()}
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-2">
          {part.durationMs !== undefined && (
            <span className="text-caption font-mono text-slate-400">{part.durationMs}ms</span>
          )}
          <AppIcon
            name="expand_more"
            size={14}
            className={`text-slate-400 transition-transform duration-200 ${
              expanded ? 'rotate-180 text-slate-700 dark:text-gray-200' : 'group-hover:text-slate-600 dark:group-hover:text-gray-300'
            }`}
          />
        </div>
      </button>

      {/* 点击展开后的内嵌视窗（命令 + 运行结果，绝不单独在外部展示） */}
      {expanded && (
        <div className="my-1.5 ml-5 rounded-lg border border-slate-200/90 bg-slate-50/70 select-text shadow-sm overflow-hidden dark:border-white/10 dark:bg-white/[0.03]">
          <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200/60 text-caption font-mono text-slate-500 select-none dark:border-white/10 dark:text-slate-400">
            <span className="font-medium uppercase tracking-wider text-caption text-slate-500 dark:text-slate-400">
              {shellHeaderLabel(toolName)}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1 text-caption text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-200/60 transition-colors dark:text-slate-400 dark:hover:text-gray-100 dark:hover:bg-white/10"
              title="复制全部"
            >
              {copied ? <AppIcon name="check" size={12} className="text-emerald-600 dark:text-emerald-400" /> : <AppIcon name="content_copy" size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </div>

          <div className="px-3 py-2">
            {command && (
              <div className="font-mono text-caption text-slate-800 dark:text-gray-200 font-semibold mb-2 select-text whitespace-pre-wrap break-all">
                <span className="select-none text-slate-400 dark:text-slate-500 mr-1.5">
                  {shellCommandPrompt(toolName)}
                </span>
                {command}
              </div>
            )}

            {parsedDiff.length > 0 ? (
              <div className="max-h-72 overflow-y-auto overflow-x-auto font-mono text-caption">
                {parsedDiff.map((file, i) => (
                  <Diff key={i} viewType="unified" diffType={file.type} hunks={file.hunks}>
                    {(hunks) => hunks.map((hunk) => <Hunk key={hunk.content} hunk={hunk} />)}
                  </Diff>
                ))}
              </div>
            ) : (
              /* 标准输出 / 结果展示区 */
              <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-all font-mono text-caption text-slate-700 dark:text-slate-300 leading-relaxed selection:bg-blue-100 dark:selection:bg-blue-500/30">
                {displayDiffText || writeContentFallback || outputText || (isPartRunning ? '等待输出…' : '(无返回内容)')}
              </pre>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 px-3 py-1.5 border-t border-slate-200/60 text-caption font-medium select-none dark:border-white/10">
            {isError ? (
              <span className="text-rose-600 dark:text-rose-400 flex items-center gap-1">
                <AppIcon name="close" size={12} /> 执行失败
              </span>
            ) : isPartRunning ? (
              <span className="text-shimmer flex items-center gap-1">
                执行中
              </span>
            ) : part.result === undefined ? (
              /* 会话已结束但工具没拿到任何结果：中止/事件丢失的未定状态。
                 之前在这里一律显示"成功"，长任务（image_gen）运行中一旦
                 运行态信号缺失，就会假报成功。 */
              <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1">
                <AppIcon name="help" size={12} /> 未返回结果
              </span>
            ) : (
              <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <AppIcon name="check" size={12} /> 成功
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function ToolGroup({ parts, isRunning = false, cwd }: ToolGroupProps): JSX.Element | null {
  const [groupExpanded, setGroupExpanded] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState(-1)

  // subagent 工具调用渲染为全宽 WorkerCard（方案 7.1：不渲染为普通工具行），
  // 位置保持在消息流调用时点。子会话 excludeTools 不含 subagent，TranscriptDrawer
  // 复用本组件时该分支天然不触发。其余 part 走现有折叠组逻辑。
  // 约束：hooks（useMemo/useState）必须出现在任何条件 return 之前——
  // 同一实例的 parts 组成会随运行态变化（subagent 结果到达前后混入普通工具），
  // 条件调用 hooks 是 React 致命违规。
  const subagentParts: PiContentPart[] = []
  const normalParts: PiContentPart[] = []
  for (const p of parts) {
    if ((p.toolName || '').toLowerCase() === 'subagent') {
      subagentParts.push(p)
    } else {
      normalParts.push(p)
    }
  }

  // 生成聚合摘要文本，例如：
  // 1个命令："运行了命令"
  // 3个命令："运行了 3 个命令"
  // 1个编辑+1个命令："编辑了文件运行了命令"
  const summaryTitle = useMemo(() => {
    let bashCount = 0
    let editCount = 0
    let readCount = 0
    let otherCount = 0

    for (const p of normalParts) {
      const name = (p.toolName || '').toLowerCase()
      if (name === 'bash' || name === 'powershell' || name === 'cmd' || name === 'terminal' || name === 'shell') {
        bashCount++
      } else if (EDIT_TOOL_NAMES.has(name)) {
        editCount++
      } else if (name === 'read' || name === 'read_file') {
        readCount++
      } else {
        otherCount++
      }
    }

    const segments: string[] = []
    if (editCount > 0) segments.push(editCount === 1 ? '编辑了文件' : `编辑了 ${editCount} 个文件`)
    if (bashCount > 0) segments.push(bashCount === 1 ? '运行了命令' : `运行了 ${bashCount} 个命令`)
    if (readCount > 0) segments.push(readCount === 1 ? '读取了文件' : `读取了 ${readCount} 个文件`)
    if (otherCount > 0) segments.push(`调用了 ${otherCount} 个工具`)

    return segments.length > 0 ? segments.join('') : '工具操作'
  }, [normalParts])

  const hasRunning = isRunning && normalParts.some((p) => p.result === undefined && !p.isError)
  const hasError = normalParts.some((p) => p.isError)

  const mainIconName = useMemo(() => {
    const hasEdit = normalParts.some((p) => {
      const name = (p.toolName || '').toLowerCase()
      return EDIT_TOOL_NAMES.has(name)
    })
    if (hasEdit) return 'file_edit'
    const hasBash = normalParts.some((p) => {
      const name = (p.toolName || '').toLowerCase()
      return name === 'bash' || name === 'powershell' || name === 'cmd' || name === 'terminal'
    })
    if (hasBash) return 'terminal'
    const hasRead = normalParts.some((p) => {
      const name = (p.toolName || '').toLowerCase()
      return name === 'read' || name === 'read_file'
    })
    if (hasRead) return 'description'
    return 'build'
  }, [normalParts])

  const subagentCards = subagentParts.map((part, idx) => (
    <SubagentWorkerCard
      key={part.toolCallId ?? `subagent-${idx}`}
      part={part}
      isRunning={isRunning}
      cwd={cwd}
    />
  ))

  // 工具结果里的图片（browser_screenshot、read 读图片等）不进展开卡片，
  // 直接平铺在对话流中：图片本身就是结果，再套一层卡片只是噪音。
  // 不随折叠组收起——收起只折叠文本细节，图片保持可见。
  const groupImages = normalParts.flatMap((part) => extractToolResultImages(part.result).map((img) => img.src))
  const lightboxItems: LightboxImageItem[] = groupImages.map((src, idx) => ({
    nodeKey: `toolimg-${idx}`,
    src,
    altText: '',
    hideTitle: true
  }))
  const imageLightbox = (
    <WorkbenchImageLightbox
      open={lightboxIndex >= 0 && lightboxIndex < lightboxItems.length}
      items={lightboxItems}
      activeIndex={lightboxIndex}
      onSelectIndex={setLightboxIndex}
      onClose={() => setLightboxIndex(-1)}
      hideSendToAi
    />
  )

  if (parts.length === 0) return null
  // 组内全是 subagent 工具：只渲染 WorkerCard，不出折叠组壳。
  if (normalParts.length === 0) {
    return <>{subagentCards}{imageLightbox}</>
  }

  // 如果只有 1 个工具调用，也包装进极简折叠组，保持全链路风格 100% 统一
  return (
    <>
      {subagentCards}
      <div className="my-2 select-none">
        <button
          type="button"
          tabIndex={0}
          onClick={() => setGroupExpanded(!groupExpanded)}
          className="flex items-center gap-2 py-1 px-1.5 rounded-md hover:bg-slate-100/70 dark:hover:bg-white/5 transition-colors text-left cursor-pointer group text-body text-slate-700 dark:text-gray-300"
        >
          {hasError ? (
            <AppIcon name="error" size={16} className="text-rose-500 shrink-0" />
          ) : (
            <AppIcon name={mainIconName} size={16} className="text-slate-600 dark:text-slate-400 group-hover:text-slate-900 dark:group-hover:text-white transition-colors shrink-0" />
          )}

          <span className={`font-medium text-body ${hasRunning ? 'text-shimmer' : 'text-slate-800 dark:text-gray-200'}`}>
            {summaryTitle}
          </span>

          <AppIcon
            name="expand_more"
            size={14}
            className={`text-slate-400 transition-transform duration-200 shrink-0 ${
              groupExpanded ? 'rotate-180 text-slate-700 dark:text-gray-200' : 'group-hover:text-slate-600 dark:group-hover:text-gray-300'
            }`}
          />
        </button>

        {groupImages.length > 0 && (
          <div className="mb-1 mt-1 flex flex-wrap gap-2 pl-[30px]">
            {groupImages.map((src, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setLightboxIndex(idx)}
                aria-label="查看图片"
                className="block cursor-zoom-in"
              >
                <img
                  src={src}
                  alt=""
                  className="max-h-72 max-w-full rounded-md object-contain ring-1 ring-slate-200 transition-opacity hover:opacity-90 dark:ring-white/10"
                />
              </button>
            ))}
          </div>
        )}

        {groupExpanded && (
          <div className="mt-1 pl-3.5 border-l-2 border-slate-200/80 dark:border-white/10 space-y-0.5 py-0.5">
            {normalParts.map((part, idx) => (
              <ToolItem
                key={part.toolCallId || idx}
                part={part}
                isRunning={isRunning}
                defaultExpanded={normalParts.length === 1}
                cwd={cwd}
              />
            ))}
          </div>
        )}
      </div>
      {imageLightbox}
    </>
  )
}
