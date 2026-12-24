import { expect, test } from '@playwright/test'
import type { Api } from '@shared/api'
import { connectSqlite, launch, makeDatabase, settingsIn, type TestApp } from './app'

// The updater's UI, in an app that may update itself (SUSUN_UPDATES; the tests run it unpackaged).
// Nothing reaches the network: the update library's check is replaced, and the tests send its
// events themselves, as a release found on GitHub would.
interface FakeUpdater {
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: () => Promise<unknown>
  quitAndInstall: () => void
  emit: (event: string, value: unknown) => void
}
type Globals = typeof globalThis & {
  updater: FakeUpdater
  updateChecks: number
  downloads: number
  installs: number
}

async function launchUpdatable(): Promise<TestApp> {
  const t = await launch({ SUSUN_UPDATES: '1' })
  await t.app.evaluate(({ app }) => {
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
    await expect(
      offer.getByRole('checkbox', { name: 'Download updates automatically' })
    ).not.toBeChecked()
    await offer.getByRole('button', { name: 'Download' }).click()
    await expect(offer).toHaveCount(0)
    // Without the box ticked, it is this one only.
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
    // Ticking the box downloads this one, once, and the later ones by themselves.
    await popover.getByRole('checkbox', { name: 'Download updates automatically' }).check()
    expect(await downloads(t)).toBe(0)
    await popover.getByRole('button', { name: 'Download' }).click()
    await expect.poll(() => downloads(t)).toBe(1)
    expect((await settingsIn(page)).downloadUpdates).toBe(true)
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
