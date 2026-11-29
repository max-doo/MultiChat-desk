// [multichat-adaptation] genoffice renderer 经 preload 暴露 window.desktop 桥。
// 使用点混合可选链与直接调用；桥方法签名在上游 ipc.ts 中定义，这里宽松声明为 any：
// vendor 树不参与严格类型检查，桥的真实形状由宿主装配层（components/workbench/docx-edit/host）定义。
type GenOfficeDesktopBridge = any

interface Window {
  desktop: GenOfficeDesktopBridge
}
