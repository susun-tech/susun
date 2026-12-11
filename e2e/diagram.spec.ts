import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

let t: TestApp
let page: Page

test.beforeAll(async () => {
  t = await launch()
  page = t.page
  await connectSqlite(page, makeDatabase(t.dir))
  await page.getByRole('treeitem', { name: /^books/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^ER Diagram/ }).click()
})
test.afterAll(async () => {
  await t.close()
})

const diagram = (): Locator => page.getByRole('group', { name: 'ER diagram' })
const box = (name: string): Locator =>
  diagram().getByRole('group', { name: new RegExp(`^${name},`) })
const zoom = (): Locator => page.getByRole('button', { name: 'Zoom to 100%' })
const at = async (name: string): Promise<{ x: number; y: number }> => {
  const rect = await box(name).boundingBox()
  return { x: Math.round(rect!.x), y: Math.round(rect!.y) }
}

test('the diagram shows the tables with their columns, the referenced one on the left', async () => {
  await expect(box('authors')).toHaveAccessibleName('authors, 2 columns')
  await expect(box('books')).toHaveAccessibleName('books, 3 columns')
  await expect(box('books').getByText('author_id')).toBeVisible()
  expect((await at('authors')).x).toBeLessThan((await at('books')).x)
  await expect(zoom()).toHaveText('100%')
})

test('the zoom buttons zoom, and Fit brings the diagram back', async () => {
  const before = await at('books')
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await expect(zoom()).toHaveText('80%')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(zoom()).toHaveText('125%')
  await page.getByRole('button', { name: 'Fit in view' }).click()
  await expect(zoom()).toHaveText('100%')
  expect(await at('books')).toEqual(before)
})

test('scrolling pans, and with Ctrl it zooms', async () => {
  const before = await at('books')
  const frame = (await diagram().boundingBox())!
  await page.mouse.move(frame.x + 40, frame.y + 40)
  await page.mouse.wheel(30, 50)
  await expect.poll(() => at('books')).toEqual({ x: before.x - 30, y: before.y - 50 })
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -200)
  await page.keyboard.up('Control')
  await expect(zoom()).not.toHaveText('100%')
  await page.getByRole('button', { name: 'Fit in view' }).click()
  await expect(zoom()).toHaveText('100%')
})

test('the Lines menu chooses how the lines are drawn', async () => {
  const line = diagram().locator('path').first()
  // Right-angled to begin with: no curve in the path.
  await expect(line).not.toHaveAttribute('d', /C/)
  await page.getByRole('button', { name: 'Lines' }).click()
  await expect(page.getByRole('menuitemradio', { name: /^Right-angled/ })).toBeChecked()
  await page.getByRole('menuitemradio', { name: /^Curved/ }).click()
  await expect(line).toHaveAttribute('d', /C/)

  await page.getByRole('button', { name: 'Lines' }).click()
  await expect(page.getByRole('menuitemradio', { name: /^Curved/ })).toBeChecked()
  await page.getByRole('menuitemradio', { name: /^Right-angled/ }).click()
  await expect(line).not.toHaveAttribute('d', /C/)
})

test('the hand closes while the diagram is held, on the background or a table', async () => {
  const frame = (await diagram().boundingBox())!
  await expect(diagram()).toHaveCSS('cursor', 'grab')
  await page.mouse.move(frame.x + 40, frame.y + 40)
  await page.mouse.down()
  await expect(diagram()).toHaveCSS('cursor', 'grabbing')
  await page.mouse.up()
  await expect(diagram()).toHaveCSS('cursor', 'grab')

  const books = await at('books')
  await page.mouse.move(books.x + 60, books.y + 14)
  await page.mouse.down()
  await expect(box('books')).toHaveCSS('cursor', 'grabbing')
  await page.mouse.up()
})

test('a table drags, stays where it was put, and Reset layout puts it back', async () => {
  const before = await at('books')
  await page.mouse.move(before.x + 60, before.y + 14)
  await page.mouse.down()
  await page.mouse.move(before.x + 100, before.y + 60, { steps: 4 })
  await page.mouse.move(before.x + 180, before.y + 104, { steps: 4 })
  await page.mouse.up()
  expect(await at('books')).toEqual({ x: before.x + 120, y: before.y + 90 })

  // The place is the tab's: it is back after the tab was away.
  await page.getByRole('button', { name: 'New query' }).click()
  await page.getByRole('tab', { name: /^ER: books/ }).click()
  await expect(box('books')).toBeVisible()
  expect(await at('books')).toEqual({ x: before.x + 120, y: before.y + 90 })

  await page.getByRole('button', { name: 'Reset layout' }).click()
  await expect.poll(() => at('books')).toEqual(before)
})

test('the arrow keys walk between tables, Alt moves one, and Enter opens its data', async () => {
  await box('books').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(box('authors')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(box('books')).toBeFocused()

  const before = await at('books')
  await page.keyboard.press('Alt+ArrowDown')
  expect((await at('books')).y).toBeGreaterThan(before.y)
  expect((await at('books')).x).toBe(before.x)

  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'books', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  )
})
