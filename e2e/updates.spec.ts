import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Api } from '@shared/api'
import {
  chooseMenu,
  connectSqlite,
  launch,
  makeDatabase,
  mayShutDown,
  settingsIn,
  type TestApp
} from './app'

// The updater's UI, in an app that may update itself (SUSUN_UPDATES; the tests run it unpackaged).
// Nothing reaches the network: the update library's check is replaced, and the tests send its
// events themselves, as a release found on GitHub would.
interface FakeUpdater {
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: () => Promise<unknown>
  quitAndInstall: () => void
  autoInstallOnAppQuit: boolean
  emit: (event: string, value: unknown) => void
}
type Globals = typeof globalThis & {
  updater: FakeUpdater
  updateChecks: number
  downloads: number
  installs: number
  // macOS's own updater, which a download is given to: how often, and whether it answers at once.
  handOvers: number
  systemAnswers: boolean
}

async function launchUpdatable(): Promise<TestApp> {
  const t = await launch({ SUSUN_UPDATES: '1' })
  await t.app.evaluate(({ app, autoUpdater: system }) => {
    // The app's own copy of the library: the one its main process has loaded.
    const { createRequire } = process.mainModule!.require(
      'node:module'
    ) as typeof import('node:module')
    const { autoUpdater } = createRequire(`${app.getAppPath()}/package.json`)(
      'electron-updater'
    ) as { autoUpdater: FakeUpdater }
    const globals = globalThis as Globals
    globals.updater = autoUpdater
    globals.updateChecks = 0
    globals.installs = 0
    globals.downloads = 0
    // A check that finds whatever the test then sends.
    autoUpdater.checkForUpdates = () => {
      globals.updateChecks++
      return new Promise(() => undefined)
    }
    // A download that goes as the test then says.
    autoUpdater.downloadUpdate = () => {
      globals.downloads++
      return new Promise(() => undefined)
    }
    autoUpdater.quitAndInstall = () => {
      globals.installs++
    }
    globals.handOvers = 0
    globals.systemAnswers = true
    system.checkForUpdates = () => {
      globals.handOvers++
      if (globals.systemAnswers) system.emit('update-downloaded')
    }
  })
  return t
}

function emit(t: TestApp, event: string, value: unknown): Promise<void> {
  return t.app.evaluate(
    (_electron, [name, info]) => (globalThis as Globals).updater.emit(name as string, info),
    [event, value]
  )
}

const checks = (t: TestApp): Promise<number> =>
  t.app.evaluate(() => (globalThis as Globals).updateChecks)
const downloads = (t: TestApp): Promise<number> =>
  t.app.evaluate(() => (globalThis as Globals).downloads)
const installs = (t: TestApp): Promise<number> =>
  t.app.evaluate(() => (globalThis as Globals).installs)
const handOvers = (t: TestApp): Promise<number> =>
  t.app.evaluate(() => (globalThis as Globals).handOvers)

// Chooses an item of the app menu by its label.
function chooseMenuItem(t: TestApp, label: string): Promise<void> {
  return t.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === wanted) return item
        const inner = item.submenu && find(item.submenu.items)
        if (inner) return inner
      }
      return undefined
    }
    find(Menu.getApplicationMenu()?.items ?? [])?.click()
  }, label)
}

test.describe('saying yes', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('the first launch asks before checking, and Yes checks', async () => {
    const { page } = t
    const question = page.getByRole('region', { name: 'Check for updates automatically?' })
    await expect(question).toBeVisible()
    expect(await checks(t)).toBe(0)
    // On macOS the library mustn't give a download to the system by itself (`handOver` does).
    expect(await t.app.evaluate(() => (globalThis as Globals).updater.autoInstallOnAppQuit)).toBe(
      process.platform !== 'darwin'
    )
    expect((await settingsIn(page)).checkForUpdates).toBeNull()

    await expect(
      question.getByRole('checkbox', { name: 'Download updates automatically' })
    ).not.toBeChecked()

    await question.getByRole('button', { name: 'Yes' }).click()
    await expect(question).toHaveCount(0)
    expect(await settingsIn(page)).toMatchObject({ checkForUpdates: true, downloadUpdates: false })
    await expect.poll(() => checks(t)).toBe(1)
  })

  test('a new version is offered on the connect screen, and Later puts it off', async () => {
    const { page } = t
    await emit(t, 'update-available', { version: '9.9.9' })
    const offer = page.getByRole('region', { name: 'Susun 9.9.9 is available' })
    await expect(offer).toBeVisible()
    await expect(offer.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
      'href',
      'https://github.com/susun-tech/susun/releases/tag/v9.9.9'
    )
    // The card asks here; the top band has no pill for it.
    await expect(page.getByRole('button', { name: 'Update available' })).toHaveCount(0)
    await offer.getByRole('button', { name: 'Later' }).click()
    await expect(offer).toHaveCount(0)
    expect(await downloads(t)).toBe(0)
  })

  test('Check for Updates… offers it again, and Download downloads it', async () => {
    const { page } = t
    await chooseMenuItem(t, 'Check for Updates…')
    const offer = page.getByRole('region', { name: 'Susun 9.9.9 is available' })
    await offer.getByRole('button', { name: 'Download' }).click()
    await expect(offer).toHaveCount(0)
    // It is this one only.
    expect((await settingsIn(page)).downloadUpdates).toBe(false)
    await expect.poll(() => downloads(t)).toBe(1)
    await expect(
      page.getByRole('status').filter({ hasText: 'Downloading update… 0%' })
    ).toBeVisible()
    await emit(t, 'download-progress', { percent: 40.2 })
    await expect(
      page.getByRole('status').filter({ hasText: 'Downloading update… 40%' })
    ).toBeVisible()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await expect(page.getByRole('button', { name: 'Update ready' })).toBeVisible()
    await expect(page.getByText(/Downloading update/)).toHaveCount(0)
  })

  test('the ready update’s popover names the version, and Later hides it', async () => {
    const { page } = t
    await page.getByRole('button', { name: 'Update ready' }).click()
    const popover = page.getByRole('dialog', { name: 'Susun 9.9.9 is ready to install' })
    await expect(popover).toBeVisible()
    await expect(popover.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
      'href',
      'https://github.com/susun-tech/susun/releases/tag/v9.9.9'
    )
    await popover.getByRole('button', { name: 'Later' }).click()
    await expect(page.getByRole('button', { name: 'Update ready' })).toHaveCount(0)
  })

  test('Check for Updates… brings the badge back, and Update now installs', async () => {
    const { page } = t
    await chooseMenuItem(t, 'Check for Updates…')
    await page.getByRole('button', { name: 'Update ready' }).click()
    await page.getByRole('button', { name: 'Update now' }).click()
    // The window closes as when quitting (it has nothing unsaved), then the update installs.
    await expect.poll(() => t.app.evaluate(() => (globalThis as Globals).installs)).toBe(1)
    // An update that is ready is not checked for again.
    expect(await checks(t)).toBe(1)
  })
})

test.describe('in a workspace', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('a new version is only a pill in the top band, which offers the download', async () => {
    const { page } = t
    await page
      .getByRole('region', { name: 'Check for updates automatically?' })
      .getByRole('button', { name: 'Yes' })
      .click()
    await connectSqlite(page, makeDatabase(t.dir))
    await emit(t, 'update-available', { version: '9.9.9' })
    const pill = page.getByRole('button', { name: 'Update available' })
    await expect(pill).toBeVisible()
    // No card, and nothing opens by itself.
    await expect(page.getByRole('region', { name: /is available/ })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await pill.click()
    const popover = page.getByRole('dialog', { name: 'Susun 9.9.9 is available' })
    await popover.getByRole('button', { name: 'Download' }).click()
    await expect.poll(() => downloads(t)).toBe(1)
    await expect(popover).toHaveCount(0)
    await expect(
      page.getByRole('status').filter({ hasText: 'Downloading update… 0%' })
    ).toBeVisible()
  })
})

test.describe('downloading automatically', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('with the question’s box ticked, a new version downloads without being offered', async () => {
    const { page } = t
    const question = page.getByRole('region', { name: 'Check for updates automatically?' })
    await question.getByRole('checkbox', { name: 'Download updates automatically' }).check()
    await question.getByRole('button', { name: 'Yes' }).click()
    await expect(question).toHaveCount(0)
    expect(await settingsIn(page)).toMatchObject({ checkForUpdates: true, downloadUpdates: true })
    await expect.poll(() => checks(t)).toBe(1)
    expect(await downloads(t)).toBe(0)

    await emit(t, 'update-available', { version: '9.9.9' })
    await expect(
      page.getByRole('status').filter({ hasText: 'Downloading update… 0%' })
    ).toBeVisible()
    await expect(page.getByRole('region', { name: /is available/ })).toHaveCount(0)
    expect(await downloads(t)).toBe(1)
  })

  test('a failed download shows only in Settings, and Check now tries again', async () => {
    const { app, page } = t
    await emit(t, 'error', new Error('offline'))
    await expect(page.getByText(/Downloading update/)).toHaveCount(0)

    const opened = app.waitForEvent('window')
    await chooseMenuItem(t, 'Settings…')
    const settings = await opened
    await settings.getByRole('tab', { name: 'Updates' }).click()
    await expect(
      settings.getByRole('switch', { name: /Download updates automatically/ })
    ).toBeChecked()
    await expect(settings.getByText('Couldn’t update to 9.9.9: offline')).toBeVisible()
    await settings.getByRole('button', { name: 'Check now' }).click()
    await expect.poll(() => checks(t)).toBe(2)
    await emit(t, 'update-available', { version: '9.9.9' })
    await expect.poll(() => downloads(t)).toBe(2)

    // Ready, it waits for Update now, here or in the main window.
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await expect(page.getByRole('button', { name: 'Update ready' })).toBeVisible()
    expect(await t.app.evaluate(() => (globalThis as Globals).installs)).toBe(0)
    await settings.getByRole('button', { name: 'Update now' }).click()
    await expect.poll(() => t.app.evaluate(() => (globalThis as Globals).installs)).toBe(1)
  })
})

test.describe('a choice made in Settings', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  // As the Settings window's switch does.
  const setDownloads = (downloadUpdates: boolean): Promise<unknown> =>
    t.page.evaluate(
      (value) => (window as unknown as { api: Api }).api.settings.set({ downloadUpdates: value }),
      downloadUpdates
    )

  test('shows in the question’s box, and Yes keeps it', async () => {
    const { page } = t
    const question = page.getByRole('region', { name: 'Check for updates automatically?' })
    const box = question.getByRole('checkbox', { name: 'Download updates automatically' })
    await expect(box).not.toBeChecked()
    await setDownloads(true)
    await expect(box).toBeChecked()
    await question.getByRole('button', { name: 'Yes' }).click()
    await expect(question).toHaveCount(0)
    expect(await settingsIn(page)).toMatchObject({ checkForUpdates: true, downloadUpdates: true })
  })

  test('downloads a version on offer, whose popover doesn’t open again by itself', async () => {
    const { page } = t
    await setDownloads(false)
    await connectSqlite(page, makeDatabase(t.dir))
    await emit(t, 'update-available', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update available' }).click()
    await expect(page.getByRole('dialog', { name: 'Susun 9.9.9 is available' })).toBeVisible()
    await setDownloads(true)
    await expect(
      page.getByRole('status').filter({ hasText: 'Downloading update… 0%' })
    ).toBeVisible()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await expect(page.getByRole('button', { name: 'Update ready' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test.describe('saying no', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('No is kept and nothing is checked, until Settings turns it on', async () => {
    const { app, page } = t
    const question = page.getByRole('region', { name: 'Check for updates automatically?' })
    // A no is a no to downloads too, whatever the box says.
    await question.getByRole('checkbox', { name: 'Download updates automatically' }).check()
    await question.getByRole('button', { name: 'No' }).click()
    await expect(question).toHaveCount(0)
    expect(await settingsIn(page)).toMatchObject({ checkForUpdates: false, downloadUpdates: false })
    expect(await checks(t)).toBe(0)

    const opened = app.waitForEvent('window')
    await chooseMenuItem(t, 'Settings…')
    const settings = await opened
    await settings.getByRole('tab', { name: 'Updates' }).click()
    const auto = settings.getByRole('switch', { name: /Check for updates automatically/ })
    await expect(auto).not.toBeChecked()
    await expect(settings.getByText('Not checked yet.')).toBeVisible()

    await auto.click()
    await expect(auto).toBeChecked()
    await expect.poll(() => checks(t)).toBe(1)
    await expect(settings.getByText('Checking…')).toBeVisible()
    await expect(settings.getByRole('button', { name: 'Check now' })).toBeDisabled()

    await emit(t, 'update-not-available', {})
    await expect(settings.getByText(/^Up to date\. Last checked /)).toBeVisible()
    await settings.getByRole('button', { name: 'Check now' }).click()
    await expect.poll(() => checks(t)).toBe(2)
    await emit(t, 'error', new Error('offline'))
    await expect(settings.getByText('Couldn’t check for updates: offline')).toBeVisible()
    // A failed check shows nothing in the main window.
    await expect(page.getByText(/update|available/i)).toHaveCount(0)

    // A version found is downloaded from here too.
    await settings.getByRole('button', { name: 'Check now' }).click()
    await expect.poll(() => checks(t)).toBe(3)
    await emit(t, 'update-available', { version: '9.9.9' })
    await expect(settings.getByText('9.9.9 is available.')).toBeVisible()
    await expect(settings.getByRole('button', { name: 'Download' })).toBeVisible()
    // Turning on automatic downloads fetches the one on offer.
    await settings.getByRole('switch', { name: /Download updates automatically/ }).click()
    await expect.poll(() => downloads(t)).toBe(1)
    await expect(settings.getByText('Downloading 9.9.9… 0%')).toBeVisible()
  })
})

test.describe('preferences', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('Change preferences on an offer opens Settings on Updates, and keeps the offer', async () => {
    const { app, page } = t
    await page
      .getByRole('region', { name: 'Check for updates automatically?' })
      .getByRole('button', { name: 'Yes' })
      .click()
    await emit(t, 'update-available', { version: '9.9.9' })
    const offer = page.getByRole('region', { name: 'Susun 9.9.9 is available' })
    await expect(offer.getByText(/it installs when you quit Susun/)).toBeVisible()

    const opened = app.waitForEvent('window')
    await offer.getByRole('button', { name: 'Change preferences…' }).click()
    const settings = await opened
    await expect(settings.getByRole('tab', { name: 'Updates' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    const install = settings.getByRole('switch', { name: /Install updates automatically/ })
    await expect(install).toBeChecked()
    await expect(
      settings.getByRole('switch', { name: /Download updates automatically/ })
    ).not.toBeChecked()

    // The offer says what the choice now means.
    await install.click()
    await expect(install).not.toBeChecked()
    expect((await settingsIn(page)).installUpdates).toBe(false)
    await expect(offer.getByText(/choose Update now when you want it installed/)).toBeVisible()
    await offer.getByRole('button', { name: 'Download' }).click()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await expect(settings.getByText('9.9.9 is ready to install.')).toBeVisible()
    // macOS isn't given it, or it would install when the app quits.
    expect(await handOvers(t)).toBe(0)
  })

  test('Change preferences on a ready update closes its popover', async () => {
    const { page } = t
    await page.getByRole('button', { name: 'Update ready' }).click()
    const popover = page.getByRole('dialog', { name: 'Susun 9.9.9 is ready to install' })
    await expect(popover.getByText(/Until then, you stay on this version/)).toBeVisible()
    await popover.getByRole('button', { name: 'Change preferences…' }).click()
    await expect(popover).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Update ready' })).toBeVisible()
  })

  test('Update now waits for macOS to take the update in, then installs it', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS is given the update first')
    const { page } = t
    await t.app.evaluate(() => {
      ;(globalThis as Globals).systemAnswers = false
    })
    await page.getByRole('button', { name: 'Update ready' }).click()
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Preparing update…' })).toBeVisible()
    expect(await handOvers(t)).toBe(1)
    expect(await installs(t)).toBe(0)
    await t.app.evaluate(({ autoUpdater }) => {
      autoUpdater.emit('update-downloaded')
    })
    await expect.poll(() => installs(t)).toBe(1)
  })
})

test.describe('installing when the app quits', () => {
  let t: TestApp
  test.beforeAll(async () => {
    t = await launchUpdatable()
  })
  test.afterAll(async () => {
    await t.close()
  })

  test('is given to macOS once turned on, and can’t be taken back', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS is given the update')
    const { app, page } = t
    const setInstalls = (installUpdates: boolean): Promise<unknown> =>
      page.evaluate(
        (value) => (window as unknown as { api: Api }).api.settings.set({ installUpdates: value }),
        installUpdates
      )
    await page
      .getByRole('region', { name: 'Check for updates automatically?' })
      .getByRole('button', { name: 'Yes' })
      .click()
    await setInstalls(false)
    await emit(t, 'update-available', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Download' }).click()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await expect(page.getByRole('button', { name: 'Update ready' })).toBeVisible()
    expect(await handOvers(t)).toBe(0)
    await setInstalls(true)
    await expect.poll(() => handOvers(t)).toBe(1)

    await setInstalls(false)
    const opened = app.waitForEvent('window')
    await chooseMenuItem(t, 'Settings…')
    const settings = await opened
    await settings.getByRole('tab', { name: 'Updates' }).click()
    await expect(settings.getByText(/9\.9\.9 still installs when you quit Susun/)).toBeVisible()
  })

  test('an update macOS refuses after Update now leaves the app open, and says why', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS is given the update')
    const { app, page } = t
    await app.evaluate(({ dialog }) => {
      const shown = globalThis as typeof globalThis & { shown: string[] }
      shown.shown = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const options = args.at(-1) as { message: string; detail: string }
        shown.shown.push(`${options.message}: ${options.detail}`)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
      ;(globalThis as Globals).systemAnswers = false
    })
    // A fresh download, which macOS is still taking in when Update now is pressed.
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update ready' }).click()
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect(page.getByText('Preparing update…')).toBeVisible()
    await emit(t, 'error', new Error('read-only volume'))
    await expect(page.getByText('Preparing update…')).toHaveCount(0)
    expect(
      await app.evaluate(() => (globalThis as typeof globalThis & { shown: string[] }).shown)
    ).toEqual(['Susun couldn’t update to 9.9.9: read-only volume'])
    expect(await installs(t)).toBe(0)
  })
})

// As a window closes its page goes first, while Electron still lists the window: a message to it then
// throws, which once kept a failure from being told.
test.describe('a failure just as a window closes', () => {
  let t: TestApp
  test.beforeEach(async () => {
    t = await launchUpdatable()
    await t.app.evaluate(({ dialog }) => {
      const g = globalThis as typeof globalThis & { shown: string[] }
      g.shown = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { message, detail } = args.at(-1) as { message: string; detail: string }
        g.shown.push(`${message}: ${detail}`)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
      ;(globalThis as Globals).systemAnswers = false
    })
    const opened = t.app.waitForEvent('window')
    await chooseMenuItem(t, 'Settings…')
    await (await opened).getByRole('tab', { name: 'Updates' }).waitFor()
  })
  test.afterEach(async () => {
    await t.close()
  })

  // Closes the Settings window, and has the library fail once its page has gone. Resolves to whether
  // the window was still listed then, and what the failure threw.
  const failAsItCloses = (why: string): Promise<{ listed: boolean; threw: string | null }> =>
    t.app.evaluate(({ BrowserWindow }, why) => {
      const settings = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('#settings')
      )!
      return new Promise((resolve) => {
        settings.webContents.once('destroyed', () => {
          const listed = BrowserWindow.getAllWindows().includes(settings)
          let threw: string | null = null
          try {
            ;(globalThis as Globals).updater.emit('error', new Error(why))
          } catch (err) {
            threw = String(err)
          }
          resolve({ listed, threw })
        })
        settings.close()
      })
    }, why)

  test('ends the check, and tells the window that stays', async () => {
    const { page } = t
    const checked = page.evaluate(async () => {
      const { updates } = (window as unknown as { api: Api }).api
      return (await updates.check()).status
    })
    await expect.poll(() => checks(t)).toBe(1)
    expect(await failAsItCloses('offline')).toEqual({ listed: true, threw: null })
    expect(await checked).toBe('error')
  })

  test('says why macOS refused the update', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS is given the update')
    const { app, page } = t
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update ready' }).click()
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect(page.getByText('Preparing update…')).toBeVisible()
    expect(await failAsItCloses('read-only volume')).toEqual({ listed: true, threw: null })
    await expect(page.getByText('Preparing update…')).toHaveCount(0)
    expect(
      await app.evaluate(() => (globalThis as typeof globalThis & { shown: string[] }).shown)
    ).toEqual(['Susun couldn’t update to 9.9.9: read-only volume'])
  })
})

test.describe('Update now and unsaved work', () => {
  test.skip(process.platform !== 'darwin', 'only macOS makes Update now wait')
  type Asked = typeof globalThis & { asked: string[]; answer: (label: string) => void }
  let t: TestApp
  test.beforeEach(async () => {
    t = await launchUpdatable()
    const { app, page } = t
    // The save question waits for the test's answer.
    await app.evaluate(({ dialog }) => {
      const g = globalThis as Asked
      g.asked = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { buttons, message } = args.at(-1) as { buttons: string[]; message: string }
        g.asked.push(message)
        return new Promise((resolve) => {
          g.answer = (label) =>
            resolve({ response: buttons.indexOf(label), checkboxChecked: false })
        })
      }) as typeof dialog.showMessageBox
      ;(globalThis as Globals).systemAnswers = false
    })
    await page
      .getByRole('region', { name: 'Check for updates automatically?' })
      .getByRole('button', { name: 'Yes' })
      .click()
    await page.evaluate(() =>
      (window as unknown as { api: Api }).api.settings.set({ keepTabs: false })
    )
    await connectSqlite(page, makeDatabase(t.dir))
    await chooseMenu(t.app, 'New Query')
    await page.locator('.cm-content').first().click()
    await page.keyboard.type('select 1')
    await emit(t, 'update-available', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update available' }).click()
    await page.getByRole('button', { name: 'Download' }).click()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update ready' }).click()
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect(page.getByText('Preparing update…')).toBeVisible()
  })
  test.afterEach(async () => {
    await t.close()
  })

  const asked = (): Promise<number> => t.app.evaluate(() => (globalThis as Asked).asked.length)
  const answer = (label: string): Promise<void> =>
    t.app.evaluate((_electron, choice) => (globalThis as Asked).answer(choice), label)
  const macHasIt = async (): Promise<void> => {
    await t.app.evaluate(({ autoUpdater }) => {
      autoUpdater.emit('update-downloaded')
    })
    await expect(t.page.getByRole('button', { name: 'Update ready' })).toBeVisible()
  }

  test('a quit already asking about it carries on, and installs', async () => {
    await t.app.evaluate(({ app }) => app.quit())
    await expect.poll(asked).toBe(1)
    await macHasIt()
    await answer('Don’t Save')
    await expect.poll(() => installs(t)).toBe(1)
    expect(await asked()).toBe(1)
  })

  test('a tab’s question is answered first, then the window’s', async () => {
    await chooseMenu(t.app, 'Close Tab')
    await expect.poll(asked).toBe(1)
    await macHasIt()
    await answer('Cancel')
    await expect.poll(asked).toBe(2)
    expect(await installs(t)).toBe(0)
    // Cancelling the window's own stops the update, which stays ready.
    await answer('Cancel')
    await expect(t.page.getByRole('button', { name: 'Update ready' })).toBeVisible()
    await t.page.getByRole('button', { name: 'Update ready' }).click()
    await t.page.getByRole('button', { name: 'Update now' }).click()
    await expect.poll(asked).toBe(3)
    await answer('Don’t Save')
    await expect.poll(() => installs(t)).toBe(1)
  })
})

test('an install that fails once the windows have closed opens one again, and says why', async () => {
  const t = await launchUpdatable()
  try {
    const { app, page } = t
    await app.evaluate(({ dialog }) => {
      const g = globalThis as Globals & { shown: string[] }
      g.shown = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { message, detail } = args.at(-1) as { message: string; detail: string }
        g.shown.push(`${message}: ${detail}`)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
      // As a deb's does when its password prompt is dismissed.
      g.updater.quitAndInstall = () => g.updater.emit('error', new Error('not authorized'))
    })
    await page.getByRole('button', { name: 'Yes' }).click()
    await emit(t, 'update-available', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Download' }).click()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Update ready' }).click()
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Update now' }).click()
    const again = await opened
    await expect(again.getByRole('heading', { name: 'New connection' })).toBeVisible()
    expect(
      await app.evaluate(() => (globalThis as typeof globalThis & { shown: string[] }).shown)
    ).toEqual(['Susun couldn’t update to 9.9.9: not authorized'])
  } finally {
    await t.close()
  }
})

test.describe('an install that fails as the app quits', () => {
  // Makes the update ready with `install` in place of the library's, presses Update now, and gives
  // what was said once the app has gone.
  async function failAfter(
    t: TestApp,
    install: (electron: typeof Electron.CrossProcessExports) => void
  ): Promise<string> {
    const { app, page } = t
    const said = join(t.dir, 'said.txt')
    await app.evaluate(({ app, dialog }, said) => {
      const { appendFileSync } = process.getBuiltinModule('fs')
      dialog.showErrorBox = (title, content) => appendFileSync(said, `${title}: ${content}\n`)
      app.relaunch = () => appendFileSync(said, 'opens again\n')
    }, said)
    await page.getByRole('button', { name: 'Yes' }).click()
    await emit(t, 'update-available', { version: '9.9.9' })
    await page.getByRole('button', { name: 'Download' }).click()
    await emit(t, 'update-downloaded', { version: '9.9.9' })
    await app.evaluate(install)
    await page.getByRole('button', { name: 'Update ready' }).click()
    const closed = app.waitForEvent('close')
    await page.getByRole('button', { name: 'Update now' }).click()
    await closed
    return readFileSync(said, 'utf8')
  }
  const told = (why: string): string =>
    `Susun couldn’t update to 9.9.9: ${why}\n\nSusun will open again.\nopens again\n`
  let t: TestApp
  test.beforeEach(async () => {
    t = await launchUpdatable()
  })
  test.afterEach(async () => {
    await t.close()
  })

  test('says why, and Susun opens again', async () => {
    test.skip(process.platform === 'darwin', 'macOS quits the app once it is sure of the update')
    // The library learns of it after it has let go, and quits the app all the same.
    const said = await failAfter(t, ({ app }) => {
      const { updater } = globalThis as Globals
      updater.quitAndInstall = () => {
        queueMicrotask(() => updater.emit('error', new Error('spawn EPERM')))
        setImmediate(() => app.quit())
      }
    })
    expect(said).toBe(told('spawn EPERM'))
  })

  test('does so with the library itself, which would have Windows open the file', async () => {
    test.skip(process.platform !== 'win32', 'only Windows starts an installer so')
    const said = await failAfter(t, () => {
      const { updater } = globalThis as Globals
      Object.assign(updater, {
        downloadedUpdateHelper: {
          file: 'C:\\gone\\setup.exe',
          packageFile: null,
          downloadedFileInfo: { isAdminRightsRequired: false }
        }
      })
      // The library's own, in place of launchUpdatable's.
      Reflect.deleteProperty(updater, 'quitAndInstall')
    })
    expect(said).toBe(told('spawn C:\\gone\\setup.exe ENOENT'))
  })
})

test('an update isn’t installed as Windows shuts down, even one the user asked for', async () => {
  const t = await launchUpdatable()
  const { app, page } = t
  await page.evaluate(() =>
    (window as unknown as { api: Api }).api.settings.set({ checkForUpdates: true, keepTabs: false })
  )
  await connectSqlite(page, makeDatabase(t.dir))
  await page
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
  await page.locator('.cm-content[contenteditable=true]:visible').click()
  await page.keyboard.type('select 1')

  // The question about the query stays up until the test answers it.
  await app.evaluate(({ app, dialog }) => {
    const globals = globalThis as Globals & { answer?: () => void }
    dialog.showMessageBox = ((...args: unknown[]) => {
      const { buttons = [] } = args.at(-1) as { buttons?: string[] }
      return new Promise((resolve) => {
        globals.answer = () =>
          resolve({ response: buttons.indexOf('Don’t Save'), checkboxChecked: false })
      })
    }) as unknown as typeof dialog.showMessageBox
    app.on('quit', () => {
      console.log(`installs:${globals.installs},${globals.updater.autoInstallOnAppQuit}`)
    })
  })
  let quit = ''
  app.process().stdout?.on('data', (chunk: Buffer) => {
    quit += /installs:.*/.exec(chunk.toString())?.[0] ?? ''
  })
  await emit(t, 'update-available', { version: '9.9.9' })
  await page.getByRole('button', { name: 'Update available' }).click()
  await page.getByRole('button', { name: 'Download' }).click()
  await emit(t, 'update-downloaded', { version: '9.9.9' })
  await page.getByRole('button', { name: 'Update ready' }).click()
  await page.getByRole('button', { name: 'Update now' }).click()
  const isAsking = (): Promise<boolean> => app.evaluate(() => 'answer' in globalThis)
  await expect.poll(isAsking).toBe(true)

  expect(await mayShutDown(app)).toBe(false)
  const gone = app.waitForEvent('close')
  await app.evaluate(() => (globalThis as { answer?: () => void }).answer?.())
  await gone
  await expect.poll(() => quit).toBe('installs:0,false')
  rmSync(t.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})
