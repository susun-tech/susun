import { expect, test, type Locator, type Page } from '@playwright/test'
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

async function type(sql: string): Promise<void> {
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText(sql)
}

const lines = (): Locator => editor.locator('.cm-line')

test('Reformat lays the script out, and one undo takes it back', async () => {
  await type('select id, title from books where id=1; select 2')
  await page.getByRole('button', { name: 'Reformat' }).click()
  await expect(lines()).toHaveText([
    'SELECT',
    '  id,',
    '  title',
    'FROM',
    '  books',
    'WHERE',
    '  id = 1;',
    '',
    'SELECT',
    '  2'
  ])
  await page.keyboard.press('ControlOrMeta+z')
  await expect(lines()).toHaveText(['select id, title from books where id=1; select 2'])
})

test('the shortcut reformats only the selection', async () => {
  await type('select 1;\nselect 2;')
  await page.keyboard.press('ControlOrMeta+ArrowUp')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+Alt+f')
  await expect(lines()).toHaveText(['SELECT', '  1;', 'select 2;'])
})

test('a statement it cannot read stays, and the tab says which', async () => {
  await type('select 1;\nselect ((2 from books;')
  await page.getByRole('button', { name: 'Reformat' }).click()
  await expect(lines()).toHaveText(['SELECT', '  1;', 'select ((2 from books;'])
  await expect(page.getByRole('status').filter({ hasText: 'Couldn’t reformat' })).toHaveText(
    'Couldn’t reformat the statement on line 2'
  )
  await page.keyboard.type(' ')
  await expect(page.getByRole('status').filter({ hasText: 'Couldn’t reformat' })).toHaveCount(0)
})

test('Edit > Reformat SQL reformats the focused query tab, and says what it couldn’t', async () => {
  await type('select 1;\nselect ((2 from books;')
  // Away from the editor, where the editor's own shortcut can't be what does it.
  await page.getByRole('button', { name: /^Run/ }).focus()
  const item = await t.app.evaluate(({ BrowserWindow, Menu }) => {
    const edit = Menu.getApplicationMenu()?.items.find((i) => i.role?.toLowerCase() === 'editmenu')
    const items = edit?.submenu?.items ?? []
    const at = items.findIndex((i) => i.label === 'Reformat SQL')
    const found = items[at]
    if (!found) return null
    // As choosing it does: Electron calls an item's click with the window it was chosen in.
    const click = found.click as unknown as (event: object, window: unknown) => void
    click({}, BrowserWindow.getAllWindows()[0])
    return {
      accelerator: found.accelerator,
      before: [items[at - 2]?.role?.toLowerCase(), items[at - 1]?.type]
    }
  })
  expect(item).toEqual({ accelerator: 'Shift+Alt+F', before: ['selectall', 'separator'] })
  await expect(lines()).toHaveText(['SELECT', '  1;', 'select ((2 from books;'])
  await expect(page.getByRole('status').filter({ hasText: 'Couldn’t reformat' })).toHaveText(
    'Couldn’t reformat the statement on line 2'
  )
  // One change, so one undo.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(lines()).toHaveText(['select 1;', 'select ((2 from books;'])
})
