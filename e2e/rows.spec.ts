import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// Adding and deleting rows in a table tab, which Save applies with the changed cells.

let t: TestApp
let page: Page

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(
    page,
    makeDatabase(
      t.dir,
      `create table tags (id integer primary key, name text not null unique, kind text default 'plain', note text);
       insert into tags (name, note) values ('red', 'warm'), ('blue', 'cool'), ('green', null);
       create table log (line text, at text default 'now');
       insert into log (line) values ('first');
       create table empty (id integer primary key, name text);
       create table days (id integer primary key, name text);
       insert into days (name) with recursive n(i) as (select 1 union all select i + 1 from n where i < 100)
         select 'day ' || i from n;`
    )
  )
})
test.afterAll(async () => {
  await t.close()
})

const button = (name: string): Locator => page.getByRole('button', { name, exact: true })
const cell = (name: string): Locator => page.getByRole('gridcell', { name, exact: true })
const row = (text: string): Locator => page.getByRole('row').filter({ hasText: text })
const status = (): Locator => page.getByRole('status')

async function open(name: string): Promise<void> {
  await page.getByRole('treeitem', { name: new RegExp(`^${name}`) }).dblclick()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect(button('Add row')).toBeEnabled()
}

// Adds a row and types into the cell it starts editing.
async function add(text: string): Promise<void> {
  await button('Add row').click()
  await expect(page.getByRole('textbox', { name: 'Input Editor' })).toBeFocused()
  await page.keyboard.type(text)
}

// The app's error dialogs from now on, answered at once.
async function catchErrors(): Promise<() => Promise<string[]>> {
  await t.app.evaluate(({ dialog }) => {
    const shown: string[] = []
    ;(globalThis as unknown as { shown: string[] }).shown = shown
    dialog.showMessageBox = ((...args: unknown[]) => {
      const options = args.at(-1) as { message?: string; detail?: string }
      shown.push(`${options.message}\n${options.detail}`)
      return Promise.resolve({ response: 0, checkboxChecked: false })
    }) as unknown as typeof dialog.showMessageBox
  })
  return () => t.app.evaluate(() => (globalThis as unknown as { shown: string[] }).shown)
}

test('a new row is filled in, and nothing is saved until Save', async () => {
  await open('tags')
  await expect(button('Delete row')).toBeDisabled()
  // The first cell outside the primary key is being edited; Tab goes on to the next.
  await add('yellow')
  await expect(page.getByText('1 row added')).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.type('bright')
  await page.keyboard.press('Enter')
  await expect(row('yellow')).toContainText('DEFAULT')
  await expect(row('yellow')).toContainText('bright')

  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(status()).toHaveText(/Rows 1–3/)
  await expect(row('yellow')).toBeVisible()

  await button('Save').click()
  await expect(page.getByText('1 row added')).toHaveCount(0)
  await expect(status()).toHaveText(/Rows 1–4/)
  await expect(row('yellow')).toContainText('4')
  await expect(row('yellow')).toContainText('plain')
})

test('keys typed while the page is busy opening a cell are all kept', async () => {
  await open('tags')
  await add('grey')
  // As on a busy page, what is put off until later waits: the grid once selected the text then,
  // so the next key replaced what had been typed.
  const later = await page.evaluateHandle(() => {
    const real = window.setTimeout
    const waiting: (() => void)[] = []
    window.setTimeout = ((run: () => void, ms?: number) =>
      ms ? real(run, ms) : waiting.push(run)) as typeof window.setTimeout
    return (): number => {
      window.setTimeout = real
      waiting.forEach((run) => run())
      return waiting.length
    }
  })
  await page.keyboard.press('Tab')
  await page.keyboard.type('br')
  expect(await later.evaluate((run) => run())).toBeGreaterThan(0)
  await page.keyboard.type('ight')
  await page.keyboard.press('Enter')
  await expect(row('grey')).toContainText('bright')
  await button('Discard').click()
  await expect(row('grey')).toHaveCount(0)
})

test('a deleted row is marked, can be restored, and goes on Save', async () => {
  await cell('blue').click()
  await button('Delete row').click()
  await expect(page.getByText('1 row deleted')).toBeVisible()
  await expect(cell('blue')).toHaveCSS('text-decoration-line', 'line-through')
  // It can't be edited.
  await cell('blue').dblclick()
  await expect(page.getByRole('gridcell').getByRole('textbox')).toHaveCount(0)

  await button('Restore row').click()
  await expect(page.getByText('1 row deleted')).toHaveCount(0)
  await expect(cell('blue')).toHaveCSS('text-decoration-line', 'none')

  await cell('blue').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete row' }).click()
  await button('Save').click()
  await expect(status()).toHaveText(/Rows 1–3/)
  await expect(cell('blue')).toHaveCount(0)
})

test('Save applies all three kinds together', async () => {
  await cell('red').click()
  await button('Delete row').click()
  await cell('green').dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('teal')
  await page.keyboard.press('Enter')
  // The deleted row's unique name goes to the new one.
  await add('red')
  await page.keyboard.press('Enter')
  await expect(page.getByText('1 row added, 1 changed, 1 deleted')).toBeVisible()
  await button('Save').click()
  await expect(button('Save')).toHaveCount(0)
  await expect(status()).toHaveText(/Rows 1–3/)
  await expect(row('teal')).toContainText('3')
  await expect(row('red')).toContainText('5')
})

test('Review SQL shows what Save will run, and saves from there', async () => {
  const review = page.getByRole('dialog', { name: 'Changes to “tags”' })
  await cell('teal').dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type("o'teal?")
  await page.keyboard.press('Enter')
  await button('Review SQL…').click()
  await expect(review.getByLabel('SQL to run')).toHaveText(
    `begin;\n\nupdate "tags" set "name" = 'o''teal?' where "id" = 3;\n\ncommit;\n`
  )
  // Cancel runs nothing and keeps the change.
  await review.getByRole('button', { name: 'Cancel' }).click()
  await expect(review).toHaveCount(0)
  await expect(page.getByText('1 row changed')).toBeVisible()

  await button('Review SQL…').click()
  await review.getByRole('button', { name: 'Save' }).click()
  await expect(review).toHaveCount(0)
  await expect(button('Save')).toHaveCount(0)
  await expect(row("o'teal?")).toContainText('3')

  // Put back, for the tests after.
  await cell("o'teal?").dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('teal')
  await page.keyboard.press('Enter')
  await button('Save').click()
  await expect(button('Save')).toHaveCount(0)
})

test('a refused row saves nothing and says which', async () => {
  const errors = await catchErrors()
  await cell('teal').click()
  await button('Delete row').click()
  await add('yellow')
  await page.keyboard.press('Enter')
  await button('Save').click()
  await expect.poll(errors).toHaveLength(1)
  expect((await errors())[0]).toContain('New row 1: UNIQUE constraint failed: tags.name')
  await expect(page.getByText('1 row added, 1 deleted')).toBeVisible()

  await button('Discard').click()
  await expect(button('Save')).toHaveCount(0)
  await expect(page.getByRole('row').filter({ hasText: 'yellow' })).toHaveCount(1)
  await expect(cell('teal')).toHaveCSS('text-decoration-line', 'none')
})

test('a new row can be cleared, set to NULL and deleted', async () => {
  await add('pink')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  await cell('DEFAULT').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Set to NULL' }).click()
  await expect(cell('DEFAULT')).toHaveCount(0)
  await row('pink').getByRole('gridcell').nth(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Clear value' }).click()
  await expect(cell('DEFAULT')).toHaveCount(1)
  await button('Delete row').click()
  await expect(cell('pink')).toHaveCount(0)
  await expect(button('Save')).toHaveCount(0)
})

test('a table without a primary key, or without rows, takes new ones', async () => {
  await open('log')
  await expect(page.getByText('No primary key: rows can only be added')).toBeVisible()
  await cell('first').click()
  await expect(button('Delete row')).toBeDisabled()
  await add('second')
  await page.keyboard.press('Enter')
  await button('Save').click()
  await expect(status()).toHaveText(/Rows 1–2/)
  await expect(row('second')).toContainText('now')

  await open('empty')
  await add('')
  await page.keyboard.press('Escape')
  await button('Save').click()
  await expect(status()).toHaveText(/Rows 1–1/)
})

test('a new row far below the rows showing is scrolled to and takes the typing', async () => {
  await open('days')
  await expect(cell('day 1')).toBeInViewport()
  await expect(cell('day 100')).toHaveCount(0)
  await add('someday')
  await page.keyboard.press('Enter')
  await expect(row('someday')).toBeInViewport()
  await expect(page.getByText('1 row added')).toBeVisible()
  await button('Discard').click()
})

test('a view takes none', async () => {
  await page.getByRole('treeitem', { name: /^titles/ }).dblclick()
  await expect(page.getByRole('heading', { name: 'titles' })).toBeVisible()
  await expect(cell('Kindred')).toBeVisible()
  await expect(button('Add row')).toHaveCount(0)
  await expect(button('Delete row')).toHaveCount(0)
})
