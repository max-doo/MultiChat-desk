/**
 * 并行开发实例 ID 规范化。
 * 开发态通过 MULTICHAT_INSTANCE 环境变量声明实例身份（如 `a` / `b`），
 * 主进程、守护进程管道与 CLI 客户端共用同一套规范化逻辑以保证键值一致。
 * 非法字符（路径分隔符、首尾空白等）一律剥除；剥空后视为无实例身份。
 */
export function normalizeInstanceId(raw: string | undefined | null): string | null {
  if (!raw) return null
  const normalized = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '')
  return normalized.length > 0 ? normalized : null
}

/** 由实例 ID 派生稳定整数的哈希（用于 CDP 端口等确定性派生值）。 */
export function hashInstanceId(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  }
  return hash
}
