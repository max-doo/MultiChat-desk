import { useEffect, useMemo, useState } from 'react'
import { shortcutInitial } from './bookmarkUtils'

export interface FaviconImageProps {
  url: string
  favicon?: string
  title: string
  className?: string
  networkFallback?: boolean
}

function faviconSources(url: string, favicon?: string, networkFallback = true): string[] {
  const sources: string[] = []
  const add = (value: string | null | undefined): void => {
    if (!value || sources.includes(value)) return
    sources.push(value)
  }

  if (favicon && (/^data:image\//i.test(favicon) || /^https?:\/\//i.test(favicon))) {
    add(favicon)
  }
  if (!networkFallback) return sources
  try {
    const parsed = new URL(url)
    const host = parsed.hostname
    if (!host) return sources
    add(
      parsed.protocol === 'https:'
        ? `${parsed.origin}/favicon.ico`
        : `https://${host}/favicon.ico`
    )
    add(`https://favicon.im/${encodeURIComponent(host)}?larger=true`)
    add(`https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`)
    add(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`)
  } catch {
    // 非标准网址只保留显式 favicon。
  }
  return sources
}

export function FaviconImage({
  url,
  favicon,
  title,
  className = '',
  networkFallback = true
}: FaviconImageProps): JSX.Element {
  const sources = useMemo(
    () => faviconSources(url, favicon, networkFallback),
    [url, favicon, networkFallback]
  )
  const [sourceIndex, setSourceIndex] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const source = sources[sourceIndex]

  useEffect(() => {
    setSourceIndex(0)
    setLoaded(false)
  }, [url, favicon, networkFallback])

  useEffect(() => {
    if (!source || loaded) return
    const timer = window.setTimeout(() => {
      setSourceIndex((index) => index + 1)
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [source, loaded])

  return (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden text-label font-semibold ${className}`}
      aria-hidden="true"
    >
      {!loaded && <span className="select-none">{shortcutInitial(title, url)}</span>}
      {source && (
        <img
          key={source}
          src={source}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false)
            setSourceIndex((index) => index + 1)
          }}
          className={`absolute inset-0 h-full w-full object-contain transition-opacity ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </span>
  )
}
