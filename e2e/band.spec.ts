import { expect, test, type Locator, type Page } from '@playwright/test'
import { chooseMenu, connectSqlite, launch, makeDatabase, type TestApp } from './app'

// On macOS the page's top band is the window's title bar, and some blank space under it moves the
// window as well. A test can't move a window, so these check the areas the page marks for it. A
// control in one would get no clicks.

test.skip(process.platform !== 'darwin', 'only macOS windows have the band')

let t: TestApp
let page: Page

test.beforeAll(async () => {
  t = await launch()
  page = t.page
})
test.afterAll(async () => {
  await t.close()
})

// Whether each point moves the window, worked out as Electron does: by the boxes of the marked
// elements in document order, a later one over an earlier, whether or not they can be seen.
function movesAt(points: { x: number; y: number }[]): Promise<boolean[]> {
  return page.evaluate((points) => {
    const boxes = [...document.querySelectorAll('*')].map((el) => ({
      region: getComputedStyle(el).getPropertyValue('-webkit-app-region'),
      r: el.getBoundingClientRect()
    }))
    return points.map(({ x, y }) => {
      const over = boxes.filter(
        ({ region, r }) =>
          region !== 'none' && x >= r.left && x < r.right && y >= r.top && y < r.bottom
      )
      return over.at(-1)?.region === 'drag'
    })
  }, points)
}

// The controls showing whose middle moves the window.
async function caught(): Promise<string[]> {
  const controls = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button, input, [role=separator], [role=treeitem], [role=gridcell]'
      )
    ].flatMap((el) => {
      const r = el.getBoundingClientRect()
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
      const name = el.getAttribute('aria-label') ?? el.textContent ?? ''
      return el.contains(document.elementFromPoint(x, y)) ? [{ name, x, y }] : []
    })
  )
  expect(controls.length).toBeGreaterThan(5)
  const moves = await movesAt(controls)
  return controls.filter((_, i) => moves[i]).map((c) => c.name)
}

const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true })
const button = (name: string): Locator => page.getByRole('button', { name, exact: true })

test('the connect screen moves the window by its band and the blank space around the form', async () => {
  await expect(page.getByRole('heading', { name: 'New connection' })).toBeVisible()
  const width = await page.evaluate(() => innerWidth)
  const across = Array.from({ length: width / 4 }, (_, i) => ({ x: i * 4, y: 20 }))
  expect(await movesAt(across)).not.toContain(false)
  expect(
    await movesAt([
      { x: 100, y: 56 }, // Saved connections
      { x: 100, y: 500 }, // under the list
      { x: 400, y: 56 }, // New connection
      { x: 1000, y: 500 } // beside the form
    ])
  ).toEqual([true, true, true, true])
  expect(await caught()).toEqual([])
})

test('the blank part of the tab row moves the window, but for a tab dropped there', async () => {
  await connectSqlite(page, makeDatabase(t.dir))
  for (const name of ['authors', 'books'])
    await page.getByRole('treeitem', { name: new RegExp(`^${name}`) }).dblclick()
  await expect(tab('books')).toBeVisible()
  const plus = (await button('New query').first().boundingBox())!
  const blank = { x: plus.x + 200, y: plus.y + 10 }
  expect(await movesAt([blank])).toEqual([true])
  expect(await caught()).toEqual([])

  const from = (await tab('authors').boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 10)
  await page.mouse.down()
  await page.mouse.move(blank.x, blank.y, { steps: 5 })
  expect(await movesAt([blank])).toEqual([false])
  await page.mouse.up()
  await expect(page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab')).toHaveText([
    'books',
    'authors'
  ])
  expect(await movesAt([blank])).toEqual([true])
})

test('only the panes along the top move the window', async () => {
  await button('Split right').click({ modifiers: ['Alt'] })
  const rows = page.getByRole('button', { name: 'New query', exact: true })
  await expect(rows).toHaveCount(2)
  const [top, below] = [(await rows.nth(0).boundingBox())!, (await rows.nth(1).boundingBox())!]
  expect(below.y).toBeGreaterThan(top.y + 100)
  expect(await movesAt([top, below].map((r) => ({ x: r.x + 200, y: r.y + 10 })))).toEqual([
    true,
    false
  ])
  expect(await caught()).toEqual([])
})

test('an open dialog leaves the band free', async () => {
  await chooseMenu(t.app, 'Command Palette…')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // Its backdrop is as big as the window, so it must not be marked no-drag as the dialog is.
  const region = (pseudo?: string): Promise<string> =>
    dialog.evaluate(
      (el, pseudo) => getComputedStyle(el, pseudo).getPropertyValue('-webkit-app-region'),
      pseudo
    )
  expect(await region()).toBe('no-drag')
  expect(await region('::backdrop')).toBe('none')
})
