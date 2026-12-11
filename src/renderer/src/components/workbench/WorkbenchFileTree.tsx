// 兼容入口（阶段 3 目录归类过渡）：实现已迁至 ./files/WorkbenchFileTree，
// 供尚未迁移 import 路径的调用方使用；新代码请直接引用 ./files/WorkbenchFileTree。
export * from './files/WorkbenchFileTree'
export { default } from './files/WorkbenchFileTree'
