import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// Export to CSV, JSON and SQL: from a table's menu (every row, streamed), from a table tab (the
// rows passing its filter) and from a query's result. The Save dialog is replaced, so each test
// names the file it wants.

let t: TestApp
let page: Page

// 25,000 rows, more than a query's result keeps and many batches of a stream, and a table of
// values that need care: quotes, commas, a line break, NULL, an empty string and bytes.
const MORE = `
  create table big (n integer primary key, label text);
  with recursive c(n) as (select 1 union all select n + 1 from c where n < 25000)
    insert into big select n, 'row ' || n from c;
  create table odd (id integer primary key, note text, data blob);
  insert into odd values
    (1, 'a,b "q"', x'00ff'), (2, null, null), (3, '', x''), (4, 'two' || char(10) || 'lines', null);`

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(page, makeDatabase(t.dir, MORE))
  // Show in Finder is recorded rather than done.
  await t.app.evaluate(({ shell }) => {
    const shown: string[] = []
    ;(globalThis as unknown as { shown: string[] }).shown = shown
    shell.showItemInFolder = (path: string) => void shown.push(path)
  })
})
test.afterAll(async () => {
  await t.close()
})

// The next Save dialog answers with this file, or is cancelled.
async function saveTo(path: string | null): Promise<void> {
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () =>
      filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' }
  }, path)
}

const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}`) })
const menu = (): Locator => page.getByRole('menu').last()
const pill = (): Locator => page.getByRole('button', { name: /^Export(ed|ing| failed)/ })

async function exportFromMenu(name: string, format: string): Promise<void> {
  await table(name).click({ button: 'right' })
  await menu().getByRole('menuitem', { name: 'Export' }).click()
  await menu().getByRole('menuitem', { name: format }).click()
}

test('a table’s menu exports every row as CSV, beyond what a result keeps', async () => {
  const path = join(t.dir, 'big.csv')
  await saveTo(path)
  await exportFromMenu('big', 'CSV…')
  await expect(pill()).toHaveText('Exported 25,000 rows')
  const lines = readFileSync(path, 'utf8').split('\n')
  expect(lines).toHaveLength(25_002)
  expect(lines[0]).toBe('n,label')
  expect(lines[1]).toBe('1,row 1')
  expect(lines[25_000]).toBe('25000,row 25000')
  // Nothing is left of the file it was written through.
  expect(readdirSync(t.dir).filter((f) => f.includes('.part'))).toEqual([])
})

test('the pill lists the export and shows its file', async () => {
  await pill().click()
  const exports = page.getByRole('dialog', { name: 'Exports' })
  await expect(exports.getByRole('listitem')).toHaveText(/big\.csv.*25,000 rows/)
  await exports.getByRole('button', { name: /^Show in/ }).click()
  expect(await t.app.evaluate(() => (globalThis as unknown as { shown: string[] }).shown)).toEqual([
    join(t.dir, 'big.csv')
  ])
  await exports.getByRole('button', { name: 'Clear' }).click()
  await expect(pill()).toHaveCount(0)
})

test('CSV quotes what needs it and tells NULL from an empty string', async () => {
  const path = join(t.dir, 'odd.csv')
  await saveTo(path)
  await exportFromMenu('odd', 'CSV…')
  await expect(pill()).toHaveText('Exported 4 rows')
  expect(readFileSync(path, 'utf8')).toBe(
    'id,note,data\n1,"a,b ""q""",0x00ff\n2,,\n3,"",0x\n4,"two\nlines",\n'
  )
})

test('SQL inserts name the table and read back as the same values', async () => {
  const path = join(t.dir, 'odd.sql')
  await saveTo(path)
  await exportFromMenu('odd', 'SQL inserts…')
  await expect(pill()).toHaveText('Exported 4 rows')
  expect(readFileSync(path, 'utf8')).toBe(
    'insert into "odd" ("id", "note", "data") values\n' +
      "  (1, 'a,b \"q\"', X'00ff'),\n" +
      '  (2, NULL, NULL),\n' +
      "  (3, '', X''),\n" +
      "  (4, 'two\nlines', NULL);\n"
  )
})

test('a table tab exports the rows that pass its filter, as JSON', async () => {
  await table('books').dblclick()
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Filter column' }).click()
  await page.getByRole('option', { name: 'author_id' }).click()
  await page.getByLabel('Filter value').fill('2')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByRole('gridcell', { name: 'The Dispossessed' })).toHaveCount(0)

  const path = join(t.dir, 'books.json')
  await saveTo(path)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await menu().getByRole('menuitem', { name: 'JSON…' }).click()
  await expect(pill()).toHaveText('Exported 2 rows')
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([
    { id: 2, title: 'Kindred', author_id: 2 },
    { id: 3, title: "Lilith's Brood", author_id: 2 }
  ])
})

test('a query’s result exports the rows it shows', async () => {
  await table('authors').click({ button: 'right' })
  await menu()
    .getByRole('menuitem', { name: /^SQL: Select top/ })
    .click()
  // No result yet, so nothing to export.
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('gridcell', { name: 'Octavia E. Butler' })).toBeVisible()

  const path = join(t.dir, 'authors.sql')
  await saveTo(path)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await menu().getByRole('menuitem', { name: 'SQL inserts…' }).click()
  await expect(pill()).toHaveText('Exported 2 rows')
  expect(readFileSync(path, 'utf8')).toBe(
    'insert into "table_name" ("id", "name") values\n' +
      "  (1, 'Ursula K. Le Guin'),\n" +
      "  (2, 'Octavia E. Butler');\n"
  )
})

test('cancelling the Save dialog exports nothing', async () => {
  await pill().click()
  await page.getByRole('dialog', { name: 'Exports' }).getByRole('button', { name: 'Clear' }).click()
  await saveTo(null)
  await exportFromMenu('big', 'JSON…')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(pill()).toHaveCount(0)
  expect(existsSync(join(t.dir, 'big.json'))).toBe(false)
})

test('a file that can’t be written says why', async () => {
  await saveTo(join(t.dir, 'no-such-folder', 'big.csv'))
  await exportFromMenu('big', 'CSV…')
  await expect(pill()).toHaveText('Export failed')
  await pill().click()
  await expect(page.getByRole('dialog', { name: 'Exports' })).toContainText('ENOENT')
  await page.keyboard.press('Escape')
})

test('closing the query tab leaves nothing unsaved behind', async () => {
  // The SELECT a menu put in the tab is what it opened with, so it closes without a prompt.
  await page.getByRole('tab', { name: /Query/ }).click({ button: 'right' })
  await menu()
    .getByRole('menuitem', { name: /^Close$|^Close( \W|$)/ })
    .first()
    .click()
  await expect(page.getByRole('tab', { name: /Query/ })).toHaveCount(0)
})
