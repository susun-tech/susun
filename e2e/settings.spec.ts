import { expect, test } from '@playwright/test'
import { launch, settingsIn, type TestApp } from './app'

let t: TestApp
test.beforeAll(async () => {
  t = await launch()
})
test.afterAll(async () => {
  await t.close()
})

test('the Settings window turns a setting off and on', async () => {
  const { app, page } = t
  // Settings… in the app menu.
  const opened = app.waitForEvent('window')
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Settings…') return item
        const inner = item.submenu && find(item.submenu.items)
        if (inner) return inner
      }
      return undefined
    }
    find(Menu.getApplicationMenu()?.items ?? [])?.click()
  })
  const settings = await opened

  const ask = settings.getByRole('switch', { name: /Ask to save a query tab’s SQL/ })
  await expect(ask).toBeChecked()
  await ask.click()
  await expect(ask).not.toBeChecked()
  expect(await settingsIn(page)).toMatchObject({
    askToSaveQueries: false
  })

  // Space toggles it from the keyboard.
  await ask.focus()
  await settings.keyboard.press('Space')
  await expect(ask).toBeChecked()
  expect(await settingsIn(page)).toMatchObject({
    askToSaveQueries: true
  })
})

test('Help > Support Susun… opens the support page in the browser', async () => {
  const url = await t.app.evaluate(({ Menu, shell }) => {
    // Stands in for the system browser.
    let opened = ''
    shell.openExternal = async (target: string): Promise<void> => {
      opened = target
    }
    const help = Menu.getApplicationMenu()?.items.find((item) => item.role === 'help')
    help?.submenu?.items.find((item) => item.label === 'Support Susun…')?.click()
    return opened
  })
  expect(url).toBe('https://ko-fi.com/taufiqdev')
})

// The name macOS's keychain item ("Susun Safe Storage") and the app's data folder take.
test('the app is named Susun', async () => {
  expect(await t.app.evaluate(({ app }) => app.getName())).toBe('Susun')
})
