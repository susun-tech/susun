import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { chooseMenu, launch, type TestApp } from '../../e2e/app'

// The installed Susun (install.ps1) updates itself for real, to a newer build served from this machine
// in GitHub's place: electron-builder --win -c.extraMetadata.version=99.0.0
// -c.directories.output=dist/newer. First the installer it downloads is taken from it, as an
// antivirus may, and Susun has to say so and stay; then it is one Windows won't run, which Susun learns
// as it quits, and it has to say so and open again. It leaves the newer version installed.
const NEWER = resolve(__dirname, '../../dist/newer')
const INSTALLED = process.env.SUSUN_E2E_APP ?? ''
const SETUP = join(process.env.LOCALAPPDATA ?? '', 'susun-updater/pending/susun-99.0.0-setup.exe')

const powershell = (command: string): string =>
  execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim()

test('the installed app updates itself, and stays when it can’t', async () => {
  test.skip(process.platform !== 'win32' || !INSTALLED, 'needs an installed copy on Windows')
  test.setTimeout(420_000)
  const server = createServer(({ url }, response) => {
    const file = join(NEWER, basename(new URL(url ?? '', 'http://here').pathname))
    if (existsSync(file)) createReadStream(file).pipe(response)
    else response.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  const source = join(dirname(INSTALLED), 'resources/app-update.yml')
  const cache = /^updaterCacheDirName: .*$/m.exec(readFileSync(source, 'utf8'))?.[0]
  expect(cache).toBe('updaterCacheDirName: susun-updater')
  writeFileSync(source, `provider: generic\nurl: http://127.0.0.1:${port}\n${cache}\n`)

  const version = (): string =>
    powershell(
      `if (Test-Path '${INSTALLED}') { (Get-Item '${INSTALLED}').VersionInfo.ProductVersion }`
    )
  // The process of each Susun with a window.
  const open = (): string =>
    powershell(
      `@(Get-Process susun -ErrorAction SilentlyContinue | Where MainWindowTitle).Id -join ' '`
    )
  // Whether or not there is one.
  const end = (): string =>
    powershell('Get-Process susun -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0')

  let t: TestApp | undefined
  try {
    t = await launch()
    const { app, dir } = t
    const told = join(dir, 'told.txt')
    await app.evaluate(({ dialog }, told) => {
      const { appendFileSync } = process.getBuiltinModule('fs')
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { message, detail } = args.at(-1) as { message: string; detail: string }
        appendFileSync(told, `box: ${message}: ${detail}\n`)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
      dialog.showErrorBox = (title, content) =>
        appendFileSync(told, `as it quit: ${title}: ${content}\n`)
    }, told)
    const said = (): string => (existsSync(told) ? readFileSync(told, 'utf8') : '')

    let page = t.page
    const download = async (): Promise<void> => {
      await page
        .getByRole('region', { name: 'Susun 99.0.0 is available' })
        .getByRole('button', { name: 'Download' })
        .click()
      await page.getByRole('button', { name: 'Update ready' }).click({ timeout: 60_000 })
    }
    const updateNow = (): Promise<void> => page.getByRole('button', { name: 'Update now' }).click()
    await page
      .getByRole('region', { name: 'Check for updates automatically?' })
      .getByRole('button', { name: 'Yes' })
      .click()

    await test.step('removed', async () => {
      await download()
      rmSync(SETUP)
      const opened = app.waitForEvent('window')
      await updateNow()
      page = await opened
      await expect(page.getByRole('heading', { name: 'New connection' })).toBeVisible()
      expect(said()).toMatch(
        /^box: Susun couldn’t update to 99\.0\.0: The downloaded installer can’t be opened\..*ENOENT/s
      )
      await chooseMenu(app, 'Check for Updates…')
    })

    await test.step('damaged', async () => {
      await download()
      writeFileSync(SETUP, 'not a program')
      const before = open()
      expect(before).toMatch(/^\d+$/)
      await updateNow()
      // Another Susun in its place, of the same version. Not waited for through Playwright: the new
      // one may hold the old one's output open.
      await expect.poll(open, { timeout: 60_000 }).toMatch(new RegExp(`^(?!${before}$)\\d+$`))
      expect(said()).toMatch(
        /as it quit: Susun couldn’t update to 99\.0\.0: spawn .*\n\nSusun will open again\.\n$/
      )
      expect(version()).not.toMatch(/^99/)
      end()
    })

    await test.step('as it should be', async () => {
      // On the same data, so it checks by itself, and has the damaged download to replace.
      t = await launch({}, dir)
      page = t.page
      await download()
      await updateNow()
      await expect.poll(version, { timeout: 180_000 }).toMatch(/^99\.0\.0/)
      await expect.poll(open, { timeout: 60_000 }).toMatch(/^\d+$/)
    })
  } finally {
    const told = join(t?.dir ?? '', 'told.txt')
    if (existsSync(told)) console.log(`UPDATE said:\n${readFileSync(told, 'utf8')}`)
    console.log(`UPDATE ended with ${version() || 'nothing'} installed, open: ${open() || 'none'}`)
    end()
    server.close()
    if (t) rmSync(t.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
