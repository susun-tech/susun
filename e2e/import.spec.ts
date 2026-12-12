import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// Importing a CSV file into a table, on SQLite. The Open dialog is replaced, so each test names
// the file it picks.

let t: TestApp
let page: Page
let file: string

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

const MORE = `
  create table people (id integer primary key, name text not null, city text, note text default 'none');
  insert into people values (1, 'First', 'Oslo', 'kept');`

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  file = makeDatabase(t.dir, MORE)
  await connectSqlite(page, file)
})
test.afterAll(async () => {
  await t.close()
})

// The next Open dialog answers with this file, or is cancelled.
async function pick(path: string | null): Promise<void> {
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () =>
      filePath ? { canceled: false, filePaths: [filePath] } : { canceled: true, filePaths: [] }
  }, path)
}

function sql(query: string): string {
  return execFileSync(SQLITE3, [file, query], { encoding: 'utf8' }).trim()
}

const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}`) })
const dialog = (): Locator => page.getByRole('dialog', { name: /^Import into/ })
const pill = (): Locator => page.getByRole('button', { name: /^Import(ed|ing| failed)/ })

async function openImport(name: string, path: string): Promise<void> {
  await pick(path)
  await table(name).click({ button: 'right' })
  await page.getByRole('menu').last().getByRole('menuitem', { name: 'Import from CSV…' }).click()
  await expect(dialog()).toBeVisible()
}

test('a view’s menu offers no import', async () => {
  await table('titles').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Import from CSV…' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a file with a header maps its fields to the columns by name', async () => {
  const path = join(t.dir, 'people.csv')
  writeFileSync(path, '﻿NAME;id;city\r\n"Lee; Ann";2;\r\nBo;3;""\r\n')
  await openImport('people', path)
  // Semicolons were guessed, and the header seen.
  await expect(dialog().getByRole('radio', { name: 'Semicolon' })).toBeChecked()
  await expect(dialog().getByRole('switch', { name: 'First row is column names' })).toBeChecked()
  await expect(dialog().getByRole('combobox', { name: 'Field for id' })).toHaveText(
    /id \(field 2\)/
  )
  await expect(dialog().getByRole('combobox', { name: 'Field for note' })).toHaveText(
    'Not imported'
  )
  const preview = dialog().getByRole('table', { name: 'Preview' })
  await expect(preview.getByRole('row')).toHaveCount(3)
  await expect(preview.getByRole('row').nth(1)).toHaveText('2Lee; AnnNULL')
  await dialog().getByRole('button', { name: 'Import' }).click()
  await expect(dialog()).toHaveCount(0)
  await expect(pill()).toHaveText('Imported 2 rows')
  // An empty field is NULL, "" an empty string, and a column left out gets its default.
  expect(sql('select id, name, quote(city), note from people order by id')).toBe(
    "1|First|'Oslo'|kept\n2|Lee; Ann|NULL|none\n3|Bo|''|none"
  )
})

test('a field can be chosen for a column by hand, and a table tab shows the new rows', async () => {
  await table('people').dblclick()
  await expect(page.getByRole('gridcell', { name: 'Bo' })).toBeVisible()
  const path = join(t.dir, 'plain.csv')
  writeFileSync(path, 'Cal,4\nDee,5\n')
  await openImport('people', path)
  await expect(
    dialog().getByRole('switch', { name: 'First row is column names' })
  ).not.toBeChecked()
  // By position, the first field would go into id.
  await dialog().getByRole('combobox', { name: 'Field for id' }).click()
  await page.getByRole('option', { name: 'Field 2' }).click()
  await dialog().getByRole('combobox', { name: 'Field for name' }).click()
  await page.getByRole('option', { name: 'Field 1' }).click()
  await dialog().getByRole('button', { name: 'Import' }).click()
  await expect(pill()).toHaveText('Imported 2 rows')
  await expect(page.getByRole('gridcell', { name: 'Dee' })).toBeVisible()
  expect(sql('select count(*) from people')).toBe('5')
})

test('a refused row keeps none of the file, and says which line', async () => {
  const path = join(t.dir, 'bad.csv')
  // Line 3 has no name, which the table refuses.
  writeFileSync(path, 'id,name\n6,Eve\n7,\n')
  await openImport('people', path)
  await dialog().getByRole('button', { name: 'Import' }).click()
  await expect(pill()).toHaveText('Import failed')
  await pill().click()
  await expect(page.getByRole('dialog', { name: 'Imports' })).toContainText(
    /lines 2 to 3 was refused: NOT NULL constraint failed/
  )
  await page.keyboard.press('Escape')
  expect(sql('select count(*) from people')).toBe('5')
})

test('a large file goes in, a batch at a time', async () => {
  const path = join(t.dir, 'many.csv')
  const lines = ['id,name']
  for (let i = 100; i < 30100; i++) lines.push(`${i},person ${i}`)
  writeFileSync(path, lines.join('\n'))
  await openImport('people', path)
  await dialog().getByRole('button', { name: 'Import' }).click()
  await expect(pill()).toHaveText('Imported 30,000 rows')
  expect(sql('select count(*), max(id) from people')).toBe('30005|30099')
})

test('Cancel in the dialog imports nothing', async () => {
  const path = join(t.dir, 'one.csv')
  writeFileSync(path, 'id,name\n99999,Zed\n')
  await openImport('people', path)
  await dialog().getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog()).toHaveCount(0)
  expect(sql('select count(*) from people where id = 99999')).toBe('0')
})
