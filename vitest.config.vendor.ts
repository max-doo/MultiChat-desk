// vitest 配置：仅用于 vendored genoffice 引擎测试（范围克制，见 impl-plan 3.3 节）
import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

const VENDOR = resolve(__dirname, 'src/main/vendor/genoffice')

export default defineConfig({
  resolve: {
    alias: {
      '@genoffice/docx-engine': resolve(VENDOR, 'docx-engine/src/index.ts'),
      '@genoffice/pptx-engine/custgeom': resolve(VENDOR, 'pptx-engine/custgeom.ts'),
      '@genoffice/pptx-engine/chart-workbook': resolve(VENDOR, 'pptx-engine/chart-workbook.ts'),
      '@genoffice/pptx-engine/dgm-hier': resolve(VENDOR, 'pptx-engine/dgm-hier.ts'),
      '@genoffice/zip-gate': resolve(VENDOR, 'zip-gate/src/index.ts'),
      '@genoffice/agent-core/redact-range': resolve(VENDOR, 'agent-core/redact-range.ts')
    }
  },
  test: {
    include: ['src/main/vendor/genoffice/**/*.test.ts', 'scratch/**/*.test.ts'],
    testTimeout: 30000
  }
})
