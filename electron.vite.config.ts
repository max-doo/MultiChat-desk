import { cpSync, createReadStream, existsSync, statSync } from 'fs'
import { join, normalize, resolve, sep } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import JavaScriptObfuscator from 'javascript-obfuscator'

const shouldObfuscate = process.env.MM_OBFUSCATE !== '0'

function createObfuscationPlugin(target: 'browser' | 'node'): Plugin {
  return {
    name: `multichat:obfuscate:${target}`,
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      if (!shouldObfuscate) return

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue

        const result = JavaScriptObfuscator.obfuscate(output.code, {
          target,
          log: false,
          compact: true,
          simplify: true,
          renameGlobals: false,
          stringArray: true,
          stringArrayThreshold: 0.75,
          unicodeEscapeSequence: true,
          numbersToExpressions: true,
          controlFlowFlattening: false,
          deadCodeInjection: false,
          debugProtection: false,
          selfDefending: false,
          splitStrings: false,
          sourceMap: false
        })

        output.code = result.getObfuscatedCode()
      }
    }
  }
}

/**
 * PDF.js 运行时资源（cMap / 标准字体 / wasm）不属于 import 图，
 * 构建时整体复制到 out/renderer/pdfjs，dev 与 packaged 使用同一相对路径。
 * dev 服务器不经过构建产物目录，这里直接用中间件从 node_modules 提供，
 * 否则 /pdfjs/* 会被 vite 的 SPA fallback 返回 index.html，wasm 与 cmap 全部静默失效。
 *
 * pdf.worker 同样必须原始字节直出：vite dev 会对经 /@fs/ 提供的模块做 import
 * 分析并注入 /@vite/client 与 injectQuery 改写，worker bundle 内的 emscripten
 * glue（jbig2 wasm 实例化与 fallback 动态 import）会被破坏，扫描件解码静默失败。
 */
function createPdfjsAssetsPlugin(): Plugin {
  const source = resolve('node_modules/pdfjs-dist')
  const targets = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
  const mimeTypes: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.bcmap': 'application/octet-stream',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.icc': 'application/octet-stream'
  }
  return {
    name: 'multichat:pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]
        if (url === '/pdfjs/pdf.worker.min.mjs') {
          const workerPath = join(source, 'build/pdf.worker.min.mjs')
          if (existsSync(workerPath)) {
            res.setHeader('Content-Type', 'text/javascript')
            createReadStream(workerPath).pipe(res)
            return
          }
        }
        if (!url.startsWith('/pdfjs/')) {
          next()
          return
        }
        const subPath = normalize(decodeURIComponent(url.slice('/pdfjs/'.length)))
        if (subPath.startsWith('..') || subPath.includes(`..${sep}`)) {
          res.statusCode = 403
          res.end()
          return
        }
        const filePath = join(source, subPath)
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          res.statusCode = 404
          res.end()
          return
        }
        const ext = filePath.slice(filePath.lastIndexOf('.'))
        res.setHeader('Content-Type', mimeTypes[ext] ?? 'application/octet-stream')
        createReadStream(filePath).pipe(res)
      })
    },
    closeBundle() {
      const outDir = resolve('out/renderer/pdfjs')
      for (const dir of targets) {
        const from = resolve(source, dir)
        if (!existsSync(from)) continue
        cpSync(from, resolve(outDir, dir), { recursive: true })
      }
      const workerFrom = resolve(source, 'build/pdf.worker.min.mjs')
      if (existsSync(workerFrom)) {
        cpSync(workerFrom, resolve(outDir, 'pdf.worker.min.mjs'))
      }
    }
  }
}

/**
 * office engine worker 打包：worker_threads 的入口必须是独立文件，
 * 用 esbuild 以 vite 同款 alias 单独产出 out/main/officeEngineWorker.cjs（CJS、依赖全内联、不混淆——
 * 上游开源引擎无混淆价值，见 impl-plan 第 10 节）。
 * dev（electron-vite build --watch）与 build 都会经过 closeBundle；
 * buildStart 时产物缺失也补一次，覆盖 dev 首启时序。
 */
function createOfficeWorkerPlugin(): Plugin {
  const VENDOR = resolve('src/main/vendor/genoffice')
  const aliasMap: Record<string, string> = {
    '@genoffice/docx-engine': resolve(VENDOR, 'docx-engine/src/index.ts'),
    '@genoffice/pptx-engine/custgeom': resolve(VENDOR, 'pptx-engine/custgeom.ts'),
    '@genoffice/pptx-engine/chart-workbook': resolve(VENDOR, 'pptx-engine/chart-workbook.ts'),
    '@genoffice/pptx-engine/dgm-hier': resolve(VENDOR, 'pptx-engine/dgm-hier.ts'),
    '@genoffice/zip-gate': resolve(VENDOR, 'zip-gate/src/index.ts'),
    '@genoffice/agent-core/redact-range': resolve(VENDOR, 'agent-core/redact-range.ts')
  }
  const outfile = resolve('out/main/officeEngineWorker.cjs')
  let building: Promise<void> | null = null
  const bundleWorker = async (): Promise<void> => {
    const { build } = await import('esbuild')
    const aliasPlugin = {
      name: 'genoffice-alias',
      setup(b: { onResolve: (opts: { filter: RegExp }, cb: (args: { path: string }) => { path: string }) => void }) {
        b.onResolve({ filter: /^@genoffice\// }, (args) => ({ path: aliasMap[args.path] }))
      }
    }
    await build({
      entryPoints: [resolve('src/main/officeEdit/engineWorker.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node18',
      outfile,
      plugins: [aliasPlugin],
      external: ['node:*', 'electron'],
      logLevel: 'warning'
    })
  }
  const trigger = (): void => {
    if (!building) {
      building = bundleWorker()
        .catch((err) => {
          console.error('[office-worker] bundle failed:', err instanceof Error ? err.message : err)
        })
        .finally(() => {
          building = null
        })
    }
  }
  return {
    name: 'multichat:office-worker',
    buildStart() {
      if (!existsSync(outfile)) trigger()
    },
    closeBundle() {
      trigger()
    }
  }
}
export default defineConfig({
  main: {
    build: {
      externalizeDeps: true
    },
    resolve: {
      alias: {
        '@genoffice/docx-engine': resolve('src/main/vendor/genoffice/docx-engine/src/index.ts'),
        '@genoffice/pptx-engine/custgeom': resolve('src/main/vendor/genoffice/pptx-engine/custgeom.ts'),
        '@genoffice/pptx-engine/chart-workbook': resolve('src/main/vendor/genoffice/pptx-engine/chart-workbook.ts'),
        '@genoffice/pptx-engine/dgm-hier': resolve('src/main/vendor/genoffice/pptx-engine/dgm-hier.ts'),
        '@genoffice/zip-gate': resolve('src/main/vendor/genoffice/zip-gate/src/index.ts'),
        '@genoffice/agent-core/redact-range': resolve('src/main/vendor/genoffice/agent-core/redact-range.ts')
      }
    },
    plugins: [createObfuscationPlugin('node'), createOfficeWorkerPlugin()]
  },
  preload: {
    build: {
      externalizeDeps: true
    },
    plugins: [createObfuscationPlugin('node')]
  },
  renderer: {
    server: {
      port: 5300,
      host: '127.0.0.1'
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), createPdfjsAssetsPlugin(), createObfuscationPlugin('browser')]
  }
})
