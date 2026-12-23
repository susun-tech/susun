import { expect, test } from '@playwright/test'
import { chooseMenu, connectSqlite, launch, makeDatabase, type TestApp } from './app'

// On macOS the page's top band is the window's title bar: all of it but its buttons drags the
// window. A test can't drag a window, so these check that nothing else is in the band's way.

test.skip(process.platform !== 'darwin', 'only macOS windows have the band')

let t: TestApp

test.beforeAll(async () => {
  t = await launch()
})
test.afterAll(async () => {
  await t.close()
})

test('the saved connections list resizes by its edge below the band only', async () => {
  const edge = t.page.getByRole('separator', { name: 'Resize the saved connections list' })
  expect((await edge.boundingBox())?.y).toBe(40)
})

test('an open dialog leaves the band free', async () => {
  const { app, page } = t
  await connectSqlite(page, makeDatabase(t.dir))
  await chooseMenu(app, 'Command Palette…')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // Its backdrop is as big as the window, so it must not be marked no-drag as the dialog is.
  const region = (pseudo?: string): Promise<string> =>
    dialog.evaluate(
      (el, pseudo) => getComputedStyle(el, pseudo).getPropertyValue('-webkit-app-region'),
      pseudo
    )
  expect(await region()).toBe('no-drag')
  expect(await region('::backdrop')).toBe('none')
})
