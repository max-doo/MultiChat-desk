import { useEffect, useRef, useState } from 'react'
import type {
  EpubMetadata,
  EpubOpenResult,
  EpubSearchMatch,
  EpubTocItem
} from '../../../../../shared/types/epub'
import { AppIcon } from '../../icons/AppIcon'

export type EpubSidebarTab = 'toc' | 'info' | 'search'

interface EpubSidebarProps {
  book: EpubOpenResult
  activeTab: EpubSidebarTab
  onTabChange: (tab: EpubSidebarTab) => void
  currentSpineIndex: number
  isEditMode: boolean
  isReadOnly: boolean
  onSelectTocItem: (item: EpubTocItem) => void
  // 目录重命名
  tocLabelOverrides: Record<string, string>
  onRenameTocItem: (item: EpubTocItem, nextLabel: string) => void
  // 元数据与封面
  draftMetadata: EpubMetadata
  coverPreviewUrl: string | null
  onMetadataChange: (patch: Partial<EpubMetadata>) => void
  onPickCover: () => void
  onEnterEditMode?: () => void
  // 搜索
  searchQuery: string
  searchResults: EpubSearchMatch[]
  searching: boolean
  activeSearchIndex: number
  onSearchQueryChange: (query: string) => void
  onSelectSearchResult: (match: EpubSearchMatch, index: number) => void
}

export function tocOverrideKey(href: string, fragment: string | null): string {
  return `${href}#${fragment ?? ''}`
}

function TocTreeNode({
  item,
  depth,
  currentSpineIndex,
  isEditMode,
  tocLabelOverrides,
  onSelectTocItem,
  onRenameTocItem
}: {
  item: EpubTocItem
  depth: number
  currentSpineIndex: number
  isEditMode: boolean
  tocLabelOverrides: Record<string, string>
  onSelectTocItem: (item: EpubTocItem) => void
  onRenameTocItem: (item: EpubTocItem, nextLabel: string) => void
}): JSX.Element {
  const [expanded, setExpanded] = useState(true)
  const [editing, setEditing] = useState(false)
  const displayLabel = tocLabelOverrides[tocOverrideKey(item.href, item.fragment)] ?? item.label
  const [draftLabel, setDraftLabel] = useState(displayLabel)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setDraftLabel(displayLabel)
  }, [displayLabel])

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const active = item.spineIndex >= 0 && item.spineIndex === currentSpineIndex
  const hasChildren = item.children.length > 0

  const commitRename = () => {
    const trimmed = draftLabel.trim()
    setEditing(false)
    if (trimmed && trimmed !== displayLabel) {
      onRenameTocItem(item, trimmed)
    } else {
      setDraftLabel(displayLabel)
    }
  }

  return (
    <div>
      <div
        className={`group flex items-center gap-1 rounded-md py-1 pr-1.5 transition-colors ${
          active
            ? 'bg-primary-fill/12 text-primary font-medium'
            : 'text-fg-secondary hover:bg-surface-hover hover:text-fg-primary'
        }`}
        style={{ paddingLeft: `${8 + depth * 12}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="w-4 h-4 flex items-center justify-center rounded text-fg-muted hover:text-fg-primary shrink-0"
            aria-label={expanded ? '折叠目录' : '展开目录'}
          >
            <AppIcon name={expanded ? 'expand_more' : 'chevron_right'} size={14} />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}

        {editing ? (
          <input
            ref={inputRef}
            type="text"
            value={draftLabel}
            onChange={(e) => setDraftLabel(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitRename()
              } else if (e.key === 'Escape') {
                setDraftLabel(displayLabel)
                setEditing(false)
              }
            }}
            className="flex-1 min-w-0 h-6 px-1.5 rounded bg-surface-input border border-primary text-label text-fg-primary outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => onSelectTocItem(item)}
            className="flex-1 min-w-0 text-left text-label truncate py-0.5"
            title={displayLabel}
          >
            {displayLabel}
          </button>
        )}

        {isEditMode && !editing && item.href && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              setEditing(true)
            }}
            className="opacity-0 group-hover:opacity-100 w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg-primary hover:bg-surface-active transition-opacity shrink-0"
            title="重命名目录项"
            aria-label="重命名目录项"
          >
            <AppIcon name="edit" size={12} />
          </button>
        )}
      </div>

      {hasChildren && expanded && (
        <div>
          {item.children.map((child) => (
            <TocTreeNode
              key={child.id}
              item={child}
              depth={depth + 1}
              currentSpineIndex={currentSpineIndex}
              isEditMode={isEditMode}
              tocLabelOverrides={tocLabelOverrides}
              onSelectTocItem={onSelectTocItem}
              onRenameTocItem={onRenameTocItem}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export default function EpubSidebar({
  book,
  activeTab,
  onTabChange,
  currentSpineIndex,
  isEditMode,
  isReadOnly,
  onSelectTocItem,
  tocLabelOverrides,
  onRenameTocItem,
  draftMetadata,
  coverPreviewUrl,
  onMetadataChange,
  onPickCover,
  onEnterEditMode,
  searchQuery,
  searchResults,
  searching,
  activeSearchIndex,
  onSearchQueryChange,
  onSelectSearchResult
}: EpubSidebarProps): JSX.Element {
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (activeTab === 'search') {
      const id = window.setTimeout(() => {
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }, 40)
      return () => window.clearTimeout(id)
    }
    return undefined
  }, [activeTab])

  const tabBtnClass = (tab: EpubSidebarTab): string =>
    `flex-1 h-7 rounded-md text-label font-medium transition-colors flex items-center justify-center gap-1 ${
      activeTab === tab
        ? 'bg-surface-elevated text-fg-primary shadow-control'
        : 'text-fg-muted hover:text-fg-primary'
    }`

  return (
    <aside className="w-64 shrink-0 border-r border-border-subtle bg-surface-chrome flex flex-col overflow-hidden select-none">
      {/* 顶部三页签 */}
      <div className="p-2 border-b border-border-subtle">
        <div className="p-0.5 rounded-lg bg-surface-subtle flex items-center gap-0.5">
          <button type="button" onClick={() => onTabChange('toc')} className={tabBtnClass('toc')}>
            <AppIcon name="account_tree" size={14} />
            <span>目录</span>
          </button>
          <button type="button" onClick={() => onTabChange('info')} className={tabBtnClass('info')}>
            <AppIcon name="info" size={14} />
            <span>信息</span>
          </button>
          <button type="button" onClick={() => onTabChange('search')} className={tabBtnClass('search')}>
            <AppIcon name="search" size={14} />
            <span>搜索</span>
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto p-2">
        {activeTab === 'toc' && (
          <div className="space-y-0.5">
            {book.toc.length === 0 ? (
              <div className="py-8 text-center text-caption text-fg-muted">暂无目录项</div>
            ) : (
              book.toc.map((item) => (
                <TocTreeNode
                  key={item.id}
                  item={item}
                  depth={0}
                  currentSpineIndex={currentSpineIndex}
                  isEditMode={isEditMode}
                  tocLabelOverrides={tocLabelOverrides}
                  onSelectTocItem={onSelectTocItem}
                  onRenameTocItem={onRenameTocItem}
                />
              ))
            )}
          </div>
        )}

        {activeTab === 'info' && (
          <div className="space-y-3 p-1">
            {/* 封面 */}
            <div className="flex flex-col items-center gap-2">
              <div className="w-32 aspect-[3/4] rounded-lg border border-border-subtle bg-surface-elevated overflow-hidden flex items-center justify-center shadow-sm">
                {coverPreviewUrl ? (
                  <img src={coverPreviewUrl} alt={draftMetadata.title} className="w-full h-full object-cover" />
                ) : (
                  <AppIcon name="auto_stories" size={24} className="text-fg-subtle" />
                )}
              </div>
              {isEditMode && !book.encrypted && !isReadOnly && (
                <button
                  type="button"
                  onClick={onPickCover}
                  className="h-7 px-2.5 rounded-md border border-border-subtle bg-surface-elevated text-label text-fg-secondary hover:text-fg-primary hover:bg-surface-hover transition-colors flex items-center gap-1"
                >
                  <AppIcon name="image" size={14} />
                  <span>更换封面</span>
                </button>
              )}
            </div>

            {isEditMode && !book.encrypted && !isReadOnly ? (
              <div className="space-y-2.5">
                <label className="block">
                  <span className="block text-caption text-fg-muted mb-1">书名</span>
                  <input
                    type="text"
                    value={draftMetadata.title}
                    onChange={(e) => onMetadataChange({ title: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md border border-border-subtle bg-surface-input text-body text-fg-primary focus:border-primary outline-none"
                  />
                </label>
                <label className="block">
                  <span className="block text-caption text-fg-muted mb-1">作者</span>
                  <input
                    type="text"
                    value={draftMetadata.creator}
                    onChange={(e) => onMetadataChange({ creator: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md border border-border-subtle bg-surface-input text-body text-fg-primary focus:border-primary outline-none"
                  />
                </label>
                <label className="block">
                  <span className="block text-caption text-fg-muted mb-1">出版社</span>
                  <input
                    type="text"
                    value={draftMetadata.publisher}
                    onChange={(e) => onMetadataChange({ publisher: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md border border-border-subtle bg-surface-input text-body text-fg-primary focus:border-primary outline-none"
                  />
                </label>
                <label className="block">
                  <span className="block text-caption text-fg-muted mb-1">语言</span>
                  <input
                    type="text"
                    value={draftMetadata.language}
                    onChange={(e) => onMetadataChange({ language: e.target.value })}
                    placeholder="如 zh-CN / en"
                    className="w-full h-8 px-2.5 rounded-md border border-border-subtle bg-surface-input text-body text-fg-primary focus:border-primary outline-none"
                  />
                </label>
                <label className="block">
                  <span className="block text-caption text-fg-muted mb-1">简介</span>
                  <textarea
                    rows={4}
                    value={draftMetadata.description}
                    onChange={(e) => onMetadataChange({ description: e.target.value })}
                    className="w-full p-2 rounded-md border border-border-subtle bg-surface-input text-label text-fg-primary focus:border-primary outline-none resize-y"
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-2 text-label select-text">
                <div>
                  <div className="text-caption text-fg-muted">书名</div>
                  <div className="text-body font-semibold text-fg-primary break-words">
                    {draftMetadata.title || '未命名图书'}
                  </div>
                </div>
                {draftMetadata.creator && (
                  <div>
                    <div className="text-caption text-fg-muted">作者</div>
                    <div className="text-fg-secondary break-words">{draftMetadata.creator}</div>
                  </div>
                )}
                {draftMetadata.publisher && (
                  <div>
                    <div className="text-caption text-fg-muted">出版社</div>
                    <div className="text-fg-secondary break-words">{draftMetadata.publisher}</div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <div className="text-caption text-fg-muted">格式版本</div>
                    <div className="text-fg-secondary">EPUB {book.version || '3.0'}</div>
                  </div>
                  <div>
                    <div className="text-caption text-fg-muted">章节 / 大小</div>
                    <div className="text-fg-secondary">
                      {book.spine.length} 章 · {formatBytes(book.size)}
                    </div>
                  </div>
                </div>
                {draftMetadata.language && (
                  <div>
                    <div className="text-caption text-fg-muted">语言</div>
                    <div className="text-fg-secondary">{draftMetadata.language}</div>
                  </div>
                )}
                {draftMetadata.description && (
                  <div>
                    <div className="text-caption text-fg-muted">简介</div>
                    <p className="text-fg-secondary whitespace-pre-wrap leading-relaxed break-words">
                      {draftMetadata.description}
                    </p>
                  </div>
                )}
                {!book.encrypted && !isReadOnly && onEnterEditMode && (
                  <button
                    type="button"
                    onClick={onEnterEditMode}
                    className="w-full mt-2 h-8 rounded-md border border-border-subtle bg-surface-elevated text-label font-medium text-fg-secondary hover:text-fg-primary hover:bg-surface-hover transition-colors flex items-center justify-center gap-1.5"
                  >
                    <AppIcon name="edit" size={14} />
                    <span>编辑图书信息</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'search' && (
          <div className="space-y-2">
            <div className="relative">
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                placeholder="搜索全书内容…"
                className="w-full h-8 pl-7 pr-7 rounded-md border border-border-subtle bg-surface-input text-body text-fg-primary focus:border-primary outline-none"
              />
              <AppIcon
                name="search"
                size={14}
                className="absolute left-2 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchQueryChange('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg-primary"
                  aria-label="清空搜索"
                >
                  <AppIcon name="close" size={12} />
                </button>
              )}
            </div>

            {searching ? (
              <div className="py-6 text-center text-caption text-fg-muted">正在搜索全书…</div>
            ) : !searchQuery.trim() ? (
              <div className="py-6 text-center text-caption text-fg-muted">输入关键词后将在全书章节中检索</div>
            ) : searchResults.length === 0 ? (
              <div className="py-6 text-center text-caption text-fg-muted">未找到匹配内容</div>
            ) : (
              <>
                <div className="px-1 text-caption text-fg-muted">
                  共找到 {searchResults.length} 处匹配{searchResults.length >= 200 ? '（已截断）' : ''}
                </div>
                <div className="space-y-1">
                  {searchResults.map((match, idx) => {
                    const active = idx === activeSearchIndex
                    return (
                      <button
                        key={`${match.spineIndex}-${match.matchIndexInChapter}-${idx}`}
                        type="button"
                        onClick={() => onSelectSearchResult(match, idx)}
                        className={`w-full text-left p-2 rounded-md border transition-colors ${
                          active
                            ? 'border-primary/40 bg-primary-fill/10 text-fg-primary'
                            : 'border-transparent hover:bg-surface-hover text-fg-secondary'
                        }`}
                      >
                        <div className="text-caption font-medium text-primary truncate mb-0.5">
                          {match.chapterLabel}
                        </div>
                        <div className="text-label leading-snug line-clamp-2 break-words">
                          {match.snippet}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
