import { execFileSync } from 'node:child_process'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// Previews of a change to the tables, on SQLite: of a table's unsaved edits in the Structure view,
// and of a script in a query tab, which runs and is rolled back. Neither leaves anything changed.

let t: TestApp
let page: Page
let file: string

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  file = makeDatabase(t.dir, 'create table drafts (id integer primary key, body text);')
  await connectSqlite(page, file)
})
test.afterAll(async () => {
  await t.close()
})

function sql(query: string): string {
  return execFileSync(SQLITE3, [file, query], { encoding: 'utf8' }).trim()
}
const schema = (): string => sql('select group_concat(sql, char(10)) from sqlite_master')

const box = (name: RegExp): Locator => page.getByRole('group', { name })
const row = (table: RegExp, name: RegExp): Locator => box(table).getByRole('listitem', { name })
const counts = (): Locator => page.getByRole('status', { name: 'What would change' })
const show = (side: 'Before' | 'Changes' | 'After'): Promise<void> =>
  page.getByRole('radio', { name: side, exact: true }).click()

test('the Structure view previews its unsaved changes without running them', async () => {
  const was = schema()
  await page.getByRole('treeitem', { name: /^books\b/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View structure' }).click()
  await page.getByLabel('Column 2 name').fill('name')
  await page.getByRole('button', { name: 'Add a column' }).click()
  await page.getByLabel('Column 4 name').fill('pages')
  await page.getByLabel('Column 4 type').fill('integer')
  await page.getByRole('button', { name: 'Preview', exact: true }).click()

  await expect(page.getByRole('tab', { name: 'Preview: books' })).toBeVisible()
  await expect(counts()).toHaveText('1 column added · 1 column changed')
  // Among the changes, both names of the renamed column, and the new one marked.
  await expect(box(/^books, changed$/)).toBeVisible()
  await expect(row(/^books/, /^title → name .*renamed from title/)).toBeVisible()
  await expect(row(/^books/, /^pages integer, added/)).toBeVisible()
  // The tables its foreign keys join it to are drawn around it.
  await expect(box(/^authors$/)).toBeVisible()

  await show('Before')
  await expect(row(/^books/, /^title TEXT$/)).toBeVisible()
  await expect(row(/^books/, /^pages/)).toHaveCount(0)
  await show('After')
  await expect(row(/^books/, /^name TEXT$/)).toBeVisible()
  await expect(row(/^books/, /^pages integer$/)).toBeVisible()

  expect(schema()).toBe(was)
  // Previewing again from the same tab uses the same preview tab.
  await page.getByRole('tab', { name: /^books/ }).click()
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Preview: books' })).toHaveCount(1)
})

test.describe('a script', () => {
  let editor: Locator
  const status = (): Locator =>
    page.getByRole('status').filter({ hasNot: page.locator('[aria-label]') })

  test.beforeAll(async () => {
    await page
      .getByRole('button', { name: /^New query/ })
      .first()
      .click()
    editor = page.locator('.cm-content:visible').first()
  })

  async function type(text: string): Promise<void> {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(text)
  }
  const preview = (): Promise<void> =>
    page.getByRole('button', { name: 'Preview', exact: true }).click()

  test('is tried and rolled back, and its changes drawn', async () => {
    const was = schema()
    await type(
      [
        'BEGIN;',
        'alter table books add column pages integer;',
        'create table reviews (id integer primary key, book_id integer references books(id), stars integer);',
        'drop table drafts;',
        "insert into authors (name) values ('N. K. Jemisin');",
        'COMMIT;'
      ].join('\n')
    )
    await preview()
    const tab = page.getByRole('tab', { name: /^Preview: Query/ })
    await expect(tab).toBeVisible()
    await expect(counts()).toHaveText('1 table added · 1 table removed · 1 column added')
    await expect(box(/^reviews, new$/)).toBeVisible()
    await expect(box(/^drafts, dropped$/)).toBeVisible()
    await expect(row(/^books/, /^pages INTEGER, added/)).toBeVisible()
    await expect(
      page.getByText(/4 statements ran in a transaction that was rolled back/)
    ).toBeVisible()

    await show('Before')
    await expect(box(/^reviews/)).toHaveCount(0)
    await expect(box(/^drafts$/)).toBeVisible()
    await show('After')
    await expect(box(/^drafts/)).toHaveCount(0)
    await expect(box(/^reviews$/)).toBeVisible()

    // None of it happened.
    expect(schema()).toBe(was)
    expect(sql('select count(*) from authors')).toBe('2')
    await page.getByRole('button', { name: /^Close Preview: Query/ }).click()
  })

  test('that fails says which statement, and opens no preview', async () => {
    const was = schema()
    await type(
      'alter table books add column pages integer;\nalter table nowhere add column x integer;'
    )
    await preview()
    await expect(status()).toHaveText(/^Statement 2 failed, on line 2: .*nowhere/)
    await expect(page.getByRole('tab', { name: /^Preview: Query/ })).toHaveCount(0)
    expect(schema()).toBe(was)
  })

  test('that only changes rows says no table would change', async () => {
    await type("delete from books; insert into authors (name) values ('x');")
    await preview()
    await expect(status()).toHaveText('2 statements ran and changed no table. Rolled back.')
    expect(sql('select count(*) from books')).toBe('3')
    expect(sql('select count(*) from authors')).toBe('2')
  })

  test('with a ROLLBACK of its own is refused, and nothing runs', async () => {
    await type('delete from books;\nrollback;\ndelete from authors;')
    await preview()
    await expect(status()).toHaveText(/has a ROLLBACK/)
    expect(sql('select count(*) from books')).toBe('3')
    expect(sql('select count(*) from authors')).toBe('2')
    // Nor one that would leave SQLite nothing to undo a cancelled preview with.
    await type('pragma journal_mode = memory;\ndelete from books;')
    await preview()
    await expect(status()).toHaveText(/has a PRAGMA/)
    expect(sql('select count(*) from books')).toBe('3')
  })
})
