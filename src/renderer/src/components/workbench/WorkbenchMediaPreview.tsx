import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  type WorkbenchFileNode
} from '../../../../shared/types/workbench'
import { useSurfaceActive } from '../../store/workbenchPaneContext'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { formatFileSize } from '../../utils/formatBytes'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import { PreviewFallbackState, PreviewHeader } from './WorkbenchPreviewChrome'

interface AudioCapableMediaElement extends HTMLMediaElement {
  webkitAudioDecodedByteCount?: number
  audioTracks?: { length: number }
}

export default function WorkbenchMediaPreview({
  isActive = true
}: {
  isActive?: boolean
}): JSX.Element {
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileUrl = useWorkbenchStore((s) => s.activeFileUrl)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const surfaceActive = useSurfaceActive()

  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const audioProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [audioWarning, setAudioWarning] = useState(false)

  const extension = useMemo(
    () => activeFilePath?.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '',
    [activeFilePath]
  )
  const isVideo = VIDEO_EXTENSIONS.has(extension)
  const isAudio = AUDIO_EXTENSIONS.has(extension)
  const formattedSize = useMemo(() => formatFileSize(activeFileSize), [activeFileSize])

  const mediaNode = useMemo<WorkbenchFileNode>(() => {
    const path = activeFilePath || `preview${extension || '.mp4'}`
    return {
      id: path,
      name: path.split(/[/\\]/).pop() || path,
      path,
      fullPath: path,
      isDirectory: false,
      extension,
      category: 'media'
    }
  }, [activeFilePath, extension])

  const clearAudioProbe = useCallback(() => {
    if (audioProbeTimerRef.current) {
      clearTimeout(audioProbeTimerRef.current)
      audioProbeTimerRef.current = null
    }
  }, [])

  useLayoutEffect(() => {
    setLoadError(false)
    setAudioWarning(false)
    clearAudioProbe()

    const media = mediaRef.current
    if (media && activeFileUrl && media.getAttribute('src') !== activeFileUrl) {
      media.setAttribute('src', activeFileUrl)
      media.load()
    }
    return () => {
      clearAudioProbe()
      if (!media) return
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
  }, [activeFileUrl, clearAudioProbe])

  useEffect(() => {
    if (isActive && surfaceActive) return
    mediaRef.current?.pause()
    clearAudioProbe()
  }, [clearAudioProbe, isActive, surfaceActive])

  const handlePlaying = useCallback(() => {
    clearAudioProbe()
    if (!isVideo) return

    audioProbeTimerRef.current = setTimeout(() => {
      const media = mediaRef.current as AudioCapableMediaElement | null
      if (!media || media.paused || media.ended || media.error) return
      const decodedBytes = media.webkitAudioDecodedByteCount
      if (typeof decodedBytes !== 'number') return
      if (decodedBytes > 0) {
        setAudioWarning(false)
        return
      }
      if (media.audioTracks && media.audioTracks.length === 0) return
      setAudioWarning(true)
    }, 1000)
  }, [clearAudioProbe, isVideo])

  const handleMediaError = useCallback(() => {
    setLoadError(true)
    setAudioWarning(false)
    clearAudioProbe()
  }, [clearAudioProbe])

  const handleLoadedMetadata = useCallback(() => {
    setLoadError(false)
    setAudioWarning(false)
    clearAudioProbe()
  }, [clearAudioProbe])

  const mediaElement = isVideo ? (
    <video
      key={activeFileUrl}
      ref={(node) => {
        mediaRef.current = node
      }}
      src={activeFileUrl || undefined}
      controls
      preload="metadata"
      playsInline
      className="h-full w-full object-contain"
      onPlaying={handlePlaying}
      onLoadedMetadata={handleLoadedMetadata}
      onError={handleMediaError}
    />
  ) : (
    <audio
      key={activeFileUrl}
      ref={(node) => {
        mediaRef.current = node
      }}
      src={activeFileUrl || undefined}
      controls
      preload="metadata"
      className="w-full"
      onLoadedMetadata={handleLoadedMetadata}
      onError={handleMediaError}
    />
  )

  return (
    <div className="flex-1 h-full flex flex-col overflow-hidden bg-surface-hover">
      <PreviewHeader
        left={
          <>
            <FileTypeIcon node={mediaNode} className="w-[19px] h-[19px]" />
            <span className="font-medium text-fg-primary truncate" title={activeFilePath || ''}>
              {activeFilePath}
            </span>
            {formattedSize && (
              <span className="shrink-0 text-label text-fg-muted">{formattedSize}</span>
            )}
          </>
        }
        right={
          <button
            type="button"
            onClick={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
            className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg-primary transition-colors"
            title="在系统默认程序中打开"
          >
            <AppIcon name="open_in_new" size={19} />
          </button>
        }
      />

      {audioWarning && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-tint/10 px-3 py-2 text-body text-warning"
        >
          <AppIcon name="volume_off" size={16} />
          <span>未检测到可播放的音轨</span>
        </div>
      )}

      {!activeFileUrl || loadError || (!isVideo && !isAudio) ? (
        <PreviewFallbackState
          icon={<FileTypeIcon node={mediaNode} className="w-12 h-12 mb-2" />}
          title="无法在应用内播放"
          actionLabel="在系统默认程序中打开"
          onAction={() => {
            if (activeFilePath) void openInSystem(activeFilePath)
          }}
        />
      ) : isVideo ? (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-image-canvas-dark">{mediaElement}</div>
      ) : (
        <div className="flex flex-1 items-center justify-center bg-surface-hover px-8">
          <div className="flex w-full max-w-xl flex-col items-center gap-6">
            <FileTypeIcon node={mediaNode} className="w-20 h-20" />
            {mediaElement}
          </div>
        </div>
      )}
    </div>
  )
}
