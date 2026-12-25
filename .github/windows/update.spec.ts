import { execFileSync } from 'node:child_process'
import {
  closeSync,
  constants,
  createReadStream,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { chooseMenu, launch, type TestApp } from '../../e2e/app'

// The installed Susun (install.ps1) updates itself for real, to a newer build served from this machine
// in GitHub's place: electron-builder --win -c.extraMetadata.version=99.0.0
// -c.directories.output=dist/newer. First the installer it downloads is taken from it, then locked, as
// an antivirus may, and Susun has to say so and stay. It leaves the newer version installed.
const NEWER = resolve(__dirname, '../../dist/newer')
const INSTALLED = process.env.SUSUN_E2E_APP ?? ''
const SETUP = join(process.env.LOCALAPPDATA ?? '', 'susun-updater/pending/susun-99.0.0-setup.exe')

type Shown = typeof globalThis & { shown: string[] }

const powershell = (command: string): string =>
  execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim()

// Opens a file as Windows lets a program do, so that no other can until it is closed: libuv's
// UV_FS_O_EXLOCK, which Node passes on but has no name for.
const EXCLUSIVE = 0x10000000

async function lock(file: string): Promise<() => void> {
  let held = -1
  // Something may be looking at the new file still.
  await expect(() => {
    held = openSync(file, constants.O_RDONLY | EXCLUSIVE)
  }).toPass({ timeout: 20_000 })
  expect(() => openSync(file, 'r')).toThrow('EBUSY')
  return () => closeSync(held)
}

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
  const open = (): string =>
    powershell(`@(Get-Process susun -ErrorAction SilentlyContinue | Where MainWindowTitle).Count`)

  let t: TestApp | undefined
  try {
    t = await launch()
    const { app } = t
    await app.evaluate(({ dialog }) => {
      const g = globalThis as Shown
      g.shown = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { message, detail } = args.at(-1) as { message: string; detail: string }
        g.shown.push(`${message}: ${detail}`)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
      // Said as the app quits, which none of this should come to. The real one would wait for a click.
      dialog.showErrorBox = (title, content) => console.error(`UPDATE ${title}: ${content}`)
    })
    app.process().stderr?.on('data', (data) => {
      if (String(data).includes('UPDATE')) console.log(String(data))
    })
    const shown = (): Promise<string[]> => app.evaluate(() => (globalThis as Shown).shown)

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

    const takes: [string, () => Promise<() => void>][] = [
      [
        'removed',
        async () => {
          rmSync(SETUP)
          return () => undefined
        }
      ],
      ['locked', () => lock(SETUP)]
    ]
    for (const [index, [how, take]] of takes.entries()) {
      await download()
      const giveBack = await take()
      const opened = app.waitForEvent('window')
      await updateNow()
      page = await opened
      await expect(page.getByRole('heading', { name: 'New connection' }), how).toBeVisible()
      const messages = await shown()
      expect(messages, how).toHaveLength(index + 1)
      expect(messages[index], how).toMatch(
        /^Susun couldn’t update to 99\.0\.0: The downloaded installer can’t be opened\./
      )
      console.log(`UPDATE ${how}: ${messages[index]}`)
      giveBack()
      await chooseMenu(app, 'Check for Updates…')
    }

    // And with nothing in its way.
    await download()
    await updateNow()
    await expect.poll(version, { timeout: 180_000 }).toMatch(/^99\.0\.0/)
    await expect.poll(open, { timeout: 60_000 }).toBe('1')
  } finally {
    console.log(`UPDATE ended with ${version() || 'nothing'} installed and ${open()} open`)
    // Whether or not there is one, so that what went wrong above is what is reported.
    powershell('Get-Process susun -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0')
    server.close()
    if (t) rmSync(t.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
