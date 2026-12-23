// vitest 配置：markdown 编辑内核（TipTap 迁移）单测，Node 环境无 DOM
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'src/renderer/src/components/workbench/markdown/**/*.test.ts',
      'src/renderer/src/styles/themeTokens.test.ts',
      'src/renderer/src/utils/diff*.test.ts',
      'src/renderer/src/utils/workbenchLayoutWidth.test.ts',
      'src/main/services/**/*.test.ts',
      'src/renderer/src/store/**/*.test.ts'
    ],
    environment: 'node',
    testTimeout: 30000
  }
})
