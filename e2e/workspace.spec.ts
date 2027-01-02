import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, tooltip, type TestApp } from './app'

let t: TestApp
let page: Page

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(page, makeDatabase(t.dir))
})
test.afterAll(async () => {
  await t.close()
})

// A table in the sidebar (a view's name ends in "view").
const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}`) })

const menu = (): Locator => page.getByRole('menu').last()
// A menu item by its label (its accessible name may go on with a shortcut, like ⌘\).
const item = (name: string): Locator =>
  menu().getByRole('menuitem', {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\W|$)`)
  })

test('the sidebar lists the tables, with tooltips on its views', async () => {
  for (const name of ['authors', 'books', 'titles']) await expect(table(name)).toBeVisible()

  const saved = page.getByRole('tab', { name: 'Saved queries' })
  await saved.hover()
  await expect(tooltip(page)).toHaveText('Saved queries')
  await saved.click()
  await expect(saved).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('tab', { name: 'Tables' }).click()
  await expect(table('books')).toBeVisible()

  await page.getByRole('button', { name: 'Reload tables' }).hover()
  await expect(tooltip(page)).toHaveText('Reload tables')
})

test("a table's menu opens its data", async () => {
  await table('books').click({ button: 'right' })
  await expect(menu().getByRole('menuitem')).toHaveText([
    'View data',
    'View structure',
    'ER Diagram',
    'Copy name',
    /^SQL: Select top/,
    'SQL: Create table',
    'Export',
    'Import from CSV…',
    'Maintenance',
    'Truncate…',
    'Drop table…'
  ])
  // Escape closes it.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  await table('books').click({ button: 'right' })
  await item('View data').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /books/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('status')).toHaveText(/Rows 1–3/)
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
})

test("a view's menu has no ER diagram or truncate", async () => {
  await table('titles').click({ button: 'right' })
  await expect(menu().getByRole('menuitem')).toHaveText([
    'View data',
    'View structure',
    'Copy name',
    /^SQL: Select top/,
    'Export',
    'Drop view…'
  ])
  await page.keyboard.press('Escape')
})

test('the table tab switches between data and structure', async () => {
  await page.getByText('Structure', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Structure', exact: true })).toBeChecked()
  await expect(page.getByLabel('Column 3 name')).toHaveValue('author_id')
  await page.getByText('Data', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Data', exact: true })).toBeChecked()
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
})

test('the filter bar filters rows by a column', async () => {
  const column = page.getByRole('combobox', { name: 'Filter column' })
  await expect(column).toHaveText(/id/)
  await column.click()
  await expect(page.getByRole('option')).toHaveText(['id', 'title', 'author_id'])
  await page.getByRole('option', { name: 'author_id' }).click()
  await expect(column).toHaveText(/author_id/)

  const operator = page.getByRole('combobox', { name: 'Filter operator' })
  await expect(operator).toHaveText(/=/)
  await page.getByLabel('Filter value').fill('2')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByRole('status')).toHaveText(/Rows 1–2/)
  await expect(page.getByRole('gridcell', { name: 'The Dispossessed' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByRole('status')).toHaveText(/Rows 1–3/)
})

test("a cell's menu sets it to NULL and undoes it", async () => {
  const cell = page.getByRole('gridcell', { name: 'Kindred' })
  await cell.click({ button: 'right' })
  await expect(menu().getByRole('menuitem')).toHaveText([
    'Copy value',
    'Set to NULL',
    'Undo change',
    'Delete row'
  ])
  await expect(item('Undo change')).toHaveAttribute('aria-disabled', 'true')
  await item('Set to NULL').click()
  await expect(page.getByText('1 row changed')).toBeVisible()

  await page.getByRole('gridcell', { name: 'NULL' }).click({ button: 'right' })
  await expect(item('Set to NULL')).toHaveAttribute('aria-disabled', 'true')
  await item('Undo change').click()
  await expect(page.getByText('1 row changed')).toHaveCount(0)
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
})

test("a tab's menu splits, maximizes and closes", async () => {
  const tabs = page.getByRole('tab', { name: /books/ })
  await tabs.first().click({ button: 'right' })
  await expect(item('Close others')).toHaveAttribute('aria-disabled', 'true')
  await item('Split right').click()
  await expect(tabs).toHaveCount(2)

  await tabs.last().click({ button: 'right' })
  await item('Maximize pane').click()
  // The other pane is hidden (and so out of role queries).
  await expect(tabs).toHaveCount(1)

  await tabs.last().click({ button: 'right' })
  await item('Restore panes').click()
  await expect(tabs).toHaveCount(2)

  await tabs.last().click({ button: 'right' })
  await item('Close').click()
  await expect(tabs).toHaveCount(1)
})

test('an ER diagram shows a table and those it links to, or all of them', async () => {
  await table('authors').click({ button: 'right' })
  await item('ER Diagram').click()
  // Hidden where the pane is narrow, as it is inside a Windows window's borders.
  await expect(page.getByText('2 tables')).toBeAttached()
  await expect(page.getByRole('radio', { name: 'Related', exact: true })).toBeChecked()
  await page.getByText('All tables', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'All tables', exact: true })).toBeChecked()

  await page.getByRole('button', { name: 'Reset layout' }).hover()
  await expect(tooltip(page)).toHaveText(/Lay the tables out again/)
})

test('the line over a result says what the statement did to its rows', async () => {
  await page
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
  const editor = page.locator('.cm-content').last()
  const run = async (sql: string): Promise<void> => {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(sql)
    await page.getByRole('button', { name: /^Run/ }).click()
  }
  await run("insert into books (id, title) values (90, 'Dawn')")
  await expect(page.getByText(/^1 row added in /)).toBeVisible()
  await run("update books set title = 'Wild Seed' where id = 90 returning title")
  await expect(page.getByText(/^1 row updated in /)).toBeVisible()
  await expect(page.getByRole('gridcell', { name: 'Wild Seed' })).toBeVisible()
  await run('delete from books where id = 90 returning id, title')
  await expect(page.getByText(/^1 row deleted in /)).toBeVisible()
  await expect(page.getByRole('gridcell', { name: 'Wild Seed' })).toBeVisible()
  await run('select title from books where id = 2')
  await expect(page.getByText(/^1 row in /)).toBeVisible()

  // A script says it of each statement, and the history of a run.
  await run('delete from books where id = 91 returning id; select 1')
  await page.getByRole('tab', { name: 'Statements' }).click()
  await expect(page.getByRole('button', { name: '0 rows deleted' })).toBeVisible()
  await page.getByRole('tab', { name: 'Recent queries' }).click()
  const recent = page.getByRole('listbox', { name: 'Recent queries' })
  for (const summary of ['1 row added', '1 row updated', '1 row deleted']) {
    await expect(recent.getByText(summary)).toBeVisible()
  }
  await page.getByRole('tab', { name: 'Tables' }).click()
})

test('the connection menu shows its submenus and disconnects', async () => {
  const bar = page.getByRole('button', { name: /^Connection: / })
  await bar.click()
  await expect(menu().getByRole('menuitem')).toHaveText([
    'Disconnect',
    'Edit connection',
    'Server tools',
    'Switch connection'
  ])
  await item('Switch connection').hover()
  await expect(page.getByRole('menuitem', { name: 'No other saved connections' })).toHaveAttribute(
    'aria-disabled',
    'true'
  )
  await expect(page.getByRole('menuitem', { name: 'All connections…' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  await bar.click()
  await page.getByRole('menuitem', { name: 'Disconnect' }).click()
  await expect(page.getByRole('combobox', { name: 'Type' })).toBeVisible()
})
