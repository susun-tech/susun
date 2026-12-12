import { execFileSync } from 'node:child_process'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// The Views and routines view on SQLite: views and triggers listed, opened as the script that
// edits them, made from a template, and dropped.

let t: TestApp
let page: Page
let file: string

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  file = makeDatabase(
    t.dir,
    `create table log (what text);
     create trigger book_added after insert on books begin insert into log values (new.title); end;`
  )
  await connectSqlite(page, file)
  await page.getByRole('tab', { name: 'Views and routines' }).click()
})
test.afterAll(async () => {
  await t.close()
})

function sql(query: string): string {
  return execFileSync(SQLITE3, [file, query], { encoding: 'utf8' }).trim()
}

const kind = (name: string): Locator => page.getByRole('list', { name })
const editor = (): Locator => page.locator('.cm-content').last()

async function run(): Promise<void> {
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('button', { name: /^Run/ })).toBeEnabled()
}

test('lists the views and triggers', async () => {
  await expect(kind('Views').getByRole('button')).toHaveText(['titles'])
  await expect(kind('Triggers').getByRole('button')).toHaveText(['book_addedbooks'])
})

test('opens a trigger as the script that replaces it, which runs', async () => {
  await kind('Triggers')
    .getByRole('button', { name: /^book_added/ })
    .click()
  await expect(editor()).toContainText('drop trigger if exists "book_added";')
  await expect(editor()).toContainText('CREATE TRIGGER book_added after insert on books')
  await run()
  sql("insert into books (title) values ('Parable of the Sower')")
  expect(sql('select what from log')).toBe('Parable of the Sower')
})

test('a view made from the template is listed once it runs', async () => {
  await page.getByRole('button', { name: 'New view' }).click()
  await expect(editor()).toContainText('create view "new_view" as')
  await editor().click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.keyboard.type('create view authors_named as select name from authors')
  await run()
  await expect(kind('Views').getByRole('button')).toHaveText(['authors_named', 'titles'])
})

test('drops a view after asking', async () => {
  await t.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({
      response: 0,
      checkboxChecked: false
    })) as typeof dialog.showMessageBox
  })
  await kind('Views').getByRole('button', { name: 'authors_named' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Drop view…' }).click()
  await expect(kind('Views').getByRole('button')).toHaveText(['titles'])
  expect(sql("select count(*) from sqlite_master where name = 'authors_named'")).toBe('0')
})
