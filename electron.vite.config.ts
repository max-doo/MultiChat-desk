import { cpSync, createReadStream, existsSync, readFileSync, statSync } from 'fs'
import { createPublicKey } from 'crypto'
import { join, normalize, resolve, sep } from 'path'
import { defineConfig, type PreloadViteConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { BuildOptions, Plugin } from 'vite'

type UpdateBuildMode = 'production' | 'dev-test' | 'package-test'

function readEd25519PublicKey(path: string): string {
  const pem = readFileSync(path, 'utf8').trim()
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`更新公钥必须是 Ed25519: ${path}`)
  }
  return `${pem}\n`
}

function createUpdateBuildConfig(): Record<string, unknown> {
  const rawMode = (process.env.MULTIDECK_OTA_BUILD ?? '').trim()
  if (rawMode && !['dev-test', 'package-test'].includes(rawMode)) {
    throw new Error('MULTIDECK_OTA_BUILD 不受支持')
  }
  const mode = (rawMode || 'production') as UpdateBuildMode

  if (mode === 'dev-test' || mode === 'package-test') {
    const keyPath = resolve('scratch/ota-lab/test-public.pem')
    if (!existsSync(keyPath)) {
      throw new Error(`测试构建缺少临时公钥: ${keyPath}；请先启动本地更新源`)
    }
    return {
      mode,
      appId: 'com.multichat.app',
      repository: 'max-doo/MultiChat-desk',
      channel: 'stable',
      apiUrl: 'http://127.0.0.1:18761/repos/max-doo/MultiChat-desk/releases/latest',
      latestPageUrl: 'http://127.0.0.1:18761/releases/latest',
      releaseDownloadBase: 'http://127.0.0.1:18761/releases/download',
      releasePageBase: 'http://127.0.0.1:18761/releases/tag',
      allowedApiHosts: ['127.0.0.1:18761'],
      allowedAssetHosts: ['127.0.0.1:18761'],
      assetProtocol: 'http:',
      publicKeyPem: readEd25519PublicKey(keyPath),
      ...(mode === 'package-test' ? { allowedVersions: ['9.8.0', '9.8.1'] } : {})
    }
  }

  const configuredKeyPath = process.env.MULTIDECK_UPDATE_PUBLIC_KEY_FILE?.trim()
  const productionKeyPath = resolve(configuredKeyPath || 'build/update-public-key.pem')
  const publicKeyPem = existsSync(productionKeyPath)
    ? readEd25519PublicKey(productionKeyPath)
    : null

  return {
    mode: 'production',
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    apiUrl: 'https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest',
    latestPageUrl: 'https://github.com/max-doo/MultiChat-desk/releases/latest',
    releaseDownloadBase: 'https://github.com/max-doo/MultiChat-desk/releases/download',
    releasePageBase: 'https://github.com/max-doo/MultiChat-desk/releases/tag',
    allowedApiHosts: ['api.github.com', 'github.com'],
    allowedAssetHosts: ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
    assetProtocol: 'https:',
    publicKeyPem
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

export default defineConfig({
  main: {
    define: {
      __MULTIDECK_OTA_BUILD_CONFIG__: JSON.stringify(createUpdateBuildConfig())
    },
    build: {
      externalizeDeps: true
    },
    resolve: {
      // genoffice docx-engine 深导入链的 @genoffice/* 裸导入解析（zip-load → zip-gate 等）；
      // 与 renderer 侧同一 vendor 单副本，避免主题/合并链路 require 失败。
      alias: {
        '@genoffice/zip-gate': resolve('src/main/vendor/genoffice/zip-gate/src/index.ts'),
        '@genoffice/pptx-engine/custgeom': resolve('src/main/vendor/genoffice/pptx-engine/custgeom.ts'),
        '@genoffice/pptx-engine/chart-workbook': resolve('src/main/vendor/genoffice/pptx-engine/chart-workbook.ts'),
        '@genoffice/agent-core/redact-range': resolve('src/main/vendor/genoffice/agent-core/redact-range.ts')
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          guest: resolve('src/preload/guest.ts')
        }
      }
    } as NonNullable<PreloadViteConfig['build']> & Pick<BuildOptions, 'rollupOptions'>
  },
  renderer: {
    server: {
      // 并行实例经 dev-instance.mjs 注入 MULTIDECK_VITE_PORT 错峰，默认 5300
      port: Number(process.env.MULTIDECK_VITE_PORT) > 0 ? Number(process.env.MULTIDECK_VITE_PORT) : 5300,
      host: '127.0.0.1'
    },
    optimizeDeps: {
      // @e965/xlsx 仅被 officeXlsx.worker 引用，入口扫描抓不到 worker 内部依赖；
      // mermaid 为动态 import，首次渲染前预打包可避免 dev 依赖发现触发整页 reload。
      include: ['@e965/xlsx', 'mermaid']
    },
    // hunspell 词典（nspell 拼写引擎）：.aff/.dic 非 vite 默认资产类型，显式纳入
    assetsInclude: ['**/*.aff', '**/*.dic'],
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        // genoffice-docs 编辑核心 vendor（src/renderer/vendor/genoffice-docs）；
        // docx-engine 复用 main 侧 vendor 单副本（浏览器兼容的 parse/save 链）
        '@genoffice/docx-engine': resolve('src/main/vendor/genoffice/docx-engine/src/index.ts'),
        '@genoffice/pptx-engine/custgeom': resolve('src/main/vendor/genoffice/pptx-engine/custgeom.ts'),
        '@genoffice/pptx-engine/chart-workbook': resolve('src/main/vendor/genoffice/pptx-engine/chart-workbook.ts'),
        '@genoffice/pptx-engine/dgm-hier': resolve('src/main/vendor/genoffice/pptx-engine/dgm-hier.ts'),
        '@genoffice/zip-gate': resolve('src/main/vendor/genoffice/zip-gate/src/index.ts'),
        '@genoffice/agent-core/redact-range': resolve('src/main/vendor/genoffice/agent-core/redact-range.ts'),
        '@genoffice/agent-core/redact-core': resolve('src/renderer/vendor/genoffice-docs/pkgs/agent-core/redact-core.ts'),
        '@genoffice/agent-core': resolve('src/renderer/vendor/genoffice-docs/pkgs/agent-core/redact-range.ts'),
        '@genoffice/i18n': resolve('src/renderer/vendor/genoffice-docs/pkgs/i18n/index.ts'),
        '@genoffice/font-metrics/word-faces.json': resolve('src/renderer/vendor/genoffice-docs/pkgs/font-metrics/word-faces.json'),
        '@genoffice/font-metrics/resolve': resolve('src/renderer/vendor/genoffice-docs/pkgs/font-metrics/src/resolve.ts'),
        '@genoffice/font-metrics': resolve('src/renderer/vendor/genoffice-docs/pkgs/font-metrics/src/index.ts'),
        '@genoffice/pptx-render/preset-geometry': resolve('src/renderer/vendor/genoffice-docs/pkgs/pptx-render/preset-geometry.ts'),
        '@genoffice/electron-utils/safe-external-url': resolve('src/renderer/vendor/genoffice-docs/pkgs/electron-utils/safe-external-url.ts'),
        '@genoffice/ui/measurement': resolve('src/renderer/vendor/genoffice-docs/pkgs/ui/measurement.ts'),
        // 前缀别名按对象键序命中：fonts 目录必须先于 ui barrel（url('@genoffice/ui/fonts/*.ttf')）
        '@genoffice/ui/fonts': resolve('src/renderer/vendor/genoffice-docs/pkgs/ui/fonts'),
        '@genoffice/ui': resolve('src/renderer/vendor/genoffice-docs/pkgs/ui/index.ts')
      }
    },
    plugins: [react(), createPdfjsAssetsPlugin()]
  }
})
