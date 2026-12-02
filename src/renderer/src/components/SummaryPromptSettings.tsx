import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore, type SummaryPrompt } from '../store/appStore'
import { AppIcon } from './icons/AppIcon'

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

interface InlinePromptEditorProps {
  prompt: SummaryPrompt | null
  isNew?: boolean
  onSave: (prompt: SummaryPrompt) => Promise<void>
  onCancel: () => void
}

function InlinePromptEditor({
  prompt,
  isNew,
  onSave,
  onCancel
}: InlinePromptEditorProps): JSX.Element {
  const [name, setName] = useState(prompt?.name ?? '')
  const [description, setDescription] = useState(prompt?.description ?? '')
  const [promptText, setPromptText] = useState(prompt?.prompt ?? '')
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    setName(prompt?.name ?? '')
    setDescription(prompt?.description ?? '')
    setPromptText(prompt?.prompt ?? '')
  }, [prompt])

  const handleSubmit = async (): Promise<void> => {
    if (!name.trim() || isSaving) return
    setIsSaving(true)
    try {
      await onSave({
        id: prompt?.id || String(Date.now()),
        name: name.trim(),
        description: description.trim() ? description.trim() : undefined,
        prompt: promptText.trim(),
        isDefault: prompt?.isDefault || false
      })
      onCancel()
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-primary/25 bg-white/80 p-3.5 dark:border-white/15 dark:bg-white/5">
      <div className="flex items-center justify-between">
        <span className="text-body font-medium text-text-primary">
          {isNew ? '新增总结提示词' : `编辑提示词：${prompt?.name || ''}`}
        </span>
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">名称</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="输入提示词名称"
          className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">描述</label>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="一句话描述这个提示词的用途（可选）"
          className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div>
        <label className="mb-1 block text-label font-medium text-text-primary">提示词内容</label>
        <textarea
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder="输入提示词内容..."
          rows={7}
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 font-mono text-body text-text-primary placeholder:text-gray-400 focus:border-primary focus:bg-white focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSaving}
          className="h-9 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() => {
            void handleSubmit()
          }}
          disabled={!name.trim() || isSaving}
          className="h-9 rounded-lg bg-primary px-4 text-body font-medium text-white shadow-soft transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  )
}

export default function SummaryPromptSettings(): JSX.Element {
  const { apiConfig, setApiConfig } = useAppStore()
  const [addingPrompt, setAddingPrompt] = useState(false)
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null)
  const [deletingPromptId, setDeletingPromptId] = useState<string | null>(null)
  const [deletingPromptBusy, setDeletingPromptBusy] = useState(false)

  const summaryPrompts = apiConfig.summaryPrompts || []
  const sortedSummaryPrompts = useMemo(
    () =>
      [...uniqueById(summaryPrompts)].sort((a, b) => {
        const aNum = /^\d+$/.test(a.id)
        const bNum = /^\d+$/.test(b.id)
        if (aNum && bNum) return Number(a.id) - Number(b.id)
        if (aNum !== bNum) return aNum ? -1 : 1
        return a.name.localeCompare(b.name, 'zh-Hans-CN')
      }),
    [summaryPrompts]
  )

  const refreshSummaryPrompts = useCallback(async (): Promise<void> => {
    if (!window.api?.summaryPromptsList) return
    const prompts = (await window.api.summaryPromptsList()) as SummaryPrompt[]
    const currentApiConfig = useAppStore.getState().apiConfig
    setApiConfig({ ...currentApiConfig, summaryPrompts: prompts })
  }, [setApiConfig])

  useEffect(() => {
    refreshSummaryPrompts().catch(() => {})
  }, [refreshSummaryPrompts])

  const handleSavePrompt = async (prompt: SummaryPrompt): Promise<void> => {
    if (!window.api?.summaryPromptsWrite) return
    await window.api.summaryPromptsWrite(prompt)
    await refreshSummaryPrompts()
  }

  const handleConfirmDeletePrompt = async (id: string): Promise<void> => {
    if (deletingPromptBusy) return
    setDeletingPromptBusy(true)
    try {
      if (window.api?.summaryPromptsDelete) {
        await window.api.summaryPromptsDelete(id)
        await refreshSummaryPrompts()
      }
      setDeletingPromptId(null)
    } finally {
      setDeletingPromptBusy(false)
    }
  }

  return (
    <div className="rounded-xl glass-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <div className="shrink-0 text-body font-medium text-text-primary">总结提示词模板</div>
          <div className="truncate text-caption text-text-secondary">
            共 {sortedSummaryPrompts.length} 个模板
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => window.api?.summaryPromptsOpenFolder?.()}
            className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
            title="打开模板文件夹"
            aria-label="打开模板文件夹"
          >
            <AppIcon name="folder_open" size={16} />
          </button>
          <button
            type="button"
            onClick={() => {
              void refreshSummaryPrompts().catch(() => {})
            }}
            className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
            title="刷新模板"
            aria-label="刷新模板"
          >
            <AppIcon name="refresh" size={16} />
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingPromptId(null)
              setDeletingPromptId(null)
              setAddingPrompt((prev) => !prev)
            }}
            className="flex h-8 items-center gap-1 rounded-lg bg-primary/10 px-2.5 text-label font-medium text-primary transition-colors hover:bg-primary/15"
          >
            <AppIcon name={addingPrompt ? 'close' : 'add'} size={14} />
            <span>{addingPrompt ? '收起' : '新增'}</span>
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {addingPrompt && (
          <InlinePromptEditor
            prompt={null}
            isNew
            onSave={handleSavePrompt}
            onCancel={() => setAddingPrompt(false)}
          />
        )}

        {sortedSummaryPrompts.map((prompt) => {
          const isEditing = editingPromptId === prompt.id
          const isConfirmingDelete = deletingPromptId === prompt.id

          if (isEditing) {
            return (
              <InlinePromptEditor
                key={prompt.id}
                prompt={prompt}
                onSave={handleSavePrompt}
                onCancel={() => setEditingPromptId(null)}
              />
            )
          }

          return (
            <div
              key={prompt.id}
              className="group flex items-center justify-between gap-3 rounded-lg border border-white/70 bg-white/50 px-3 py-2.5 transition-colors hover:bg-blue-50/40 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
            >
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-body font-medium text-text-primary">
                    {prompt.name}
                  </span>
                  {prompt.isDefault && (
                    <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-tiny font-medium text-primary">
                      预设
                    </span>
                  )}
                </div>
                {prompt.description && (
                  <div className="mt-0.5 truncate text-caption text-text-secondary">
                    {prompt.description}
                  </div>
                )}
              </div>

              {isConfirmingDelete ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="text-caption text-rose-600">确认删除？</span>
                  <button
                    type="button"
                    disabled={deletingPromptBusy}
                    onClick={() => {
                      void handleConfirmDeletePrompt(prompt.id)
                    }}
                    className="rounded-lg bg-red-600 px-2.5 py-1 text-label font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {deletingPromptBusy ? '删除中' : '确认'}
                  </button>
                  <button
                    type="button"
                    disabled={deletingPromptBusy}
                    onClick={() => setDeletingPromptId(null)}
                    className="rounded-lg border border-gray-200 bg-sidebar px-2.5 py-1 text-label text-text-secondary transition-colors hover:bg-gray-100 dark:border-white/10 dark:bg-white/5"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                  <button
                    type="button"
                    onClick={() => {
                      setAddingPrompt(false)
                      setDeletingPromptId(null)
                      setEditingPromptId(prompt.id)
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/10"
                    title="编辑"
                    aria-label={`编辑 ${prompt.name}`}
                  >
                    <AppIcon name="edit" size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPromptId(null)
                      setDeletingPromptId(prompt.id)
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"
                    title="删除"
                    aria-label={`删除 ${prompt.name}`}
                  >
                    <AppIcon name="delete" size={16} />
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
