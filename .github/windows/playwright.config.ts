// The pictures of Susun on a Windows desktop (look.spec.ts), with its windows in sight. Playwright
// loads this file in each worker too, so launch() in e2e/app.ts sees the variable.
process.env.SUSUN_E2E_PACKAGED = '1'

import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: '../../test-results',
  use: { headless: false, trace: 'retain-on-failure' }
})
