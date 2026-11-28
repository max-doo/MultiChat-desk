/**
 * 工作区根路径的短哈希作用域键（workbench-file:// URL 隔离用）。
 *
 * 约束：
 * - 主进程与渲染层都可复用，因此只依赖字符串操作，不使用 node:crypto/path。
 * - 规范化规则与主进程 normalizeWatchKey 对齐：Windows 风格（盘符/UNC）小写化，
 *   其余保留大小写；统一为正斜杠并去尾部分隔符。
 * - 只做作用域标识，不承担安全校验：协议层永远以注册池中的真实根为准，
 *   哈希仅用于查找，碰撞时按注册池判定失败即拒绝访问。
 */
export function normalizeWorkspaceRootForHash(root: string): string {
  let normalized = root.trim().replace(/\\/g, '/')
  // 折叠重复分隔符（保留 UNC 前导双斜杠语义：\\server 经上一步已是 //server）
  normalized = normalized.replace(/\/{2,}/g, '/')
  // UNC 原生前导是双斜杠，折叠后补回
  if (root.trim().startsWith('\\\\') && !normalized.startsWith('//')) {
    normalized = `/${normalized}`
  }
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '')
  }
  const isWindowsStyle = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('//')
  return isWindowsStyle ? normalized.toLowerCase() : normalized
}

/** FNV-1a 32bit + 长度后缀，13 位十六进制。短哈希足够区分同时打开的少量工作区。 */
export function workspaceRootHash(root: string): string {
  const normalized = normalizeWorkspaceRootForHash(root)
  let hash = 0x811c9dc5
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i)
    // FNV prime 乘法用位运算避免精度丢失
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0
  }
  return hash.toString(16).padStart(8, '0') + normalized.length.toString(16).padStart(5, '0')
}
