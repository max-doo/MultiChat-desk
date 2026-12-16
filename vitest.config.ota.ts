import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/ota/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000
  }
})
