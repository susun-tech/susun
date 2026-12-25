import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { launch } from './app'

// Opening the app while it is open, and what is left when its last main window closes: macOS sees to
// the first by itself, and keeps an app going without windows.
test.skip(process.platform === 'darwin', 'macOS does both its own way')

test('opening the app again brings its window back, and starts no second copy', async () => {
  const t = await launch()
  try {
    const minimized = (): Promise<boolean> =>
      t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())
    await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
    await expect.poll(minimized).toBe(true)

    const [file, packaged] = await t.app.evaluate(
      ({ app }) => [process.execPath, app.isPackaged] as const
    )
    const again = spawn(file, [
      ...(packaged ? [] : [resolve(__dirname, '..')]),
      `--user-data-dir=${join(t.dir, 'user-data')}`
    ])
    expect(await new Promise((done) => again.once('exit', done))).toBe(0)
    await expect.poll(minimized).toBe(false)
    expect(t.app.windows()).toHaveLength(1)
  } finally {
    await t.close()
  }
})

test('closing the last main window ends the app, with Settings open too', async () => {
  const t = await launch()
  const opened = t.app.waitForEvent('window')
  await t.page.getByRole('button', { name: 'Settings', exact: true }).click()
  await opened
  const gone = new Promise((done) => t.app.process().once('exit', done))
  await t.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.getTitle() !== 'Settings')
      ?.close()
  })
  await gone
  rmSync(t.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})
