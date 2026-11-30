import { createContext, useContext, type ReactNode } from 'react'

/**
 * Markdown 编辑区暗黑画布上下文。
 *
 * 两个用途：
 * 1. 弹层暗色通道——脚注/链接/公式/slash/右键/表格等菜单多数 portal 到
 *    document.body，脱离编辑器容器的 .dark DOM 上下文；portal 保留 React
 *    上下文，弹层根元素据此补挂 dark 类，激活 .md-solid-menu.dark 与门内
 *    dark: 前缀。
 * 2. 为什么不用 useWorkbenchStore 直取：slashMenu/tableActions 等插件模块在
 *    headless vitest（Node 环境）中被加载，store 链模块加载期触达 window
 *    会崩——与 SideMenuAiWiringContext 同一约束，故暗黑标记走装配层注入。
 *
 * Provider 由 WorkbenchEditor 的所见即所得/源码两分支分别提供
 * （共享弹窗在两种模式下都消费）；取 markdownBackgroundTheme === 'dark'。
 */
const MarkdownDarkCanvasContext = createContext(false)

export function MarkdownDarkCanvasProvider({
  dark,
  children
}: {
  dark: boolean
  children: ReactNode
}): JSX.Element {
  return <MarkdownDarkCanvasContext.Provider value={dark}>{children}</MarkdownDarkCanvasContext.Provider>
}

export function useIsMarkdownDarkCanvas(): boolean {
  return useContext(MarkdownDarkCanvasContext)
}
