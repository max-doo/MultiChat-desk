import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationMindmap } from '../../../shared/types/notes'
import { MindmapEditor } from './ConversationMindmapPanel'
import MindmapActionsMenu from './MindmapActionsMenu'
import type { LocalMindmapPanelRef } from './LocalMindmapPanel'
import { downloadMindmapMarkdown, exportMindmapFreemind } from '../utils/mindmapExport'
import { useAppearanceStore } from '../store/appearanceStore'

export default function StandaloneMindmapPanel({ onOpenMubu }: { onOpenMubu: () => void }): JSX.Element {
  const [map, setMap] = useState<ConversationMindmap | null>(null)
  const [error, setError] = useState('')
  const panelRef = useRef<LocalMindmapPanelRef | null>(null)
  const appTheme = useAppearanceStore(state => state.resolvedTheme)
  // 独立导图在全局库（= 默认知识库 mindmaps/）：取第一张无来源导图；
  // 一张都没有时首次打开创建空白图。不再依附 local-mindmap-legacy 伪会话记录。
  const reload = useCallback(async () => {
    const result = await window.api.mindmapLibraryList()
    if (!result.success) { setError(result.error || '读取本地导图失败'); return }
    const entry = result.data?.global.find(item => !item.source)
    if (entry) {
      setMap({
        id: entry.id,
        title: entry.title,
        markdown: entry.markdown,
        platform: entry.platform || '',
        sourceRevision: 0,
        createdAt: entry.updatedAt,
        updatedAt: entry.updatedAt,
        source: entry.source
      })
    } else {
      setMap(null)
    }
  }, [])
  useEffect(() => {
    let active = true
    const initialize = async (): Promise<void> => {
      const library = await window.api.mindmapLibraryList()
      if (!active) return
      if (!library.success) { setError(library.error || '初始化本地导图失败'); return }
      if (!library.data?.global.some(item => !item.source)) {
        const created = await window.api.mindmapLibraryCreate('global', {})
        if (!active) return
        if (!created.success) { setError(created.error || '初始化本地导图失败'); return }
      }
      await reload()
    }
    void initialize().catch(() => { if (active) setError('初始化本地导图失败，请重新打开') })
    const off = window.api.onNotesChanged(() => { if (active) void reload() })
    return () => { active = false; off() }
  }, [reload])
  if (!map) return <div className="p-4 text-sm text-text-secondary">{error || '正在载入本地导图…'}</div>
  return <MindmapEditor key={map.id} theme={appTheme} conversationId="" map={map} onReload={() => void reload()}
    panelRef={panelRef}
    controls={<>
      <MindmapActionsMenu
        onExportMarkdown={() => downloadMindmapMarkdown(panelRef.current?.getMarkdown() || map.markdown, map.title)}
        onExportPng={() => panelRef.current?.exportPng()}
        onExportSvg={() => panelRef.current?.exportSvg()}
        onExportFreemind={() => exportMindmapFreemind(panelRef.current?.getMarkdown() || map.markdown, map.title)}
      />
      <button className="px-2 py-1 text-sm text-text-secondary hover:text-primary" onClick={onOpenMubu}>打开幕布</button>
    </>}
    notice={error && <span className="text-sm text-red-600 dark:text-red-300">{error}</span>} />
}
