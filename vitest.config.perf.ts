import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scratch/tiptap-e2e/**/*.test.ts'],
    environment: 'node'
  },
  esbuild: { target: 'es2022' }
})
