// The same end-to-end tests against the packaged app (dist/, from `electron-builder --dir`), to
// catch what only packaging breaks, like a native module left out: `pnpm test:e2e:packaged`.
// Playwright loads this file in each worker too, so launch() in e2e/app.ts sees the variable.
process.env.SUSUN_E2E_PACKAGED = '1'

export { default } from './playwright.config'
