import { execFileSync } from 'node:child_process'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// Changing a table's structure, and making a new table, in the Structure view, on SQLite: the SQL
// shows before it runs, and the database ends up as shown.

let t: TestApp
let page: Page
let file: string

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  file = makeDatabase(t.dir, 'create index books_by_author on books (author_id);')
  await connectSqlite(page, file)
})
test.afterAll(async () => {
  await t.close()
})

function sql(query: string): string {
  return execFileSync(SQLITE3, [file, query], { encoding: 'utf8' }).trim()
}

const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) })
const columns = (): Locator => page.getByRole('table', { name: 'Columns' })
const review = (): Locator => page.getByRole('dialog', { name: /^(Change|Create) “/ })

async function openStructure(name: string): Promise<void> {
  await table(name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View structure' }).click()
  await expect(columns()).toBeVisible()
}

test('a view’s structure shows its columns and can’t be changed', async () => {
  await openStructure('titles')
  await expect(page.getByLabel('Column 1 name')).toHaveValue('title')
  await expect(page.getByLabel('Column 1 name')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Add a column' })).toHaveCount(0)
})

test('renaming and adding columns runs in place, keeping the rows and the view', async () => {
  await openStructure('books')
  await page.getByLabel('Column 2 name').fill('name')
  await page.getByRole('button', { name: 'Add a column' }).click()
  await page.getByLabel('Column 4 name').fill('pages')
  await page.getByLabel('Column 4 type').fill('integer')
  await expect(page.getByText('Changes not run yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  await expect(review().getByLabel('SQL to run')).toHaveText(
    'begin;\n\n' +
      'alter table "books" rename column "title" to "name";\n\n' +
      'alter table "books" add column "pages" integer;\n\n' +
      'commit;\n'
  )
  await review().getByRole('button', { name: 'Run' }).click()
  await expect(review()).toHaveCount(0)
  await expect(page.getByText('Changes not run yet.')).toHaveCount(0)
  await expect(page.getByLabel('Column 2 name')).toHaveValue('name')
  expect(sql('select name from books order by id')).toBe(
    "The Dispossessed\nKindred\nLilith's Brood"
  )
  // SQLite renames the column in the view too.
  expect(sql('select count(*) from titles')).toBe('3')
})

test('changing a column rebuilds the table, keeping its rows, index and foreign key, or nothing', async () => {
  await page.getByLabel('Column 4 not null').check()
  await page.getByLabel('Column 4 default').fill('0')
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  await expect(review()).toContainText('the table is made again')
  await expect(review().getByLabel('SQL to run')).toContainText(
    'create index "books_by_author" on "books" ("author_id")'
  )
  // The rows have no pages yet, which NOT NULL refuses: nothing changes.
  await review().getByRole('button', { name: 'Rebuild table' }).click()
  await expect(review().getByRole('alert')).toHaveText(
    /^Statement 2 failed: NOT NULL constraint failed: susun_new_books\.pages/
  )
  expect(sql("select count(*) from sqlite_master where name like 'susun_new%'")).toBe('0')
  expect(sql('select count(*) from books')).toBe('3')
  await review().getByRole('button', { name: 'Cancel' }).click()

  sql('update books set pages = 100')
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  await review().getByRole('button', { name: 'Rebuild table' }).click()
  await expect(review()).toHaveCount(0)
  expect(sql('select count(*), sum(pages) from books')).toBe('3|300')
  expect(sql("select name from sqlite_master where type = 'index' and tbl_name = 'books'")).toBe(
    'books_by_author'
  )
  expect(sql('select "table", "from" from pragma_foreign_key_list(\'books\')')).toBe(
    'authors|author_id'
  )
  expect(
    sql("select \"notnull\", dflt_value from pragma_table_info('books') where name = 'pages'")
  ).toBe('1|0')
})

test('a problem shows before any SQL, and Discard drops the changes', async () => {
  await page.getByLabel('Column 3 name').fill('name')
  await expect(page.getByText('Two columns are named “name”.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Review SQL…' })).toBeDisabled()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByLabel('Column 3 name')).toHaveValue('author_id')
})

test('a column’s type lists every type from its chevron, and those that match while typing', async () => {
  // While open, the list is named after the field too.
  const field = page.getByRole('combobox', { name: 'Column 2 type', exact: true })
  const options = page.getByRole('option')
  // The rebuild above wrote the types as SQLite's own, in capitals.
  await expect(field).toHaveValue('TEXT')
  // With a type already in the field, the chevron still shows them all.
  await page.getByRole('button', { name: 'Types for column 2' }).click()
  await expect(options).toHaveText(['INTEGER', 'REAL', 'TEXT', 'BLOB', 'NUMERIC'])
  await field.fill('int')
  await expect(options).toHaveText(['INTEGER'])
  await options.first().click()
  await expect(field).toHaveValue('INTEGER')
  // A type of its own is kept, with no list.
  await field.fill('varchar(40)')
  await expect(options).toHaveCount(0)
  await expect(field).toHaveValue('varchar(40)')
  // Choosing the type it has in other capitals keeps it as typed, so nothing changes.
  await field.fill('text')
  await expect(options).toHaveText(['TEXT'])
  await options.first().click()
  await expect(field).toHaveValue('text')
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(field).toHaveValue('TEXT')
})

test('a new table is made, then listed and opened as itself', async () => {
  await page.getByRole('button', { name: 'New table' }).click()
  await expect(page.getByRole('heading', { name: 'New table' })).toBeVisible()
  await page.getByLabel('Table name').fill('tags')
  await page.getByRole('button', { name: 'Add a column' }).click()
  await page.getByLabel('Column 2 name').fill('label')
  await page.getByLabel('Column 2 not null').check()
  await page.getByRole('button', { name: 'Add a foreign key' }).click()
  await page.getByLabel('Foreign key 1 columns').fill('id')
  await page.getByLabel('Foreign key 1 refers to').click()
  await page.getByRole('option', { name: 'books' }).click()
  await page.getByLabel('Foreign key 1 referenced columns').fill('id')
  await page.getByLabel('Foreign key 1 on delete').click()
  await page.getByRole('option', { name: 'Cascade' }).click()
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  await expect(review().getByLabel('SQL to run')).toHaveText(
    'begin;\n\n' +
      'create table "tags" (\n' +
      '  "id" INTEGER primary key autoincrement not null,\n' +
      '  "label" TEXT not null,\n' +
      '  foreign key ("id") references "books" ("id") on delete cascade\n' +
      ');\n\n' +
      'commit;\n'
  )
  await review().getByRole('button', { name: 'Run' }).click()
  await expect(page.getByRole('heading', { name: 'tags' })).toBeVisible()
  await expect(table('tags')).toBeVisible()
  expect(sql("select count(*) from pragma_table_info('tags')")).toBe('2')
})

test('SQL: Create table opens the table’s own CREATE statement, with its index', async () => {
  // On SQLite that is the statement the table was made with, as SQLite keeps it.
  await table('books').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'SQL: Create table' }).click()
  await expect(page.locator('.cm-content').last()).toContainText('CREATE TABLE "books" (')
  await expect(page.locator('.cm-content').last()).toContainText(
    'create index "books_by_author" on "books" ("author_id");'
  )
})

test('typing a name that passes through another column’s renames only the one typed in', async () => {
  await openStructure('books')
  // `author_id` has an index; typed one key at a time, `name2` is for a moment `name`, column 2's.
  const field = page.getByLabel('Column 3 name')
  await field.click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await field.pressSequentially('name2')
  await expect(page.getByLabel('Column 2 name')).toHaveValue('name')
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  await expect(review().getByLabel('SQL to run')).toHaveText(
    'begin;\n\nalter table "books" rename column "author_id" to "name2";\n\ncommit;\n'
  )
  await review().getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Discard' }).click()
})
