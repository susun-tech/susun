import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Api } from '@shared/api'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

let t: TestApp
let page: Page
let editor: Locator

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(page, makeDatabase(t.dir))
  await page
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
  editor = page.locator('.cm-content').first()
})

test.afterAll(async () => {
  await t.close()
})

const suggestions = (): Locator => page.locator('.cm-tooltip-autocomplete')

async function clear(): Promise<void> {
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
}

// Types `text`, takes the suggestion with Tab and expects `result`. Tried again until it holds,
// since the table list and a changed setting reach the editor a moment after they're asked for.
async function complete(text: string, result: string): Promise<void> {
  await expect(async () => {
    await clear()
    await page.keyboard.type(text)
    await expect(suggestions()).toBeVisible({ timeout: 1000 })
    await page.keyboard.press('Tab')
    await expect(suggestions()).toBeHidden({ timeout: 1000 })
    await expect(editor).toHaveText(result, { timeout: 1000 })
  }).toPass()
}

test('Tab takes a suggestion, in capitals, without indenting', async () => {
  await complete('Selec', 'SELECT')
})

test('table names are suggested', async () => {
  await complete('select * from boo', 'select * from books')
})

test('with capitals turned off, keywords complete in lower case', async () => {
  await page.evaluate(() =>
    (window as unknown as { api: Api }).api.settings.set({ capitalizeKeywords: false })
  )
  await complete('Selec', 'select')
  await page.evaluate(() =>
    (window as unknown as { api: Api }).api.settings.set({ capitalizeKeywords: true })
  )
})

test('Tab still indents when nothing is suggested', async () => {
  await clear()
  await page.keyboard.press('Tab')
  await page.keyboard.type('x')
  // toHaveText would ignore the indent.
  expect(await editor.innerText()).toMatch(/^\s+x$/)
})
