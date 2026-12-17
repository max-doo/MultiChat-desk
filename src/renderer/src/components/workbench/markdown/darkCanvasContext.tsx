import { createContext, useContext, type ReactNode } from 'react'
import type { ResolvedReaderTheme } from '../../../../../shared/utils/readerTheme'

export interface ReaderScopeAttributes {
  'data-reader-scope'?: ''
  'data-reader-theme'?: ResolvedReaderTheme['mode']
  'data-reader-canvas'?: ResolvedReaderTheme['surface']
}

const MarkdownReaderThemeContext = createContext<ResolvedReaderTheme | null>(null)

/**
 * 阅读画布主题上下文。编辑器内的菜单和组件保留 React 上下文；固定定位的
 * body portal 用 readerScopeAttributes() 把同一份解析结果写到自己的根节点。
 * Provider 放在装配层，插件模块因此不需要在 headless 测试里访问 Zustand/window。
 */
export function ReaderCanvasProvider({
  theme,
  children
}: {
  theme: ResolvedReaderTheme | null
  children: ReactNode
}): JSX.Element {
  return (
    <MarkdownReaderThemeContext.Provider value={theme}>
      {children}
    </MarkdownReaderThemeContext.Provider>
  )
}

export function useIsMarkdownDarkCanvas(): boolean {
  return useReaderCanvasScope()?.mode === 'dark'
}

export function useReaderCanvasScope(): ResolvedReaderTheme | null {
  return useContext(MarkdownReaderThemeContext)
}

export function readerScopeAttributes(theme: ResolvedReaderTheme | null): ReaderScopeAttributes {
  if (!theme) return {}
  return {
    'data-reader-scope': '',
    'data-reader-theme': theme.mode,
    'data-reader-canvas': theme.surface
  }
}

export function useReaderScopeAttributes(): ReaderScopeAttributes {
  return readerScopeAttributes(useReaderCanvasScope())
}

/**
 * 覆盖层（灯箱等）自带明暗极性时，按自身极性生成作用域属性，避免与外层阅读上下文相反。
 * 外层仍是浅色表面时沿用其 surface（保留羊皮纸/护眼绿）；外层为深色而覆盖层显式浅色时回退纸白。
 */
export function useOverlayReaderScopeAttributes(
  mode: ResolvedReaderTheme['mode']
): ReaderScopeAttributes {
  const canvas = useReaderCanvasScope()
  if (mode === 'dark') {
    if (canvas?.mode === 'dark') return readerScopeAttributes(canvas)
    return { 'data-reader-scope': '', 'data-reader-theme': 'dark', 'data-reader-canvas': 'dark' }
  }
  if (!canvas) return {}
  if (canvas.mode === 'light') return readerScopeAttributes(canvas)
  return { 'data-reader-scope': '', 'data-reader-theme': 'light', 'data-reader-canvas': 'paper' }
}
