import { defineConfig } from '@playwright/test'

// End-to-end tests drive the built app (out/) with Playwright's Electron support: `pnpm test:e2e`
// builds it first. Each spec file launches its own copy, with a scratch user-data folder.
// The windows stay out of sight; `pnpm test:e2e --headed` shows them.
export default defineConfig({
  testDir: 'e2e',
  // One app at a time: copies compete for focus, and a window without it closes popups.
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'retain-on-failure' }
})
