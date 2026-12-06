/**
 * 并行开发实例启动器：pnpm run dev:instance <id>
 *
 * 用途：多条工作线同时需要 pnpm run dev 时，用实例 ID 区分彼此。
 * 实例 ID 决定三件事（实现见 src/main/instanceContext.ts）：
 *   - userData 重定向到 <userData>/instance-<id>（登录态/配置/历史隔离）
 *   - 守护进程管道 multideck-daemon-<id>（CLI 任务不串台）
 *   - CDP 调试端口按 ID 哈希派生（9300-9799，可用 MULTIDECK_DEBUG_PORT 覆盖）
 *
 * 用法：
 *   pnpm run dev            # 默认实例（原有行为）
 *   pnpm run dev:instance a # 实例 a
 *   pnpm run dev:instance b # 实例 b，可与 a 并存
 *
 * 对实例发 CLI 任务：$env:MULTIDECK_INSTANCE='a' 后执行 multideck 命令。
 */
import { spawn } from 'child_process'
import { createRequire } from 'module'
import { dirname, join } from 'path'

const instanceId = process.argv[2]
if (!instanceId || !/^[a-zA-Z0-9._-]+$/.test(instanceId.trim())) {
  console.error('用法: pnpm run dev:instance <id>  （id 限字母/数字/._-，如 a、b、exp1）')
  process.exit(1)
}

const env = { ...process.env, MULTIDECK_INSTANCE: instanceId.trim().toLowerCase() }
// 渲染 dev server 端口按实例 ID 错峰（6400-6499），避免与默认实例（5300）或并行实例冲突；
// electron.vite.config.ts 读取 MULTIDECK_VITE_PORT。
if (!env.MULTIDECK_VITE_PORT) {
  let hash = 0
  for (let i = 0; i < instanceId.length; i++) hash = (hash * 31 + instanceId.charCodeAt(i)) >>> 0
  env.MULTIDECK_VITE_PORT = String(6400 + (hash % 100))
}
// 直接调 electron-vite 的 bin 入口而非 `pnpm run dev`：
// Windows 上 .cmd shim 需要 shell:true 才能 spawn，会触发 Node 废弃告警且引入转义面。
const require_ = createRequire(import.meta.url)
const evPkg = require_.resolve('electron-vite/package.json')
const evBin = join(dirname(evPkg), 'bin', 'electron-vite.js')
const child = spawn(process.execPath, [evBin, 'dev'], {
  stdio: 'inherit',
  env
})
child.on('exit', (code) => process.exit(code ?? 0))
