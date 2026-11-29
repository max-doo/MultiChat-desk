/**
 * vendor 树的 ambient 声明在 web 程序内不可见（vendor 由 tsconfig.vendor-docs.json 独立检查，
 * 但 import 链仍把 vendor 文件拉进宿主程序）。此处按 vendor window-desktop.d.ts 的语义补声明：
 * 桥形状为 any——vendor 树不参与宿主严格类型检查，桥的真实装配见 desktop-bridge.ts。
 *
 * 本文件必须是全局脚本（不得有顶层 import/export）：Window 合并与 declare module
 * ambient 声明都只在脚本文件中生效（export {} 会把 declare module 降级为模块增强）。
 */
interface Window {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  desktop: any
}

declare module 'hyphen' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createHyphenator: any
  export default createHyphenator
}

declare module 'hyphen/patterns/*' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const patterns: any
  export default patterns
}
