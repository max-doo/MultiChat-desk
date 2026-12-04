/**
 * Mermaid 渲染核心（延迟加载 + 序列化队列 + 有界缓存 + SVG 尺寸归一化 + 暗黑模式色彩适配）。
 *
 * 设计要点：
 * - 纯工具函数（isMermaidLanguage / normalizeMermaidSource / extractMermaidErrorMessage /
 *   extractMermaidSvgDimensions / normalizeMermaidSvg / isMermaidErrorSvg /
 *   adaptMermaidSvgForDarkTheme / computeLightboxInitialScale / 缓存存取）与 DOM 无关，
 *   可在 Node vitest 下直接单测；
 * - mermaid 库本体仅在 renderMermaidSvg 内通过动态 import('mermaid') 按需加载：
 *   1) 避免 Node 测试收集期触发 DOM 依赖报错；
 *   2) 让 Vite 自动拆分异步 chunk，不影响应用首屏加载；
 * - initialize + parse + render 通过串行队列排班，避免全局单例在亮/暗主题并发渲染时互相覆盖配置；
 * - 统一关闭各图表 useMaxWidth（gantt 固定 960px 基准宽度），并按 viewBox 归一化根节点像素宽高，
 *   防止宽横向图在内联容器或弹性弹窗中被压成极小尺寸；
 * - 暗黑模式结合完整 dark themeVariables、themeCSS 与 SVG 色相保留亮度后处理，
 *   自动反色硬编码的深色文字/描边并压暗高亮度底色，确保所有 Mermaid 图形均清晰可读；
 * - 每次 render 的 finally 清理 Mermaid 遗留的临时/错误 DOM 节点。
 */

export type MermaidTheme = 'light' | 'dark'

const MERMAID_LANGUAGES = new Set(['mermaid', 'mmd'])
const MERMAID_CACHE_MAX = 100
const FONT_FAMILY = '"Google Sans Flex", "Google Sans", "Noto Sans SC", "Helvetica Neue", sans-serif'

const svgCache = new Map<string, string>()

let renderQueue: Promise<unknown> = Promise.resolve()
let renderSeq = 0
let lastInitializedTheme: MermaidTheme | null = null

export function isMermaidLanguage(language: string | null | undefined): boolean {
  if (!language) return false
  return MERMAID_LANGUAGES.has(language.trim().toLowerCase())
}

export function normalizeMermaidSource(source: string): string {
  return source.replace(/\r\n?/g, '\n').trim()
}

export function extractMermaidErrorMessage(err: unknown): string {
  let raw = ''
  if (typeof err === 'string') {
    raw = err
  } else if (err instanceof Error) {
    raw = err.message
  } else if (err && typeof err === 'object') {
    const obj = err as { str?: unknown; message?: unknown }
    if (typeof obj.str === 'string' && obj.str.trim()) {
      raw = obj.str
    } else if (typeof obj.message === 'string' && obj.message.trim()) {
      raw = obj.message
    }
  }
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return '图表语法无效'
  const joined = lines.slice(0, 3).join('\n')
  return joined.length > 300 ? `${joined.slice(0, 297)}...` : joined
}

function parseNonPercentNumber(raw: string | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.endsWith('%')) return null
  const match = /^([+-]?\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed)
  if (!match) return null
  const num = Number(match[1])
  return Number.isFinite(num) && num > 0 ? num : null
}

/**
 * 从 Mermaid 输出的 SVG 字符串中提取真实像素尺寸：
 * 优先解析 viewBox 的宽高，其次回退到非百分比 width/height 属性。
 */
export function extractMermaidSvgDimensions(svg: string): { width: number; height: number } | null {
  const openTagMatch = /<svg\b([^>]*)>/i.exec(svg)
  if (!openTagMatch) return null
  const attrs = openTagMatch[1]

  const viewBoxMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const viewBoxRaw = viewBoxMatch?.[1] ?? viewBoxMatch?.[2]
  if (viewBoxRaw) {
    const parts = viewBoxRaw
      .trim()
      .split(/[\s,]+/)
      .map((item) => Number(item))
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return {
        width: Math.ceil(parts[2]),
        height: Math.ceil(parts[3])
      }
    }
  }

  const widthMatch = /\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const heightMatch = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const w = parseNonPercentNumber(widthMatch?.[1] ?? widthMatch?.[2])
  const h = parseNonPercentNumber(heightMatch?.[1] ?? heightMatch?.[2])
  if (w !== null && h !== null) {
    return { width: Math.ceil(w), height: Math.ceil(h) }
  }
  return null
}

/**
 * 检测 SVG 是否为 Mermaid 内建错误占位图或无效空壳。
 */
export function isMermaidErrorSvg(svg: string): boolean {
  if (!svg || !svg.includes('<svg')) return true
  if (/aria-roledescription\s*=\s*["']error["']/i.test(svg)) return true
  if (/class\s*=\s*["'][^"']*\berror-icon\b[^"']*["']/i.test(svg)) return true
  if (svg.includes('Syntax error in text')) return true
  return false
}

/**
 * 归一化 SVG 根元素尺寸：去除 width="100%" / max-width 等缩放约束，
 * 写入基于 viewBox 的明确像素 width/height，使内联与 Lightbox 都能保持可读比例。
 */
export function normalizeMermaidSvg(svg: string): string {
  const dims = extractMermaidSvgDimensions(svg)
  if (!dims) return svg
  return svg.replace(/<svg\b([^>]*)>/i, (_full, rawAttrs: string) => {
    let attrs = rawAttrs
      .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')

    attrs = attrs.replace(/\s+\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_styleFull, dQuote: string | undefined, sQuote: string | undefined) => {
      const styleText = dQuote ?? sQuote ?? ''
      const kept = styleText
        .split(';')
        .map((decl) => decl.trim())
        .filter((decl) => {
          if (!decl) return false
          const prop = decl.split(':')[0]?.trim().toLowerCase()
          return prop !== 'width' && prop !== 'max-width' && prop !== 'height'
        })
      return kept.length > 0 ? ` style="${kept.join('; ')}"` : ''
    })

    return `<svg${attrs} width="${dims.width}" height="${dims.height}">`
  })
}

// —————————————————————————————— 暗黑模式 SVG 色彩自适应（色相保留） ——————————————————————————————

interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  navy: [0, 0, 128],
  midnightblue: [25, 25, 112],
  whitesmoke: [245, 245, 245],
  ivory: [255, 255, 240],
  snow: [255, 250, 250],
  ghostwhite: [248, 248, 255],
  aliceblue: [240, 248, 255],
  beige: [245, 245, 220],
  linen: [250, 240, 230],
  cornsilk: [255, 248, 220],
  honeydew: [240, 255, 240],
  lavender: [230, 230, 250],
  mintcream: [245, 255, 250],
  seashell: [255, 245, 238],
  oldlace: [253, 245, 230],
  floralwhite: [255, 250, 240],
  lightgrey: [211, 211, 211],
  lightgray: [211, 211, 211],
  gainsboro: [220, 220, 220],
  silver: [192, 192, 192]
}

function parseCssColor(raw: string): RgbaColor | null {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed === 'none' || trimmed === 'transparent' || trimmed === 'inherit' || trimmed === 'currentcolor') {
    return null
  }
  if (trimmed.startsWith('url(') || trimmed.startsWith('var(')) {
    return null
  }

  const named = NAMED_COLORS[trimmed]
  if (named) {
    return { r: named[0], g: named[1], b: named[2], a: 1 }
  }

  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed)
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((ch) => parseInt(ch + ch, 16))
    return { r, g, b, a: 1 }
  }

  const hex4 = /^#([0-9a-f]{4})$/.exec(trimmed)
  if (hex4) {
    const [r, g, b, a] = hex4[1].split('').map((ch) => parseInt(ch + ch, 16))
    return { r, g, b, a: a / 255 }
  }

  const hex6 = /^#([0-9a-f]{6})$/.exec(trimmed)
  if (hex6) {
    const h = hex6[1]
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 1
    }
  }

  const hex8 = /^#([0-9a-f]{8})$/.exec(trimmed)
  if (hex8) {
    const h = hex8[1]
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: parseInt(h.slice(6, 8), 16) / 255
    }
  }

  const rgbMatch = /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(trimmed)
  if (rgbMatch) {
    const parseChannel = (val: string): number => {
      if (val.endsWith('%')) return Math.round(Math.min(100, Math.max(0, parseFloat(val))) * 2.55)
      return Math.round(Math.min(255, Math.max(0, parseFloat(val))))
    }
    let alpha = 1
    if (rgbMatch[4] !== undefined) {
      alpha = rgbMatch[4].endsWith('%') ? parseFloat(rgbMatch[4]) / 100 : parseFloat(rgbMatch[4])
      if (!Number.isFinite(alpha)) alpha = 1
      alpha = Math.min(1, Math.max(0, alpha))
    }
    return {
      r: parseChannel(rgbMatch[1]),
      g: parseChannel(rgbMatch[2]),
      b: parseChannel(rgbMatch[3]),
      a: alpha
    }
  }

  return null
}

function formatCssColor(c: RgbaColor): string {
  const clamp = (n: number): number => Math.round(Math.min(255, Math.max(0, n)))
  const r = clamp(c.r)
  const g = clamp(c.g)
  const b = clamp(c.b)
  if (c.a < 0.999) {
    const a = Math.round(c.a * 1000) / 1000
    return `rgba(${r}, ${g}, ${b}, ${a})`
  }
  const toHex = (n: number): string => n.toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function relativeLuminance(r: number, g: number, b: number): number {
  const linearize = (channel: number): number => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return { h: h / 6, s, l }
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  if (s === 0) {
    const v = Math.round(l * 255)
    return { r: v, g: v, b: v }
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
  }
}

function adaptDarkTextToLight(rawValue: string): string {
  const parsed = parseCssColor(rawValue)
  if (!parsed || parsed.a <= 0.05) return rawValue
  if (relativeLuminance(parsed.r, parsed.g, parsed.b) >= 0.35) return rawValue
  const { h, s } = rgbToHsl(parsed.r, parsed.g, parsed.b)
  if (s < 0.15) {
    return formatCssColor({ r: 229, g: 229, b: 229, a: parsed.a })
  }
  const lifted = hslToRgb(h, Math.min(s, 0.7), 0.82)
  return formatCssColor({ ...lifted, a: parsed.a })
}

function adaptLightSurfaceToDark(rawValue: string): string {
  const parsed = parseCssColor(rawValue)
  if (!parsed || parsed.a <= 0.05) return rawValue
  if (relativeLuminance(parsed.r, parsed.g, parsed.b) <= 0.72) return rawValue
  const { h, s, l } = rgbToHsl(parsed.r, parsed.g, parsed.b)
  const targetL = 0.16 + (1 - l) * 0.2
  const adapted = hslToRgb(h, Math.min(s, 0.45), targetL)
  return formatCssColor({ ...adapted, a: parsed.a })
}

function adaptDarkStrokeToLight(rawValue: string): string {
  const parsed = parseCssColor(rawValue)
  if (!parsed || parsed.a <= 0.05) return rawValue
  if (relativeLuminance(parsed.r, parsed.g, parsed.b) >= 0.22) return rawValue
  const { h, s } = rgbToHsl(parsed.r, parsed.g, parsed.b)
  if (s < 0.15) {
    return formatCssColor({ r: 158, g: 158, b: 158, a: parsed.a })
  }
  const lifted = hslToRgb(h, Math.min(s, 0.65), 0.62)
  return formatCssColor({ ...lifted, a: parsed.a })
}

type ColorKind = 'text' | 'surface' | 'stroke'

function transformCssPropertyColor(prop: string, value: string, kind: ColorKind): string {
  const importantMatch = /^(.*?)(\s*!important)\s*$/i.exec(value)
  const core = (importantMatch ? importantMatch[1] : value).trim()
  const suffix = importantMatch ? importantMatch[2] : ''
  let next = core
  if (kind === 'text') next = adaptDarkTextToLight(core)
  else if (kind === 'surface') next = adaptLightSurfaceToDark(core)
  else next = adaptDarkStrokeToLight(core)
  return next === core ? value : `${prop}: ${next}${suffix}`
}

function adaptStyleDeclarations(
  decls: string,
  fillKind: ColorKind,
  strokeKind: ColorKind = 'stroke'
): string {
  return decls
    .split(';')
    .map((part) => {
      const colonIdx = part.indexOf(':')
      if (colonIdx === -1) return part
      const propRaw = part.slice(0, colonIdx)
      const prop = propRaw.trim().toLowerCase()
      const val = part.slice(colonIdx + 1)
      if (prop === 'color') {
        const res = transformCssPropertyColor(propRaw.trim(), val, 'text')
        return res === val ? part : `${/^\s*/.exec(part)?.[0] ?? ''}${res}`
      }
      if (prop === 'background' || prop === 'background-color') {
        const res = transformCssPropertyColor(propRaw.trim(), val, 'surface')
        return res === val ? part : `${/^\s*/.exec(part)?.[0] ?? ''}${res}`
      }
      if (prop === 'stroke') {
        const res = transformCssPropertyColor(propRaw.trim(), val, strokeKind)
        return res === val ? part : `${/^\s*/.exec(part)?.[0] ?? ''}${res}`
      }
      if (prop === 'fill') {
        const res = transformCssPropertyColor(propRaw.trim(), val, fillKind)
        return res === val ? part : `${/^\s*/.exec(part)?.[0] ?? ''}${res}`
      }
      return part
    })
    .join(';')
}

function classifySelectorFillKind(selector: string): ColorKind {
  if (/(?:marker|arrowhead|arrowMarkerPath)/i.test(selector)) {
    return 'stroke'
  }
  if (
    (/Text|Title/.test(selector) ||
      /(?:\btext\b|\btspan\b|\.tick\b|Legend|nodeLabel|edgeLabel\s+(?:span|p)|cluster-label\s+(?:span|p))/i.test(
        selector
      )) &&
    !/(?:label-container|labelBox|\brect\b|\bpolygon\b|\bcircle\b)/i.test(selector)
  ) {
    return 'text'
  }
  return 'surface'
}

function adaptSvgStyleBlock(cssText: string): string {
  return cssText.replace(/([^{}]+)\{([^{}]+)\}/g, (full, selector: string, body: string) => {
    const trimmedSelector = selector.trim()
    if (!trimmedSelector || trimmedSelector.startsWith('@')) {
      return full
    }
    const fillKind = classifySelectorFillKind(trimmedSelector)
    const nextBody = adaptStyleDeclarations(body, fillKind)
    return `${selector}{${nextBody}}`
  })
}

function adaptTagAttributes(attrs: string, fillKind: ColorKind): string {
  let next = attrs.replace(
    /\b(fill|stroke|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (full, attrName: string, dQuote: string | undefined, sQuote: string | undefined) => {
      const val = dQuote ?? sQuote ?? ''
      const nameLower = attrName.toLowerCase()
      let adapted = val
      if (nameLower === 'color') adapted = adaptDarkTextToLight(val)
      else if (nameLower === 'stroke') adapted = adaptDarkStrokeToLight(val)
      else if (nameLower === 'fill') {
        adapted =
          fillKind === 'text'
            ? adaptDarkTextToLight(val)
            : fillKind === 'stroke'
              ? adaptDarkStrokeToLight(val)
              : adaptLightSurfaceToDark(val)
      }
      return adapted === val ? full : `${attrName}="${adapted}"`
    }
  )

  next = next.replace(
    /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (_full, dQuote: string | undefined, sQuote: string | undefined) => {
      const styleText = dQuote ?? sQuote ?? ''
      return `style="${adaptStyleDeclarations(styleText, fillKind)}"`
    }
  )
  return next
}

/**
 * 暗黑模式 SVG 色彩自适应后处理（纯函数，保留原有色相）：
 * 修正 Mermaid 主题遗漏的深色文本/描边与用户自定义节点中的硬编码浅色底。
 */
export function adaptMermaidSvgForDarkTheme(svg: string): string {
  if (!svg || !svg.includes('<svg')) return svg

  // 1. 先处理 <style>...</style> 块，拆分处理避免误改标签文本
  const styleParts = svg.split(/(<style\b[^>]*>[\s\S]*?<\/style>)/gi)
  for (let i = 0; i < styleParts.length; i++) {
    const part = styleParts[i]
    if (/^<style\b/i.test(part)) {
      styleParts[i] = part.replace(
        /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/i,
        (_m, open: string, css: string, close: string) => `${open}${adaptSvgStyleBlock(css)}${close}`
      )
      continue
    }

    // 2. 处理非 style 区块的元素标签属性与内联 style
    styleParts[i] = part.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>/g, (full, tagName: string, attrs: string) => {
      if (full.startsWith('</') || !attrs) return full
      const tag = tagName.toLowerCase()
      if (tag === 'text' || tag === 'tspan') {
        return `<${tagName}${adaptTagAttributes(attrs, 'text')}>`
      }
      if (tag === 'span' || tag === 'p' || tag === 'div' || tag === 'foreignobject' || tag === 'g') {
        return `<${tagName}${adaptTagAttributes(attrs, 'text')}>`
      }
      if (
        tag === 'rect' ||
        tag === 'polygon' ||
        tag === 'circle' ||
        tag === 'ellipse' ||
        tag === 'path' ||
        tag === 'line' ||
        tag === 'polyline'
      ) {
        const isMarker = /\b(?:arrowMarkerPath|marker)\b/i.test(attrs)
        return `<${tagName}${adaptTagAttributes(attrs, isMarker ? 'stroke' : 'surface')}>`
      }
      return full
    })
  }

  return styleParts.join('')
}

/**
 * 计算 Lightbox 打开时的初始适配缩放比例，范围钳制在 [0.25, 1.5]。
 */
export function computeLightboxInitialScale(
  svgWidth: number,
  svgHeight: number,
  viewportWidth: number,
  viewportHeight: number
): number {
  if (!Number.isFinite(svgWidth) || !Number.isFinite(svgHeight) || svgWidth <= 0 || svgHeight <= 0) {
    return 1
  }
  const availW = Math.max(320, viewportWidth - 96)
  const availH = Math.max(240, viewportHeight - 140)
  const fit = Math.min(availW / svgWidth, availH / svgHeight)
  if (!Number.isFinite(fit) || fit <= 0) return 1
  return Math.min(1.5, Math.max(0.25, fit))
}

function makeCacheKey(source: string, theme: MermaidTheme): string {
  return `${theme}\0${normalizeMermaidSource(source)}`
}

export function getCachedMermaidSvg(source: string, theme: MermaidTheme): string | null {
  const normalized = normalizeMermaidSource(source)
  if (!normalized) return null
  return svgCache.get(`${theme}\0${normalized}`) ?? null
}

export function setCachedMermaidSvg(source: string, theme: MermaidTheme, svg: string): void {
  const normalized = normalizeMermaidSource(source)
  if (!normalized) return
  const key = `${theme}\0${normalized}`
  if (svgCache.has(key)) {
    svgCache.delete(key)
  } else if (svgCache.size >= MERMAID_CACHE_MAX) {
    const oldestKey = svgCache.keys().next().value
    if (oldestKey !== undefined) svgCache.delete(oldestKey)
  }
  svgCache.set(key, svg)
}

export function clearMermaidCache(): void {
  svgCache.clear()
}

type MermaidModule = typeof import('mermaid').default

let mermaidLoader: Promise<MermaidModule> | null = null

async function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid')
      .then((mod) => mod.default)
      .catch((err) => {
        mermaidLoader = null
        throw err
      })
  }
  return mermaidLoader
}

function buildMermaidThemeVariables(theme: MermaidTheme): Record<string, string> {
  if (theme === 'dark') {
    return {
      fontFamily: FONT_FAMILY,
      background: '#1c1c1c',
      primaryColor: '#263347',
      primaryTextColor: '#f5f5f5',
      primaryBorderColor: '#60a5fa',
      secondaryColor: '#2a2a2e',
      secondaryTextColor: '#e5e5e5',
      secondaryBorderColor: '#52525b',
      tertiaryColor: '#232327',
      tertiaryTextColor: '#e5e5e5',
      tertiaryBorderColor: '#52525b',
      mainBkg: '#262626',
      secondBkg: '#2e2e32',
      nodeBkg: '#262626',
      nodeBorder: '#52525b',
      clusterBkg: '#222226',
      clusterBorder: '#52525b',
      lineColor: '#a3a3a3',
      arrowheadColor: '#d4d4d4',
      defaultLinkColor: '#a3a3a3',
      textColor: '#e5e5e5',
      titleColor: '#f5f5f5',
      nodeTextColor: '#f5f5f5',
      labelColor: '#e5e5e5',
      labelTextColor: '#e5e5e5',
      labelBackground: '#262626',
      edgeLabelBackground: '#262626',
      darkTextColor: '#e5e5e5',
      mainContrastColor: '#e5e5e5',
      scaleLabelColor: '#e5e5e5',
      sectionBkgColor: '#262b36',
      sectionBkgColor2: '#232730',
      altSectionBkgColor: '#1f1f23',
      excludeBkgColor: '#17171a',
      gridColor: '#52525b',
      taskBkgColor: '#2563eb',
      taskBorderColor: '#60a5fa',
      taskTextColor: '#f5f5f5',
      taskTextLightColor: '#f5f5f5',
      taskTextDarkColor: '#e5e5e5',
      taskTextOutsideColor: '#e5e5e5',
      taskTextClickableColor: '#93c5fd',
      activeTaskBkgColor: '#1d4ed8',
      activeTaskBorderColor: '#93c5fd',
      doneTaskBkgColor: '#3f3f46',
      doneTaskBorderColor: '#71717a',
      critBkgColor: '#b91c1c',
      critBorderColor: '#f87171',
      todayLineColor: '#f87171',
      actorBkg: '#262626',
      actorBorder: '#60a5fa',
      actorTextColor: '#f5f5f5',
      actorLineColor: '#737373',
      signalColor: '#d4d4d4',
      signalTextColor: '#e5e5e5',
      labelBoxBkgColor: '#262626',
      labelBoxBorderColor: '#52525b',
      loopTextColor: '#e5e5e5',
      noteBkgColor: '#3b3320',
      noteBorderColor: '#ca8a04',
      noteTextColor: '#fef3c7',
      activationBkgColor: '#1e3a5f',
      activationBorderColor: '#60a5fa',
      sequenceNumberColor: '#f5f5f5',
      compositeBackground: '#222226',
      compositeTitleBackground: '#2a2a2e',
      compositeBorder: '#52525b',
      stateBkg: '#262626',
      stateLabelColor: '#f5f5f5',
      transitionColor: '#a3a3a3',
      transitionLabelColor: '#e5e5e5',
      rowOdd: '#262626',
      rowEven: '#1f1f23',
      pieTitleTextColor: '#f5f5f5',
      pieLegendTextColor: '#e5e5e5',
      pieSectionTextColor: '#ffffff',
      pieStrokeColor: '#1c1c1c',
      pieOuterStrokeColor: '#52525b',
      commitLabelColor: '#e5e5e5',
      commitLabelBackground: '#262626',
      tagLabelColor: '#f5f5f5',
      tagLabelBackground: '#1e3a5f',
      tagLabelBorder: '#60a5fa'
    }
  }
  return {
    fontFamily: FONT_FAMILY,
    primaryColor: '#eff6ff',
    primaryTextColor: '#262626',
    primaryBorderColor: '#3b82f6',
    lineColor: '#525252',
    secondaryColor: '#f5f5f5',
    tertiaryColor: '#fafafa',
    textColor: '#262626',
    mainBkg: '#ffffff',
    nodeBorder: '#d4d4d4',
    clusterBkg: '#fafafa',
    clusterBorder: '#e5e5e5',
    edgeLabelBackground: '#ffffff'
  }
}

const DARK_THEME_CSS =
  '.titleText, .sectionTitle, .grid .tick text, .taskTextOutsideLeft, .taskTextOutsideRight, .label text, .nodeLabel, .cluster-label span, .cluster-label p, .edgeLabel span, .edgeLabel p { fill: #e5e5e5; color: #e5e5e5; }'

export function renderMermaidSvg(source: string, theme: MermaidTheme): Promise<string> {
  const normalized = normalizeMermaidSource(source)
  if (!normalized) {
    return Promise.reject(new Error('Mermaid 内容为空'))
  }
  const cacheKey = makeCacheKey(normalized, theme)
  const cached = svgCache.get(cacheKey)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }

  const task = renderQueue.then(async (): Promise<string> => {
    const again = svgCache.get(cacheKey)
    if (again !== undefined) return again

    const mermaid = await loadMermaid()
    if (lastInitializedTheme !== theme) {
      const mermaidTheme = theme === 'dark' ? 'dark' : 'default'
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: mermaidTheme,
        fontFamily: FONT_FAMILY,
        themeVariables: buildMermaidThemeVariables(theme),
        themeCSS: theme === 'dark' ? DARK_THEME_CSS : '',
        flowchart: { useMaxWidth: false, theme: mermaidTheme },
        sequence: { useMaxWidth: false, theme: mermaidTheme },
        gantt: { useMaxWidth: false, useWidth: 960, theme: mermaidTheme },
        class: { useMaxWidth: false, theme: mermaidTheme },
        state: { useMaxWidth: false, theme: mermaidTheme },
        er: { useMaxWidth: false, theme: mermaidTheme },
        journey: { useMaxWidth: false },
        timeline: { useMaxWidth: false },
        gitGraph: { useMaxWidth: false },
        mindmap: { useMaxWidth: false },
        pie: { useMaxWidth: false },
        quadrantChart: { useMaxWidth: false },
        requirement: { useMaxWidth: false, theme: mermaidTheme },
        c4: { useMaxWidth: false },
        sankey: { useMaxWidth: false },
        xyChart: { useMaxWidth: false },
        block: { useMaxWidth: false }
      })
      lastInitializedTheme = theme
    }

    const renderId = `mc-mermaid-${++renderSeq}`
    try {
      await mermaid.parse(normalized)
      const result = await mermaid.render(renderId, normalized)
      if (isMermaidErrorSvg(result.svg)) {
        throw new Error('Mermaid 语法解析失败，无法渲染图表')
      }
      const dims = extractMermaidSvgDimensions(result.svg)
      if (!dims || dims.width <= 0 || dims.height <= 0) {
        throw new Error('Mermaid 图表渲染尺寸异常')
      }
      let finalSvg = normalizeMermaidSvg(result.svg)
      if (theme === 'dark') {
        finalSvg = adaptMermaidSvgForDarkTheme(finalSvg)
      }
      setCachedMermaidSvg(normalized, theme, finalSvg)
      return finalSvg
    } finally {
      if (typeof document !== 'undefined') {
        document.getElementById(renderId)?.remove()
        document.getElementById(`d${renderId}`)?.remove()
      }
    }
  })

  renderQueue = task.catch(() => undefined)
  return task
}
