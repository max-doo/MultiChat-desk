export type IframeScrollbarTheme = 'light' | 'dark'

export const WORKBENCH_IFRAME_THEME_QUERY = 'iframeTheme'

export const IFRAME_SCROLLBAR_LIGHT_THUMB = 'rgba(31, 31, 31, 0.15)'
export const IFRAME_SCROLLBAR_LIGHT_THUMB_HOVER = 'rgba(31, 31, 31, 0.3)'
export const IFRAME_SCROLLBAR_DARK_THUMB = 'rgba(214, 228, 255, 0.14)'
export const IFRAME_SCROLLBAR_DARK_THUMB_HOVER = 'rgba(214, 228, 255, 0.28)'

export const IFRAME_SCROLLBAR_CSS = `
::-webkit-scrollbar {
  width: 8px !important;
  height: 8px !important;
}
::-webkit-scrollbar-track {
  background: transparent !important;
  border-radius: 4px !important;
}
::-webkit-scrollbar-thumb {
  background: var(--mc-scrollbar-thumb) !important;
  border-radius: 4px !important;
}
::-webkit-scrollbar-thumb:hover {
  background: var(--mc-scrollbar-thumb-hover) !important;
}
`

export function iframeScrollbarThemeVars(theme: IframeScrollbarTheme): string {
  const dark = theme === 'dark'
  const thumb = dark ? IFRAME_SCROLLBAR_DARK_THUMB : IFRAME_SCROLLBAR_LIGHT_THUMB
  const thumbHover = dark
    ? IFRAME_SCROLLBAR_DARK_THUMB_HOVER
    : IFRAME_SCROLLBAR_LIGHT_THUMB_HOVER
  return `--mc-scrollbar-thumb:${thumb};--mc-scrollbar-thumb-hover:${thumbHover};`
}

export function buildIframeScrollbarStyle(theme: IframeScrollbarTheme): string {
  return `:root{${iframeScrollbarThemeVars(theme)}}${IFRAME_SCROLLBAR_CSS}`
}
