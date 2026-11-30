// [multichat-adaptation] hyphen 包无类型声明；宽松 any 声明（断词核心逻辑运行时验证）
declare module 'hyphen' {
  const createHyphenator: any
  export default createHyphenator
}
declare module 'hyphen/patterns/*' {
  const patterns: any
  export default patterns
}
