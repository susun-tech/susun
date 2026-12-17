import { expect, test, type Locator, type Page } from '@playwright/test'
import { chooseMenu, connectSqlite, launch, makeDatabase, type TestApp } from './app'

let t: TestApp
let page: Page

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(page, makeDatabase(t.dir))
  await page
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
})

test.afterAll(async () => {
  await t.close()
})

const palette = (): Locator => page.getByRole('dialog', { name: 'Command palette' })
const field = (): Locator => palette().getByRole('combobox', { name: /^Go to a table/ })
const options = (): Locator => palette().getByRole('option')
const editor = (): Locator => page.locator('.cm-content').first()

async function open(): Promise<void> {
  await chooseMenu(t.app, 'Command Palette…')
  await expect(field()).toBeFocused()
}

test('View > Command Palette… opens it on the commands that apply, and Escape gives focus back', async () => {
  await editor().click()
  await page.keyboard.insertText('select 1')
  await open()
  // The first is highlighted from the start, and each shows its shortcut.
  await expect(options().first()).toHaveAttribute('aria-selected', 'true')
  await expect(options().first()).toHaveText(/^Run Query/)
  await expect(palette().getByRole('option', { name: /^New Query/ })).toContainText(/⌘T|Ctrl\+T/)
  // A query tab is in front: its commands are there, a table's are not, and no table is listed
  // before anything is typed.
  await expect(palette().getByRole('option', { name: /^Reformat SQL/ })).toBeVisible()
  await expect(palette().getByRole('option', { name: /^Show Structure/ })).toHaveCount(0)
  await expect(palette().getByRole('option', { name: /^books/ })).toHaveCount(0)

  // Arrow keys move the highlight; the field keeps the focus.
  await page.keyboard.press('ArrowDown')
  await expect(options().nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(field()).toBeFocused()

  // Escape closes at once, even with text typed, and typing goes on in the editor.
  await page.keyboard.type('zzz')
  await expect(palette().getByRole('status')).toHaveText('Nothing matches.')
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
  await expect(editor()).toBeFocused()
  await page.keyboard.insertText(' as one')
  await expect(editor()).toHaveText('select 1 as one')
})

test('typing a table’s name finds it, and Enter opens it', async () => {
  await open()
  await page.keyboard.type('bo')
  // The best match first: the table, not a command that merely has a b and an o.
  await expect(options().first()).toHaveText(/^books\s*Table$/)
  await expect(options().first()).toHaveAttribute('aria-selected', 'true')
  await expect(palette().getByRole('option', { name: /^Split Tab/ })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(palette()).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'books', selected: true })).toBeVisible()
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
})

test('with a table tab in front, it offers that table’s commands and not a query’s', async () => {
  await open()
  await expect(palette().getByRole('option', { name: /^Run Query/ })).toHaveCount(0)
  await page.keyboard.type('struct')
  await expect(options().first()).toHaveText(/^Show Structure of books/)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('table', { name: 'Columns' })).toBeVisible()
})

test('goes to another open tab, and runs a command there', async () => {
  await open()
  // The other tab is offered before anything is typed.
  await expect(palette().getByRole('option', { name: /^Query 1/ })).toContainText('Open tab')
  await page.keyboard.type('query 1')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: /^Query 1/, selected: true })).toBeVisible()
  await expect(editor()).toBeFocused()

  await open()
  await page.keyboard.type('reformat')
  await expect(options().first()).toHaveText(/^Reformat SQL/)
  await page.keyboard.press('Enter')
  await expect(editor().locator('.cm-line')).toHaveText(['SELECT', '  1 AS one'])
})

test('a command chosen with the pointer runs too: a new query, with the focus in it', async () => {
  await open()
  await palette()
    .getByRole('option', { name: /^New Query/ })
    .click()
  await expect(palette()).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /^Query 2/, selected: true })).toBeVisible()
  await page.keyboard.insertText('select 2')
  await expect(editor()).toHaveText('select 2')
})

test('a view is found as a view, and the sidebar’s views by name', async () => {
  await open()
  await page.keyboard.type('titles')
  await expect(options().first()).toHaveText(/^titles\s*View$/)
  await page.keyboard.press('Escape')

  await open()
  await page.keyboard.type('sidebar recent')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'Recent queries', selected: true })).toBeVisible()
})
