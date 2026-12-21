import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Node unless a test file asks for jsdom (`// @vitest-environment jsdom`): most suites need no
    // DOM, and setting up jsdom for every file cost more than their tests.
    environment: 'node',
    env: { TZ: 'UTC' },
    unstubEnvs: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      all: true,
      thresholds: {
        100: true,
      },
    },
  },
})
