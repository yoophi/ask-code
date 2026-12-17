import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  timeout: 45000,
  workers: 1,
  expect: { timeout: 15000 },
  use: {
    channel: 'chrome',
    baseURL: 'http://localhost:1426',
    viewport: { width: 1400, height: 840 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'pnpm exec vite preview --host localhost --port 1426 --strictPort',
    url: 'http://localhost:1426',
  },
})
