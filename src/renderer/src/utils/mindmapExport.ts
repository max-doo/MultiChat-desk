import { globalCSS } from 'markmap-view'
import mindmapCSS from '../styles/localMindmap.css?inline'
import { mindmapMarkdownToFreemindXml } from './mindmapFreemind'

interface PreparedMindmapSvg {
  svgString: string
  width: number
  height: number
  backgroundColor: string
  title: string
}

const MINDMAP_EXPORT_THEME_VARS = [
  '--reader-canvas-bg',
  '--color-surface-rgb',
  '--color-surface-solid-rgb',
  '--color-surface-elevated-rgb',
  '--color-surface-subtle-rgb',
  '--color-surface-subtle-alpha',
  '--color-surface-active-rgb',
  '--color-surface-active-alpha',
  '--color-border-rgb',
  '--color-border-strong-rgb',
  '--color-border-strong-alpha',
  '--color-fg-primary-rgb',
  '--color-fg-muted-rgb',
  '--color-fg-subtle-rgb',
  '--color-primary-rgb',
  '--color-success-rgb',
  '--color-highlight-rgb',
  '--color-on-highlight-rgb',
  '--mm-canvas-bg',
  '--mm-link',
  '--mm-hit-bg',
  '--mm-root-bg',
  '--mm-root-fg',
  '--mm-l1-bg',
  '--mm-l1-fg',
  '--mm-l1-border',
  '--mm-l2-fg',
  '--mm-l2-hover',
  '--mm-selection',
  '--mm-selection-fill',
  '--mm-drag-bg',
  '--mm-drag-border',
  '--mm-drag-fg',
  '--mm-drop',
  '--mm-editing',
  '--mm-highlight-bg',
  '--mm-highlight-fg',
  '--mm-btn-bg',
  '--mm-btn-border',
  '--mm-btn-fg',
  '--mm-btn-hover-bg',
  '--mm-btn-hover-border',
  '--mm-btn-hover-fg',
  '--mm-btn-active-bg',
  '--mm-btn-active-border',
  '--mm-btn-active-fg'
] as const

function resolveSvgBackground(svgEl: SVGSVGElement): string {
  const computed = getComputedStyle(svgEl)
  if (computed.backgroundColor && computed.backgroundColor !== 'rgba(0, 0, 0, 0)') {
    return computed.backgroundColor
  }
  const canvasToken = computed.getPropertyValue('--mm-canvas-bg').trim()
  if (canvasToken) return canvasToken
  const surfaceRgb = computed.getPropertyValue('--color-surface-rgb').trim()
  if (surfaceRgb) return `rgb(${surfaceRgb.replace(/\s+/g, ', ')})`
  return 'transparent'
}

function prepareExportSvg(svgEl: SVGSVGElement | null, title: string): PreparedMindmapSvg | null {
  const gEl = svgEl?.querySelector('g')
  if (!svgEl || !gEl) return null
  const computed = getComputedStyle(svgEl)
  const backgroundColor = resolveSvgBackground(svgEl)

  const bbox = gEl.getBBox()
  const padding = 40
  const minX = Math.floor(bbox.x - padding)
  const minY = Math.floor(bbox.y - padding)
  const width = Math.max(200, Math.ceil(bbox.width + padding * 2))
  const height = Math.max(100, Math.ceil(bbox.height + padding * 2))
  const clone = svgEl.cloneNode(true) as SVGSVGElement

  // 导出正文，不保留选中、编辑、临时变更标记和操作按钮。
  clone.classList.remove('mm-readonly')
  clone.querySelector('g')?.removeAttribute('transform')
  clone.querySelectorAll('.mm-selected, .mm-editing, .mm-changed').forEach(el => {
    el.classList.remove('mm-selected', 'mm-editing', 'mm-changed')
  })
  clone.querySelectorAll('.mm-node-btns-anchor').forEach(el => el.remove())
  clone.querySelectorAll('[contenteditable], [data-original-text]').forEach(el => {
    el.removeAttribute('contenteditable')
    el.removeAttribute('data-original-text')
  })

  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
  clone.setAttribute('viewBox', `${minX} ${minY} ${width} ${height}`)
  clone.setAttribute('width', `${width}`)
  clone.setAttribute('height', `${height}`)
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.background = backgroundColor
  for (const name of MINDMAP_EXPORT_THEME_VARS) {
    const value = computed.getPropertyValue(name).trim()
    if (value) clone.style.setProperty(name, value)
  }

  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
  bgRect.setAttribute('x', `${minX}`)
  bgRect.setAttribute('y', `${minY}`)
  bgRect.setAttribute('width', `${width}`)
  bgRect.setAttribute('height', `${height}`)
  bgRect.setAttribute('fill', backgroundColor)
  clone.insertBefore(bgRect, clone.firstChild)

  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style')
  styleEl.textContent = `${globalCSS}\n${mindmapCSS}\n
    .mm-node-item { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
    .mm-node-l2, .mm-node-l2:hover { background-color: transparent !important; }
    .mm-node-btns-anchor { display: none !important; }
  `
  clone.insertBefore(styleEl, clone.firstChild)

  return {
    svgString: new XMLSerializer().serializeToString(clone),
    width,
    height,
    backgroundColor,
    title: title.replace(/<[^>]*>/g, '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'mindmap'
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  try {
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    URL.revokeObjectURL(url)
  }
}

export function exportMindmapSvg(svgEl: SVGSVGElement | null, title: string): string {
  try {
    const data = prepareExportSvg(svgEl, title)
    if (!data) return '导出失败，未找到导图内容'
    downloadBlob(new Blob([data.svgString], { type: 'image/svg+xml;charset=utf-8' }), `${data.title}.svg`)
    return 'SVG 已导出'
  } catch {
    return '导出 SVG 失败'
  }
}

export function downloadMindmapMarkdown(markdown: string, title: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.replace(/[<>:"/\\|?*]/g, '_') || 'mindmap'}.md`
  link.click()
  URL.revokeObjectURL(url)
}

export function exportMindmapFreemind(markdown: string, title: string): string {
  try {
    const xml = mindmapMarkdownToFreemindXml(markdown)
    const filename = `${title.replace(/[<>:"/\\|?*]/g, '_').trim() || 'mindmap'}.mm`
    downloadBlob(new Blob([xml], { type: 'application/x-freemind;charset=utf-8' }), filename)
    return 'Freemind 文件已导出'
  } catch {
    return '导出 Freemind 失败'
  }
}

export async function exportMindmapPng(svgEl: SVGSVGElement | null, title: string): Promise<string> {
  try {
    const data = prepareExportSvg(svgEl, title)
    if (!data) return '导出失败，未找到导图内容'
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('无法加载导图 SVG'))
      img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(data.svgString)))}`
    })

    const canvas = document.createElement('canvas')
    canvas.width = data.width * 2
    canvas.height = data.height * 2
    const ctx = canvas.getContext('2d')
    if (!ctx) return '导出失败，无法创建画布'
    ctx.fillStyle = data.backgroundColor
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) return '导出失败'
    downloadBlob(blob, `${data.title}.png`)
    return 'PNG 图片已导出'
  } catch {
    return '导出 PNG 失败'
  }
}
