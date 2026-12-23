import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import {
  useAgentSessionStore,
  useAgentWorkspacePath,
  useAgentWorkspaceSnapshot
} from '../../../store/agentSessionStore'
import { THINKING_LABELS, type AgentPermissionMode, type AgentSkill, type AgentThinkingLevel } from '../../../types/agent'
import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'
import FileTypeIcon from '../FileTypeIcon'
import { extractLocalPath } from '../files/WorkbenchFileTree'
import { AgentModelPicker } from './AgentModelPicker'
import { AgentContextMeter } from './AgentContextMeter'
import { AgentComposerEditor, type AgentComposerEditorHandle } from './AgentComposerEditor'
import { AgentPopover } from './AgentPopover'
import { AgentWorkspaceCapsule } from './AgentWorkspaceCapsule'
import { findProviderModel, modelSupportsImageInput } from './agentModelCapabilityUtils'
import { isFileMentioned } from './filePathUtils'
import { resolveSkillIcon } from './skillIcons'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../WorkbenchImageLightbox'
import { MC_MARKDOWN_BLOCK_MIME } from '../markdown/blockDragState'
import { useAppStore } from '../../../store/appStore'

interface AtMention {
  query: string
  triggerIndex: number
}

interface SkillMention {
  query: string
  rawQuery: string
  triggerIndex: number
}

interface IndexedMentionNode {
  node: WorkbenchFileNode
  nameLower: string
  pathLower: string
}

const EMPTY_FILES: WorkbenchFileNode[] = []
const EMPTY_INDEXED_FILES: IndexedMentionNode[] = []
const MENTION_SUGGESTION_LIMIT = 30
const mentionIndexCache = new WeakMap<WorkbenchFileNode[], IndexedMentionNode[]>()

function getMentionIndex(nodes: WorkbenchFileNode[]): IndexedMentionNode[] {
  const cached = mentionIndexCache.get(nodes)
  if (cached) return cached
  const out: IndexedMentionNode[] = []
  const walk = (list: WorkbenchFileNode[]): void => {
    for (const node of list) {
      if (node.isHiddenItem) continue
      out.push({
        node,
        nameLower: node.name.toLowerCase(),
        pathLower: node.path.toLowerCase()
      })
      if (node.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  out.sort((a, b) => {
    const dirDiff = Number(b.node.isDirectory) - Number(a.node.isDirectory)
    if (dirDiff !== 0) return dirDiff
    return a.pathLower < b.pathLower ? -1 : a.pathLower > b.pathLower ? 1 : 0
  })
  mentionIndexCache.set(nodes, out)
  return out
}

export function AgentComposer(): JSX.Element {
  const workspacePath = useAgentWorkspacePath()
  const workspaceSnapshot = useAgentWorkspaceSnapshot()
  const fileTree = workspaceSnapshot.fileTree
  const isRunning = useAgentSessionStore((s) => s.isRunning)
  const isCompacting = useAgentSessionStore((s) => s.isCompacting)
  const currentSessionId = useAgentSessionStore((s) => s.currentSessionId)
  const messages = useAgentSessionStore((s) => s.messages)
  const pendingApprovals = useAgentSessionStore((s) => s.pendingApprovals)
  const permissionMode = useAgentSessionStore((s) => s.permissionMode)
  const setPermissionMode = useAgentSessionStore((s) => s.setPermissionMode)
  const composerInput = useAgentSessionStore((s) => s.composerInput)
  const setComposerInput = useAgentSessionStore((s) => s.setComposerInput)
  const attachments = useAgentSessionStore((s) => s.attachments)
  const addAttachment = useAgentSessionStore((s) => s.addAttachment)
  const mentionFile = useAgentSessionStore((s) => s.mentionFile)
  const imageAttachments = useAgentSessionStore((s) => s.imageAttachments)
  const addImageAttachment = useAgentSessionStore((s) => s.addImageAttachment)
  const removeImageAttachment = useAgentSessionStore((s) => s.removeImageAttachment)
  const prompt = useAgentSessionStore((s) => s.prompt)
  const continueTask = useAgentSessionStore((s) => s.continueTask)
  const abort = useAgentSessionStore((s) => s.abort)
  const modelSwitchNotice = useAgentSessionStore((s) => s.modelSwitchNotice)
  const clearModelSwitchNotice = useAgentSessionStore((s) => s.clearModelSwitchNotice)
  const modelPickerOpenRequest = useAgentSessionStore((s) => s.modelPickerOpenRequest)
  const requestOpenModelPicker = useAgentSessionStore((s) => s.requestOpenModelPicker)
  const ensureProviderModelsFresh = useAgentSessionStore((s) => s.ensureProviderModelsFresh)
  const workspaceLease = useAgentSessionStore((s) =>
    s.currentSessionId ? s.workspaceLeases[s.currentSessionId] ?? null : null
  )
  const activeModel = useAgentSessionStore((s) => s.activeModel)
  const activeProvider = useAgentSessionStore((s) => s.activeProvider)
  const snapshotActive = useAgentSessionStore((s) => s.snapshot?.active)
  const snapshotProviders = useAgentSessionStore((s) => s.snapshot?.providers)
  const sessionStatus = useAgentSessionStore((s) => s.sessionStatus)
  const skills = useAgentSessionStore((s) => s.skills)
  const fetchSkills = useAgentSessionStore((s) => s.fetchSkills)

  const active = sessionStatus?.active ?? snapshotActive
  // 无可用模型时也必须显示文字入口（「选择模型」），否则触发器只剩一个箭头，
  // 用户无从发现模型配置入口；点击后 picker 空态会引导连接供应商。
  const hasActiveModel = Boolean(active?.providerId && active.modelId)
  const modelLabel = hasActiveModel ? active?.modelName || activeModel || active?.modelId || '选择模型' : '选择模型'
  const selectedProviderId = activeProvider || active?.providerId
  const selectedModelId = activeModel || active?.modelId
  const selectedModel = useMemo(
    () => findProviderModel(snapshotProviders ?? [], selectedProviderId, selectedModelId),
    [snapshotProviders, selectedProviderId, selectedModelId]
  )
  const supportsConfirmedImageInput = selectedModel
    ? modelSupportsImageInput(selectedModel)
    : false
  const modelRejectsImages = selectedModel ? !supportsConfirmedImageInput : false
  const hasContextImages = useMemo(
    () => messages.some((message) => message.content.some((part) => part.type === 'image')),
    [messages]
  )
  const pendingImagesBlocked = imageAttachments.length > 0 && modelRejectsImages
  const imageCapabilityWarningKind: 'pending' | 'context' | null = pendingImagesBlocked
    ? 'pending'
    : imageAttachments.length === 0 && hasContextImages && modelRejectsImages
      ? 'context'
      : null
  const hasImageCapabilityNotice =
    imageAttachments.length > 0 || imageCapabilityWarningKind !== null

  const [accessMenuOpen, setAccessMenuOpen] = useState(false)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [modelPickerInitialQuery, setModelPickerInitialQuery] = useState('')
  const handleCloseAccessMenu = useCallback(() => setAccessMenuOpen(false), [])
  const handleCloseModelPicker = useCallback(() => setModelPickerOpen(false), [])
  const openModelPicker = useCallback((initialQuery = '') => {
    setModelPickerInitialQuery(initialQuery)
    setModelPickerOpen(true)
  }, [])
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const lastPickerReqRef = useRef(modelPickerOpenRequest)
  const filePickerOpenRef = useRef(false)
  // 模型审批的配置入口是自动模式行尾的常驻设置图标（一键深链到设置页），
  // 不随配置状态显隐，因此无需查询审批配置。
  const openSettings = useAppStore((s) => s.openSettings)

  useEffect(() => {
    if (modelPickerOpenRequest > lastPickerReqRef.current) {
      lastPickerReqRef.current = modelPickerOpenRequest
      openModelPicker()
    }
  }, [modelPickerOpenRequest, openModelPicker])

  useEffect(() => {
    const handleFocus = (): void => {
      const magpie = snapshotProviders?.find((provider) => provider.id === 'magpie')
      if (!magpie || magpie.disabled || !magpie.configured) return
      void ensureProviderModelsFresh('magpie')
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [ensureProviderModelsFresh, snapshotProviders])

  const composerLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      imageAttachments.map((img, idx) => ({
        nodeKey: `composer-img-${idx}`,
        src: img.dataUrl,
        altText: '',
        hideTitle: true
      })),
    [imageAttachments]
  )

  useEffect(() => {
    if (lightboxIndex < 0) return
    if (imageAttachments.length === 0) {
      setLightboxIndex(-1)
    } else if (lightboxIndex >= imageAttachments.length) {
      setLightboxIndex(imageAttachments.length - 1)
    }
  }, [imageAttachments.length, lightboxIndex])
  const [atMention, setAtMention] = useState<AtMention | null>(null)
  const [atIndex, setAtIndex] = useState(0)
  const [skillMention, setSkillMention] = useState<SkillMention | null>(null)
  const [skillIndex, setSkillIndex] = useState(0)
  const editorRef = useRef<AgentComposerEditorHandle>(null)
  const atListRef = useRef<HTMLDivElement>(null)
  const skillListRef = useRef<HTMLDivElement>(null)

  const isWorkspaceReady = Boolean(workspacePath)

  // Refresh the skill list whenever the workspace changes so `/` suggestions
  // reflect the skills of the folder the user is actually working in.
  useEffect(() => {
    if (isWorkspaceReady) {
      void fetchSkills(workspacePath ?? undefined)
    }
  }, [isWorkspaceReady, workspacePath, fetchSkills])

  // Skill autocomplete: trigger when `/` starts the input or follows whitespace
  // (pi expands `/skill:name args` on submit; non-leading tokens are hoisted in main).
  const skillSuggestions = useMemo(() => {
    if (!skillMention || !skills.length) return []
    const invocable = skills.filter((s) => s.enabled !== false)
    const q = skillMention.query.toLowerCase()
    return q ? invocable.filter((s) => s.name.toLowerCase().includes(q)) : invocable
  }, [skillMention, skills])
  const skillMenuOpen = skillMention !== null && skillSuggestions.length > 0

  const applySkill = (skill: AgentSkill): void => {
    if (!skillMention) return
    const before = composerInput.slice(0, skillMention.triggerIndex)
    const after = composerInput.slice(skillMention.triggerIndex + skillMention.rawQuery.length + 1)
    const token = `/skill:${skill.name}`
    const nextValue = after.startsWith(' ') ? `${before}${token}${after}` : `${before}${token} ${after}`
    const nextCaret = before.length + token.length + 1
    setComposerInput(nextValue)
    setSkillMention(null)
    editorRef.current?.focus(nextCaret)
  }

  // `@` file mention: suggest workspace files/directories, reusing the same
  // popover pattern as the skill menu. Selecting a file inserts `@<relPath>`
  // into the text and attaches its absolute path so it reaches the agent.
  const isAtMentionOpen = atMention !== null
  // 展开 @ 时才建一次预排序与小写索引，避免每次击键全量 sort(localeCompare) 与重复 toLowerCase
  const indexedFiles = useMemo(
    () => (isAtMentionOpen ? getMentionIndex(fileTree) : EMPTY_INDEXED_FILES),
    [isAtMentionOpen, fileTree]
  )
  const atSuggestions = useMemo(() => {
    if (!atMention) return EMPTY_FILES
    const q = atMention.query.trim().toLowerCase()
    if (!q) {
      return indexedFiles.slice(0, MENTION_SUGGESTION_LIMIT).map((item) => item.node)
    }
    const nameStarts: WorkbenchFileNode[] = []
    const nameContains: WorkbenchFileNode[] = []
    const pathContains: WorkbenchFileNode[] = []
    for (const item of indexedFiles) {
      if (item.nameLower.startsWith(q)) {
        nameStarts.push(item.node)
        if (nameStarts.length >= MENTION_SUGGESTION_LIMIT) break
      } else if (item.nameLower.includes(q)) {
        nameContains.push(item.node)
      } else if (item.pathLower.includes(q)) {
        pathContains.push(item.node)
      }
    }
    if (nameStarts.length >= MENTION_SUGGESTION_LIMIT) return nameStarts
    return [...nameStarts, ...nameContains, ...pathContains].slice(0, MENTION_SUGGESTION_LIMIT)
  }, [atMention, indexedFiles])
  const atMenuOpen = atMention !== null && atSuggestions.length > 0

  const handleInputChange = (value: string, cursor: number): void => {
    setComposerInput(value)

    const before = value.slice(0, cursor)
    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/)
    if (atMatch) {
      setAtMention({ query: atMatch[1], triggerIndex: cursor - atMatch[1].length - 1 })
      setAtIndex(0)
      setSkillMention(null)
      return
    }
    setAtMention(null)

    const skillMatch = before.match(/(?:^|\s)\/([^\s/]*)$/)
    if (skillMatch) {
      const rawQuery = skillMatch[1]
      const query = rawQuery.startsWith('skill:') ? rawQuery.slice('skill:'.length) : rawQuery
      setSkillMention({ query, rawQuery, triggerIndex: cursor - rawQuery.length - 1 })
      setSkillIndex(0)
    } else {
      setSkillMention(null)
    }
  }

  const applyAtMention = (node: WorkbenchFileNode): void => {
    if (!atMention) return
    const before = composerInput.slice(0, atMention.triggerIndex)
    const after = composerInput.slice(atMention.triggerIndex + atMention.query.length + 1)
    // 已存在指向该文件的 @token 时不再重复插入，只替换当前正在输入的查询段。
    const exists = isFileMentioned(composerInput, node.fullPath, workspacePath)
    const insert = exists ? '' : `@${node.path}`
    const nextValue = insert
      ? (after.startsWith(' ') ? `${before}${insert}${after}` : `${before}${insert} ${after}`)
      : `${before}${after}`
    const nextCaret = insert ? before.length + insert.length + 1 : before.length
    setComposerInput(nextValue)
    addAttachment(node.fullPath)
    setAtMention(null)
    editorRef.current?.focus(nextCaret)
  }

  useEffect(() => {
    const el = atListRef.current?.querySelector('[data-active="true"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [atIndex])

  useEffect(() => {
    const el = skillListRef.current?.querySelector('[data-active="true"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [skillIndex])

  useEffect(() => {
    if (atMention && !composerInput.includes('@')) setAtMention(null)
  }, [composerInput, atMention])

  useEffect(() => {
    if (skillMention && !composerInput.includes('/')) setSkillMention(null)
  }, [composerInput, skillMention])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // IME 组合输入期间的 Enter 用于上屏，不能拦截成发送。
    if (e.nativeEvent.isComposing) return
    if (skillMenuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSkillIndex((i) => (i + 1) % skillSuggestions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSkillIndex((i) => (i - 1 + skillSuggestions.length) % skillSuggestions.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        applySkill(skillSuggestions[skillIndex] || skillSuggestions[0])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSkillMention(null)
        return
      }
    }
    if (atMenuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setAtIndex((i) => (i + 1) % atSuggestions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setAtIndex((i) => (i - 1 + atSuggestions.length) % atSuggestions.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        applyAtMention(atSuggestions[atIndex] || atSuggestions[0])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setAtMention(null)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!isWorkspaceReady) return
      if (pendingImagesBlocked) {
        openModelPicker('图像输入')
        return
      }
      if (composerInput.trim() || attachments.length > 0 || imageAttachments.length > 0) {
        void prompt(composerInput)
      }
      return
    }
    // Esc 打断运行（不清空输入框草稿）：补全菜单的 Esc 已在上面分支消耗，
    // 走到这里说明无菜单占用。与 Claude Code/Codex CLI 的键盘中断习惯对齐。
    if (e.key === 'Escape' && isRunning) {
      e.preventDefault()
      void abort()
    }
  }

  const handleSendClick = (): void => {
    if (!isWorkspaceReady) return
    if (pendingImagesBlocked) {
      openModelPicker('图像输入')
      return
    }
    if (composerInput.trim() || attachments.length > 0 || imageAttachments.length > 0) {
      if (!hasActiveModel) {
        requestOpenModelPicker()
        return
      }
      void prompt(composerInput)
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>): void => {
    const items = e.clipboardData?.items
    if (!items?.length) return
    const imageFiles = Array.from(items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null)
    if (imageFiles.length === 0) return
    // 有图片时接管粘贴：文件走附件，不再向 textarea 插入二进制占位文本。
    e.preventDefault()
    setAtMention(null)
    setSkillMention(null)
    for (const file of imageFiles) {
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : ''
        if (!dataUrl) return
        addImageAttachment({
          dataUrl,
          mimeType: file.type || 'image/png',
          name: file.name || 'pasted-image'
        })
      }
      reader.readAsDataURL(file)
    }
  }

  const handleSelectFiles = async (): Promise<void> => {
    if (filePickerOpenRef.current) return
    filePickerOpenRef.current = true
    try {
      if (window.api?.selectFile) {
        const filePath = await window.api.selectFile()
        if (filePath) {
          mentionFile(filePath)
        }
      }
    } catch {
      // ignore
    } finally {
      filePickerOpenRef.current = false
    }
  }

  const handleComposerDrop = useCallback(
    (e: React.DragEvent): void => {
      // markdown 块拖拽（编辑器侧菜单 chip）最优先：向输入框插入原文，
      // 避免落入下方 text/plain 文件路径识别分支（markdown 里可能含类路径文本）。
      const markdownText = e.dataTransfer?.getData(MC_MARKDOWN_BLOCK_MIME)
        ? e.dataTransfer.getData('text/plain')
        : ''
      if (markdownText) {
        e.preventDefault()
        e.stopPropagation()
        editorRef.current?.insertTextAtPoint(markdownText, e.clientX, e.clientY)
        return
      }

      e.preventDefault()
      e.stopPropagation()
      setAtMention(null)
      setSkillMention(null)

      const customData = e.dataTransfer?.getData('application/x-multichat-workspace-files')
      if (customData) {
        try {
          const nodes = JSON.parse(customData) as Array<{
            path: string
            fullPath?: string
            name?: string
            isDirectory?: boolean
          }>
          const files = nodes.filter((n) => !n.isDirectory)
          if (files.length > 0) {
            for (const node of files) {
              const abs = node.fullPath || node.path
              mentionFile(abs)
            }
            return
          }
        } catch {
          // fall through
        }
      }

      const types = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
      if (types.includes('Files') && e.dataTransfer?.files?.length) {
        const paths = Array.from(e.dataTransfer.files)
          .map((f) => extractLocalPath(f))
          .filter(Boolean)
        if (paths.length > 0) {
          for (const abs of paths) mentionFile(abs)
          return
        }
      }

      const textPlain = e.dataTransfer?.getData('text/plain')
      if (textPlain) {
        const lines = textPlain
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        const looksLikePath = (s: string): boolean =>
          /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/') || s.startsWith('~/')
        const pathLines = lines.filter(looksLikePath)
        if (pathLines.length > 0) {
          for (const abs of pathLines) mentionFile(abs)
        }
      }
    },
    [mentionFile]
  )

  const permissionModeLabels: Record<AgentPermissionMode, { label: string; color: string; desc: string; icon: string }> = {
    auto: { label: '自动模式', color: 'text-primary', desc: '工作区内编辑和一般命令自动执行，越权写/高危需确认', icon: 'play_arrow' },
    bypass: { label: '全放行', color: 'text-danger', desc: '跳过一般确认，密钥/提权/自启动仍需确认', icon: 'warning' }
  }

  const currentModeInfo = permissionModeLabels[permissionMode] || permissionModeLabels.auto
  const thinkingLevel: AgentThinkingLevel = active?.thinkingLevel ?? 'off'
  const thinkingLevels = active?.availableThinkingLevels ?? []
  const supportsThinking = Boolean(active?.supportsThinking && thinkingLevels.length > 1)

  const showCapsule = Boolean(isWorkspaceReady)
  const lastMessage = messages[messages.length - 1]
  const hasComposerDraft = Boolean(
    composerInput.trim() || attachments.length > 0 || imageAttachments.length > 0
  )
  const hasSessionApproval = Boolean(
    currentSessionId && pendingApprovals.some((a) => a.sessionId === currentSessionId)
  )
  // 严格限定仅手动暂停（status === 'aborted'）时显示播放按钮；网络/限流失败（error）不显示。
  const canResumeInterrupted =
    isWorkspaceReady &&
    !isRunning &&
    !isCompacting &&
    !hasSessionApproval &&
    lastMessage?.role === 'assistant' &&
    lastMessage.status === 'aborted'

  return (
    <footer className="agent-composer px-5 pb-3 pt-0 shrink-0 bg-transparent relative">
      {modelSwitchNotice && (
        <div className="mb-2 flex justify-end">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/30 bg-primary-fill/10 px-2.5 py-1 text-caption text-info">
            <AppIcon name="auto_awesome" size={12} className="shrink-0" />
            <span className="truncate">{modelSwitchNotice.text}</span>
            <button
              type="button"
              onClick={clearModelSwitchNotice}
              className="shrink-0 rounded-full p-0.5 text-info hover:bg-info/15 hover:text-primary"
              title="关闭提示"
            >
              <AppIcon name="close" size={10} />
            </button>
          </span>
        </div>
      )}
      {workspaceLease?.status === 'waiting' && (
        <div className="mb-2 flex justify-end">
          <span
            className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border border-info/30 bg-info/10 px-2.5 py-1 text-caption text-info"
          >
            <AppIcon name="progress_activity" size={12} className="shrink-0 animate-spin text-accent-sky" />
            <span className="truncate">
              {workspaceLease.toolName || '当前工具'} 等待写入
            </span>
          </span>
        </div>
      )}
      {showCapsule && <AgentWorkspaceCapsule />}

      <div
        onClick={() => editorRef.current?.focus()}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (e.dataTransfer) {
            try {
              e.dataTransfer.dropEffect = 'copy'
            } catch {
              // ignore
            }
          }
        }}
        onDrop={handleComposerDrop}
        className={`group relative w-full rounded-2xl cursor-text ${
          skillMenuOpen || atMenuOpen || modelPickerOpen || accessMenuOpen ? 'composer-menu-open' : ''
        }`}
      >
        {/* 1. 外层弥散流光气场 */}
        <div className="composer-ambient-aura" />

        {/* 2. 贴身柔化流光边缘 */}
        <div className="composer-feathered-flow" />

        {/* 3. 输入框实体表面 */}
        <div className="composer-surface relative w-full flex flex-col justify-between">
        {skillMenuOpen && (
          <div
            ref={skillListRef}
            className="absolute left-0 bottom-full mb-1.5 w-full composer-autocomplete-menu rounded-xl py-1 z-popover text-fg-primary text-label max-h-56 overflow-y-auto context-menu-animate context-menu-animate-up"
          >
            {skillSuggestions.map((skill, idx) => (
              <button
                key={skill.filePath}
                type="button"
                data-active={idx === skillIndex}
                onMouseEnter={() => setSkillIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applySkill(skill)}
                className={`w-full text-left px-3 py-1.5 flex items-center gap-2 transition-colors ${
                  idx === skillIndex ? 'bg-primary-fill/10' : 'hover:bg-surface-hover'
                }`}
              >
                <AppIcon name={resolveSkillIcon(skill)} size={14} className="shrink-0 text-primary" />
                <span className="font-medium text-primary shrink-0">/{skill.name}</span>
                <span className="truncate text-fg-muted text-caption">{skill.description}</span>
                {skill.disableModelInvocation && (
                  <span className="ml-auto shrink-0 text-caption text-fg-muted/70">显式调用</span>
                )}
              </button>
            ))}
          </div>
        )}

        {atMenuOpen && (
          <div
            ref={atListRef}
            className="absolute left-0 bottom-full mb-1.5 w-full composer-autocomplete-menu rounded-xl py-1 z-popover text-fg-primary text-label max-h-56 overflow-y-auto context-menu-animate context-menu-animate-up"
          >
            {atSuggestions.map((node, idx) => (
              <button
                key={node.id}
                type="button"
                data-active={idx === atIndex}
                title={node.gitIgnored ? '已从 Git 忽略，不参与版本同步' : undefined}
                onMouseEnter={() => setAtIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyAtMention(node)}
                className={`w-full text-left px-3 py-1.5 flex items-center gap-2 transition-colors ${
                  idx === atIndex ? 'bg-primary-fill/10' : 'hover:bg-surface-hover'
                }`}
              >
                {node.isDirectory ? (
                  <AppIcon
                    name="folder"
                    size={14}
                    className={`shrink-0 text-accent-amber ${node.gitIgnored ? 'opacity-65' : ''}`}
                  />
                ) : (
                  <FileTypeIcon
                    node={node}
                    className={`w-3.5 h-3.5 ${node.gitIgnored ? 'opacity-65' : ''}`}
                  />
                )}
                <span className={`truncate ${node.gitIgnored ? 'text-fg-muted' : 'text-fg-primary'}`}>
                  {node.name}
                </span>
                <span className="truncate text-fg-muted text-caption font-mono">{node.path}</span>
              </button>
            ))}
          </div>
        )}

        {hasImageCapabilityNotice && (
          <div
            className={`mx-3.5 border-b border-border-subtle pt-3 pr-1.5 ${
              imageAttachments.length > 0 ? 'pb-2.5' : 'pb-3'
            }`}
          >
            {imageAttachments.length > 0 && (
              <div
                data-agent-composer-images="true"
                className="flex max-h-32 flex-wrap items-center gap-2 overflow-y-auto"
              >
                {imageAttachments.map((img, idx) => (
                  <span key={`img-${idx}`} className="relative inline-flex h-12 w-12 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setLightboxIndex(idx)
                      }}
                      className="h-full w-full cursor-zoom-in overflow-hidden rounded-lg border border-border-subtle bg-surface-subtle"
                      title="点击查看大图"
                    >
                      <img
                        src={img.dataUrl}
                        alt=""
                        draggable={false}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeImageAttachment(idx)
                      }}
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-border-subtle bg-surface-solid text-fg-muted shadow-sm transition-colors hover:bg-surface-hover hover:text-fg-primary"
                      title="移除图片"
                    >
                      <AppIcon name="close" size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {imageCapabilityWarningKind && (
              <div
                data-agent-image-capability-warning={imageCapabilityWarningKind}
                role="status"
                className={`flex items-center gap-2 rounded-lg border border-warning/25 bg-warning-tint/10 px-2 py-1.5 text-caption text-warning ${
                  imageAttachments.length > 0 ? 'mt-2' : ''
                }`}
              >
                <span className="min-w-0 flex-1 leading-4">
                  {imageCapabilityWarningKind === 'pending'
                    ? '当前模型不支持图像输入'
                    : '当前模型无法读取上下文中的图片'}
                </span>
                <button
                  type="button"
                  onClick={() => openModelPicker('图像输入')}
                  className="shrink-0 rounded px-1 font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning/30"
                >
                  换模型
                </button>
              </div>
            )}
          </div>
        )}

        {/* Text Input Area：contenteditable 内联 chip 编辑器 */}
        <div className={`px-3.5 pb-1 ${hasImageCapabilityNotice ? 'pt-2.5' : 'pt-3'}`}>
          <AgentComposerEditor
            ref={editorRef}
            value={composerInput}
            attachments={attachments}
            skills={skills}
            workspacePath={workspacePath}
            disabled={!isWorkspaceReady}
            onInputChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              !isWorkspaceReady
                ? '请先在工作台打开一个文件夹以启用 Agent'
                : isRunning
                ? supportsConfirmedImageInput
                  ? '补充要求，可粘贴图片，Enter 排队执行，Shift+Enter 换行'
                  : '补充要求，Enter 排队执行，Shift+Enter 换行'
                : supportsConfirmedImageInput
                  ? '和 Agent 一起工作（Enter 发送，可粘贴图片，@ 引用文件）...'
                  : '和 Agent 一起工作（Enter 发送，@ 引用文件）...'
            }
          />
        </div>

        <div className="px-3 pb-2.5 pt-1 flex items-center justify-between text-label">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!isWorkspaceReady}
              onClick={(e) => {
                e.stopPropagation()
                void handleSelectFiles()
              }}
              className="w-7 h-7 rounded-lg hover:bg-surface-hover disabled:opacity-40 text-fg-muted hover:text-fg-primary flex items-center justify-center transition-colors"
              title="添加附件 / 注入文件路径"
            >
              <AppIcon name="add" size={16} />
            </button>

            <div className="relative inline-flex items-center">
              <button
                type="button"
                onClick={() => setAccessMenuOpen(!accessMenuOpen)}
                className={`flex items-center gap-1 font-medium whitespace-nowrap ${currentModeInfo.color} hover:opacity-80 transition-colors py-1 px-2 rounded-lg hover:bg-surface-hover text-label ${
                  accessMenuOpen ? 'bg-surface-hover' : ''
                }`}
                title={`${currentModeInfo.label} · ${currentModeInfo.desc}`}
              >
                <AppIcon name={currentModeInfo.icon} size={14} />
                <span className="agent-composer-permission-label">{currentModeInfo.label}</span>
                <AppIcon name="expand_more" size={12} className="agent-composer-permission-chevron shrink-0" />
              </button>

              <AgentPopover
                open={accessMenuOpen}
                onClose={handleCloseAccessMenu}
                align="left"
                className="w-72 max-w-[calc(100vw-48px)] p-1"
              >
                <div className="flex flex-col text-label w-full select-none">
                  <div className="space-y-0.5">
                    {(['auto', 'bypass'] as AgentPermissionMode[]).map((mode) => {
                      const item = permissionModeLabels[mode]
                      const isCurrent = permissionMode === mode
                      return (
                        <div
                          key={mode}
                          className={`w-full rounded-lg flex items-center justify-between transition-colors ${
                            isCurrent
                              ? 'bg-primary-fill/10 font-medium'
                              : 'hover:bg-surface-hover'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              void setPermissionMode(mode)
                              setAccessMenuOpen(false)
                            }}
                            className="flex items-center gap-2 min-w-0 flex-1 text-left px-2.5 py-2"
                          >
                            <div
                              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                                mode === 'auto'
                                  ? 'bg-primary-fill/10 text-primary'
                                  : 'bg-danger/10 text-danger'
                              }`}
                            >
                              <AppIcon name={item.icon} size={12} className="shrink-0" />
                            </div>
                            <div className="min-w-0">
                              <div
                                className={`text-body leading-tight ${
                                  isCurrent
                                    ? 'text-fg-primary font-semibold'
                                    : 'text-fg-primary font-medium'
                                }`}
                              >
                                {item.label}
                              </div>
                              <div className="text-caption text-fg-muted truncate mt-0.5 whitespace-nowrap">
                                {item.desc}
                              </div>
                            </div>
                          </button>
                          <div className="flex items-center shrink-0 pr-1.5">
                            {isCurrent && (
                              <AppIcon name="check" size={14} className="text-primary shrink-0 ml-1.5" />
                            )}
                            {mode === 'auto' && (
                              <button
                                type="button"
                                title="配置模型审批"
                                onClick={() => {
                                  setAccessMenuOpen(false)
                                  openSettings('security', 'settings-section-auto-approval')
                                }}
                                className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
                              >
                                <AppIcon name="settings" size={13} className="shrink-0" />
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </AgentPopover>
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            {/* 上下文圆形仪表 */}
            <AgentContextMeter />

            <div className="relative inline-flex items-center min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (modelPickerOpen) setModelPickerOpen(false)
                  else openModelPicker()
                }}
                className={`flex items-center gap-1.5 text-fg-primary hover:bg-surface-hover text-label px-2 py-1 rounded-lg disabled:opacity-50 transition-colors min-w-0 ${
                  modelPickerOpen ? 'bg-surface-hover' : ''
                }`}
                title={
                  supportsThinking
                    ? `${modelLabel} · 思考强度: ${THINKING_LABELS[thinkingLevel] ?? thinkingLevel}`
                    : modelLabel
                }
              >
                <span
                  className={`font-medium truncate max-w-[140px] ${
                    hasActiveModel ? '' : 'text-fg-muted'
                  }`}
                >
                  {modelLabel}
                </span>
                {supportsThinking && (
                  <>
                    <span className="text-fg-subtle">·</span>
                    <span className="text-primary font-medium text-label shrink-0">
                      {THINKING_LABELS[thinkingLevel] ?? thinkingLevel}
                    </span>
                  </>
                )}
                <AppIcon
                  name="expand_more"
                  size={12}
                  className={`text-fg-muted shrink-0 transition-transform duration-150 ${
                    modelPickerOpen ? 'rotate-180 text-primary' : ''
                  }`}
                />
              </button>

              <AgentPopover
                open={modelPickerOpen}
                onClose={handleCloseModelPicker}
                align="right"
                className="w-80 max-w-[calc(100vw-48px)]"
              >
                <AgentModelPicker
                  key={modelPickerInitialQuery}
                  initialQuery={modelPickerInitialQuery}
                  onClose={handleCloseModelPicker}
                />
              </AgentPopover>
            </div>

            {/* Action Button:
                - 运行中：有输入 → steer 介入；空输入 → stop 暂停
                - 手动暂停（aborted）且空输入：play_arrow 播放续跑
                - 其余（含 error / complete）：常规发送按钮 */}
            {isRunning ? (
              <button
                type="button"
                onClick={() => {
                  if (pendingImagesBlocked) {
                    openModelPicker('图像输入')
                    return
                  }
                  if (hasComposerDraft) {
                    if (hasActiveModel) handleSendClick()
                    else requestOpenModelPicker()
                  } else {
                    void abort()
                  }
                }}
                disabled={pendingImagesBlocked}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all shadow-sm shrink-0 ${
                  pendingImagesBlocked
                    ? 'bg-surface-active text-fg-subtle cursor-not-allowed'
                    : 'bg-primary-fill hover:opacity-90 text-on-fill'
                }`}
                title={
                  pendingImagesBlocked
                    ? '当前模型不支持图像输入'
                    : hasComposerDraft
                    ? hasActiveModel
                      ? '发送并介入当前任务'
                      : '请先选择模型'
                    : '暂停运行'
                }
              >
                {hasComposerDraft ? (
                  <AppIcon name="arrow_upward" size={16} />
                ) : (
                  <AppIcon name="stop" size={12} className="fill-current" />
                )}
              </button>
            ) : !hasComposerDraft && canResumeInterrupted ? (
              <button
                type="button"
                data-agent-action="resume"
                onClick={() => {
                  if (hasActiveModel) void continueTask()
                  else requestOpenModelPicker()
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center transition-all shadow-sm shrink-0 bg-primary-fill hover:opacity-90 text-on-fill"
                title={
                  hasActiveModel
                    ? `继续未完成的任务（使用 ${modelLabel}）`
                    : '请先选择模型'
                }
              >
                <AppIcon name="play_arrow" size={16} className="fill-current ml-0.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSendClick}
                disabled={!isWorkspaceReady || !hasComposerDraft || pendingImagesBlocked}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all shadow-sm shrink-0 ${
                  !isWorkspaceReady || !hasComposerDraft || pendingImagesBlocked
                    ? 'bg-surface-active text-fg-subtle cursor-not-allowed'
                    : hasActiveModel
                      ? 'bg-primary-fill hover:opacity-90 text-on-fill'
                      : 'bg-surface-active text-fg-muted hover:bg-surface-active'
                }`}
                title={
                  pendingImagesBlocked
                    ? '当前模型不支持图像输入'
                    : hasActiveModel
                      ? '发送消息'
                      : '请先选择模型'
                }
              >
                <AppIcon name="arrow_upward" size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>

    <WorkbenchImageLightbox
      open={lightboxIndex >= 0 && lightboxIndex < composerLightboxItems.length}
      items={composerLightboxItems}
      activeIndex={lightboxIndex}
      onSelectIndex={setLightboxIndex}
      onClose={() => setLightboxIndex(-1)}
      hideSendToAi
      onRemoveAt={(idx) => {
        removeImageAttachment(idx)
      }}
    />
  </footer>
  )
}
