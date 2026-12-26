import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Api } from '@shared/api'
import {
  chooseMenu,
  connectSqlite,
  launch,
  makeDatabase,
  mayShutDown,
  sqlite,
  type TestApp
} from './app'

// The tabs left open on a connection come back when it is next connected to. Each test starts with
// a copy of the app connected to a fresh database, on data of its own.
let t: TestApp
let page: Page
let database: string

test.beforeEach(async () => {
  t = await launch()
  page = t.page
  database = makeDatabase(t.dir)
  await watchDialogs()
  await connectSqlite(page, database)
})
test.afterEach(async () => {
  await t.close()
})

// From now on, message boxes are answered with the button `answer` names (else the first), and
// kept for `asked`, with whether each could be told not to ask again for `couldStop`.
async function watchDialogs(answer = 'Don’t Save'): Promise<void> {
  await t.app.evaluate(({ dialog }, answer) => {
    const global = globalThis as unknown as { asked: string[]; couldStop: boolean[] }
    global.asked = []
    global.couldStop = []
    dialog.showMessageBox = ((...args: unknown[]) => {
      const { message, buttons = [], checkboxLabel } = args.at(-1) as Electron.MessageBoxOptions
      global.asked.push(message)
      global.couldStop.push(checkboxLabel === 'Don’t ask again')
      return Promise.resolve({
        response: Math.max(0, buttons.indexOf(answer)),
        checkboxChecked: false
      })
    }) as unknown as typeof dialog.showMessageBox
  }, answer)
}
const asked = (): Promise<string[]> =>
  t.app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)
const couldStop = (): Promise<boolean[]> =>
  t.app.evaluate(() => (globalThis as unknown as { couldStop: boolean[] }).couldStop)

// Starts the app again on the same data and connects to the same database, once this copy is gone.
async function startAgain(): Promise<void> {
  t = await launch({}, t.dir)
  page = t.page
  await watchDialogs()
  await connectSqlite(page, database)
}

const api = (page: Page, set: Parameters<Api['settings']['set']>[0]): Promise<unknown> =>
  page.evaluate((set) => (window as unknown as { api: Api }).api.settings.set(set), set)

const tab = (name: string | RegExp, on = page): Locator =>
  on.getByRole('main').getByRole('tab', { name })
const editor = (on = page): Locator => on.locator('.cm-content[contenteditable=true]:visible')

async function newQuery(sql: string, on = page): Promise<void> {
  await on
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
  await editor(on).last().click()
  await on.keyboard.type(sql)
}

async function disconnect(): Promise<void> {
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: 'Disconnect' }).click()
  await expect(page.getByRole('combobox', { name: 'Type' })).toBeVisible()
}

test('quitting asks nothing, and the tabs come back in their panes with their SQL', async () => {
  await newQuery('select 6 * 7 as answer')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('gridcell', { name: '42' })).toBeVisible()

  await page.getByRole('treeitem', { name: /^books/ }).dblclick()
  await page.getByLabel('Filter value').fill('2')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByRole('status')).toHaveText(/Rows 1–1/)
  await tab(/books/).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Move to a new pane on the right/ }).click()
  await expect(editor()).toHaveText('select 6 * 7 as answer')

  let quit: string[] = []
  // Read just before the process goes: a question would have been the last thing it did.
  await t.app.evaluate(({ app }) => {
    app.on('will-quit', () => {
      const { asked } = globalThis as unknown as { asked: string[] }
      console.log(`asked:${JSON.stringify(asked)}`)
    })
  })
  t.app.process().stdout?.on('data', (chunk: Buffer) => {
    const line = /asked:(.*)/.exec(chunk.toString())
    if (line) quit = [...quit, line[1]]
  })
  await t.app.close()
  expect(quit).toEqual(['[]'])

  await startAgain()
  await expect(tab('Query 1')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(/books/)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('main').getByRole('tablist')).toHaveCount(2)
  await expect(editor()).toHaveText('select 6 * 7 as answer')
  // The table's filter is on, and its row read again; the query's results aren't kept, or run for.
  await expect(page.getByLabel('Filter value')).toHaveValue('2')
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
  await expect(page.getByRole('gridcell', { name: 'The Dispossessed' })).toHaveCount(0)
  await expect(page.getByRole('gridcell', { name: '42' })).toHaveCount(0)

  // The SQL runs as it is, in a session of its own.
  await editor().click()
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('gridcell', { name: '42' })).toBeVisible()
})

test('disconnecting asks nothing, and closing a tab still asks and forgets it', async () => {
  await newQuery('select 1')
  await newQuery('select 2')
  await disconnect()
  expect(await asked()).toEqual([])

  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 2')
  await tab('Query 2').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Close', exact: false }).first().click()
  await expect(tab('Query 2')).toHaveCount(0)
  expect(await asked()).toEqual(['Do you want to save the changes to “Query 2”?'])

  await disconnect()
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 1')
  await expect(tab('Query 2')).toHaveCount(0)
})

test('tabs come back after the app is killed', async () => {
  await newQuery('select 1 as survivor')
  // They are kept about a second after a change.
  await expect
    .poll(() => {
      const kept = readFileSync(join(t.dir, 'user-data', 'susun.db'))
      return kept.includes('select 1 as survivor')
    })
    .toBe(true)
  const gone = new Promise((resolve) => t.app.process().once('exit', resolve))
  // By its own number: on Windows Playwright starts the app through a shell, which is `process()`.
  process.kill(await t.app.evaluate(() => process.pid), 'SIGKILL')
  await gone
  await startAgain()
  await expect(editor()).toHaveText('select 1 as survivor')
})

test('changed rows aren’t kept, so leaving still asks about them', async () => {
  await newQuery('select 1')
  await page.getByRole('treeitem', { name: /^books/ }).dblclick()
  await page.getByRole('gridcell', { name: 'Kindred' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Set to NULL' }).click()
  await expect(page.getByText('1 row changed')).toBeVisible()
  await disconnect()
  expect(await asked()).toEqual([
    'Do you want to save the changes to “books” before disconnecting?'
  ])

  await connectSqlite(page, database)
  await expect(tab('Query 1')).toBeVisible()
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
  await expect(page.getByText('1 row changed')).toHaveCount(0)
})

test('turning off the question about SQL doesn’t turn it off for changed rows', async () => {
  const setToNull = async (): Promise<void> => {
    await page.getByRole('treeitem', { name: /^books/ }).dblclick()
    await page.getByRole('gridcell', { name: 'Kindred' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Set to NULL' }).click()
    await expect(page.getByText('1 row changed')).toBeVisible()
  }
  const close = async (name: string | RegExp): Promise<void> => {
    await tab(name).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close', exact: false }).first().click()
  }
  await watchDialogs('Cancel')
  await api(page, { keepTabs: false })
  await newQuery('select 1')
  await close('Query 1')
  await expect.poll(asked).toEqual(['Do you want to save the changes to “Query 1”?'])
  await setToNull()
  await close(/books/)
  await expect.poll(asked).toHaveLength(2)
  // Only the question about SQL can be turned off.
  expect(await couldStop()).toEqual([true, false])

  await api(page, { askToSaveQueries: false })
  await watchDialogs('Cancel')
  await close(/books/)
  await expect.poll(asked).toEqual(['Do you want to save the changes to “books”?'])
  await expect(page.getByText('1 row changed')).toBeVisible()
  // Leaving asks about the rows alone, and saves them alone; the SQL goes without a question.
  await watchDialogs('Save')
  await disconnect()
  expect(await asked()).toEqual([
    'Do you want to save the changes to “books” before disconnecting?'
  ])
  expect(sqlite(database, 'select count(*) from books where title is null')).toBe('1')
})

// Types a book's new title in its table's tab, and leaves the field open.
async function typeTitle(from: string, to: string): Promise<void> {
  await page.getByRole('treeitem', { name: /^books/ }).dblclick()
  await page.getByRole('gridcell', { name: from, exact: true }).dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(to)
}

test('a value still being typed in a cell is asked about too', async () => {
  await watchDialogs('Cancel')
  await typeTitle('Kindred', 'Fledgling')
  // As the shortcuts do, which leave the field as it is.
  await chooseMenu(t.app, 'Close Tab')
  await expect.poll(asked).toEqual(['Do you want to save the changes to “books”?'])
  await expect(page.getByText('1 row changed')).toBeVisible()

  await page.getByRole('button', { name: 'Discard' }).click()
  await typeTitle('Kindred', 'Fledgling')
  await watchDialogs('Save')
  const gone = t.app.waitForEvent('close')
  await t.app.evaluate(({ app }) => app.quit()).catch(() => {})
  await gone
  expect(sqlite(database, 'select title from books order by id')).toContain('Fledgling')
})

test('a new table is asked about once there is something in it', async () => {
  const newTable = (): Promise<void> => page.getByRole('button', { name: 'New table' }).click()
  await watchDialogs('Cancel')
  await newTable()
  await chooseMenu(t.app, 'Close Tab')
  await expect(tab('New table')).toHaveCount(0)
  expect(await asked()).toEqual([])

  await newTable()
  await page.getByLabel('Table name').fill('tags')
  await chooseMenu(t.app, 'Close Tab')
  await expect.poll(asked).toEqual(['Do you want to save the changes to “New table”?'])
  await expect(tab('New table')).toBeVisible()
})

test.describe('switching connections', () => {
  const QUESTION = 'Do you want to save the changes to “books” before switching connections?'
  // A server that takes the connection and says nothing, until it hangs up.
  let sockets: Socket[]
  let server: Server
  const hangUp = (): void => sockets.forEach((socket) => socket.destroy())
  const bar = (): Locator => page.getByRole('button', { name: /^Connection: / })

  test.beforeEach(async () => {
    const other = join(t.dir, 'other.db')
    sqlite(other, 'create table notes (id integer primary key)')
    sockets = []
    server = createServer((socket) => {
      socket.on('error', () => {})
      sockets.push(socket)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    await page.evaluate(
      async ({ port, file }) => {
        const { connections } = (window as unknown as { api: Api }).api
        await connections.save({
          name: 'Slow',
          config: {
            type: 'postgres',
            host: '127.0.0.1',
            port,
            user: '',
            password: '',
            database: 'x',
            ssl: 'off'
          },
          accounts: [{ user: 'me', password: '' }],
          account: 0
        })
        await connections.save({
          name: 'Other',
          config: { type: 'sqlite', file },
          accounts: [],
          account: 0
        })
      },
      { port: (server.address() as AddressInfo).port, file: other }
    )
  })
  test.afterEach(() => {
    hangUp()
    server.close()
  })

  async function switchTo(name: string): Promise<void> {
    await bar().click()
    await page.getByRole('menuitem', { name: 'Switch connection' }).hover()
    await page.getByRole('menuitem', { name }).click()
  }
  async function startSwitchToSlow(): Promise<void> {
    await switchTo('Slow')
    await expect(bar()).toContainText('Connecting to Slow…')
    await expect.poll(() => sockets.length).toBeGreaterThan(0)
  }

  test('asks about what was changed while it was connecting', async () => {
    await watchDialogs('Cancel')
    await startSwitchToSlow()
    await typeTitle('Kindred', 'Fledgling')
    await page.keyboard.press('Enter')
    await expect(page.getByText('1 row changed')).toBeVisible()
    expect(await asked()).toEqual([])
    hangUp()
    // Cancel stays, and says why there was nothing to switch to.
    await expect.poll(asked).toEqual([QUESTION, 'Couldn’t connect to Slow'])
    await expect(page.getByText('1 row changed')).toBeVisible()
    await expect(bar()).not.toContainText('Connecting')

    await watchDialogs('Cancel')
    await switchTo('Other')
    await expect.poll(asked).toEqual([QUESTION])
    await expect(page.getByText('1 row changed')).toBeVisible()
    await expect(bar()).not.toContainText('Connecting')

    await watchDialogs('Don’t Save')
    await switchTo('Other')
    await expect(page.getByRole('button', { name: /^Connection: Other/ })).toBeVisible()
    expect(await asked()).toEqual([QUESTION])
    await expect(page.getByText('1 row changed')).toHaveCount(0)
  })

  test('waits for a question that is up when it has connected', async () => {
    await startSwitchToSlow()
    await typeTitle('Kindred', 'Fledgling')
    // The first question waits for `answer`; the rest are answered Cancel.
    await t.app.evaluate(({ dialog }) => {
      const global = globalThis as unknown as { asked: string[]; answer: () => void }
      global.asked = []
      dialog.showMessageBox = ((...args: unknown[]) => {
        const { message, buttons = [] } = args.at(-1) as Electron.MessageBoxOptions
        const cancel = { response: Math.max(0, buttons.indexOf('Cancel')), checkboxChecked: false }
        global.asked.push(message)
        if (global.asked.length > 1) return Promise.resolve(cancel)
        return new Promise((resolve) => (global.answer = () => resolve(cancel)))
      }) as unknown as typeof dialog.showMessageBox
    })
    await chooseMenu(t.app, 'Close Tab')
    const first = 'Do you want to save the changes to “books”?'
    await expect.poll(asked).toEqual([first])
    hangUp()
    // Long enough for the switch to have asked, had it not waited.
    await page.waitForTimeout(500)
    expect(await asked()).toEqual([first])
    await expect(bar()).toContainText('Connecting to Slow…')
    await t.app.evaluate(() => (globalThis as unknown as { answer: () => void }).answer())
    await expect.poll(asked).toEqual([first, QUESTION, 'Couldn’t connect to Slow'])
    await expect(page.getByText('1 row changed')).toBeVisible()
  })

  test('comes to nothing once the user has left the connection', async () => {
    await startSwitchToSlow()
    await disconnect()
    await connectSqlite(page, database)
    await watchDialogs('Cancel')
    await newQuery('select 1 as here')
    hangUp()
    await page.waitForTimeout(500)
    await expect(editor()).toHaveText('select 1 as here')
    expect(await asked()).toEqual([])
  })
})

test('with the setting off, leaving asks about SQL and nothing comes back', async () => {
  await newQuery('select 1 as secret')
  await disconnect()
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 1 as secret')

  await api(page, { keepTabs: false })
  await disconnect()
  expect(await asked()).toEqual([
    'Do you want to save the changes to “Query 1” before disconnecting?'
  ])
  await connectSqlite(page, database)
  await expect(tab('Query 1')).toHaveCount(0)
  // What had been kept was forgotten, so turning it on again brings nothing back either.
  await api(page, { keepTabs: true })
  await disconnect()
  await connectSqlite(page, database)
  await expect(tab('Query 1')).toHaveCount(0)
})

test('a tab on a file has what the file has now, or its own unsaved changes', async () => {
  const file = join(t.dir, 'report.sql')
  writeFileSync(file, 'select 1')
  const open = async (): Promise<void> => {
    await t.app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file]
      })) as unknown as typeof dialog.showOpenDialog
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const { defaultPath } = args.at(-1) as { defaultPath: string }
        ;(globalThis as unknown as { asked: string[] }).asked.push(`save as ${defaultPath}`)
        return { canceled: true, filePath: '' }
      }) as unknown as typeof dialog.showSaveDialog
    }, file)
  }
  await open()
  await chooseMenu(t.app, 'Open…')
  await expect(editor()).toHaveText('select 1')

  // Unchanged here: the file's new text shows.
  await disconnect()
  writeFileSync(file, 'select 2')
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 2')

  // Changed here only: the change is still there, unsaved, and saves to the file.
  await editor().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' + 1')
  await disconnect()
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 2 + 1')
  expect(readFileSync(file, 'utf8')).toBe('select 2')
  await chooseMenu(t.app, 'Save')
  await expect.poll(() => readFileSync(file, 'utf8')).toBe('select 2 + 1')

  // A file with Windows' line ends keeps them when an edit is saved.
  await disconnect()
  writeFileSync(file, 'select 2;\r\nselect 2')
  await connectSqlite(page, database)
  await editor().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' + 1')
  await chooseMenu(t.app, 'Save')
  await expect.poll(() => readFileSync(file, 'utf8')).toBe('select 2;\r\nselect 2 + 1')
  await disconnect()
  writeFileSync(file, 'select 2 + 1')
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 2 + 1')

  // Changed on both sides: the tab keeps its SQL, and Save asks where to rather than write over
  // the file.
  await editor().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' + 1')
  await disconnect()
  writeFileSync(file, 'select 3')
  await connectSqlite(page, database)
  await expect(editor()).toHaveText('select 2 + 1 + 1')
  await expect(tab(/report\.sql/)).toBeVisible()
  await chooseMenu(t.app, 'Save')
  await expect.poll(asked).toEqual(['save as report.sql'])
  expect(readFileSync(file, 'utf8')).toBe('select 3')
})

test('two windows on one connection keep their own tabs, which one window then has', async () => {
  await newQuery('select 1 as first')
  const opened = t.app.waitForEvent('window')
  await chooseMenu(t.app, 'New Window')
  const second = await opened
  await connectSqlite(second, database)
  // The first window's tabs are its own.
  await expect(tab('Query 1', second)).toHaveCount(0)
  await newQuery('select 2 as second', second)
  await t.app.close()

  await startAgain()
  await expect(tab(/^Query/)).toHaveText([/Query 1/, /Query 2/])
  const texts: string[] = []
  for (const name of ['Query 1', 'Query 2']) {
    await tab(name).click()
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
    texts.push(await editor().innerText())
  }
  expect(texts.sort()).toEqual(['select 1 as first', 'select 2 as second'])
})

test('tabs left on a connection before it was saved come back once it is', async () => {
  await newQuery('select 1 as early')
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: 'Edit connection' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/^Saved “/)).toBeVisible()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(editor()).toHaveText('select 1 as early')
})

test.describe('Windows shutting down', () => {
  const cell = (name: string, on = page): Locator => on.getByRole('gridcell', { name, exact: true })

  // Changes a book's title in its table's tab, and leaves it unsaved.
  async function rename(from: string, to: string, on = page): Promise<void> {
    await on.getByRole('treeitem', { name: /^books/ }).dblclick()
    await cell(from, on).dblclick()
    await on.keyboard.press('ControlOrMeta+a')
    await on.keyboard.type(to)
    await on.keyboard.press('Enter')
    await expect(on.getByText('1 row changed')).toBeVisible()
  }
  const titles = (): string => sqlite(database, 'select title from books order by id')
  const QUESTION = 'Do you want to save the changes to “books” before quitting?'

  test('waits for the user to answer about changed rows, which Save then saves', async () => {
    await rename('Kindred', 'Fledgling')
    await watchDialogs('Cancel')
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(asked).toEqual([QUESTION])
    // Cancel keeps the window and the change, and the next shutdown is asked about too.
    await expect(page.getByText('1 row changed')).toBeVisible()
    expect(titles()).toContain('Kindred')

    await watchDialogs('Save')
    const gone = t.app.waitForEvent('close')
    expect(await mayShutDown(t.app)).toBe(false)
    await gone
    expect(titles()).toContain('Fledgling')
    await startAgain()
  })

  test('isn’t held up by SQL that comes back, or once the changes are saved', async () => {
    expect(await mayShutDown(t.app)).toBe(true)
    await newQuery('select 1 as kept')
    const susunDb = join(t.dir, 'user-data', 'susun.db')
    await expect
      .poll(() => sqlite(susunDb, 'select tabs from kept_tabs'))
      .toContain('select 1 as kept')
    expect(await mayShutDown(t.app)).toBe(true)

    await rename('Kindred', 'Fledgling')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    // Saved, and read again.
    await expect(cell('Fledgling')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    expect(await mayShutDown(t.app)).toBe(true)
    expect(await asked()).toEqual([])
  })

  test('is held up by SQL that wouldn’t come back, unless the user asked not to be asked', async () => {
    await api(page, { keepTabs: false, askToSaveQueries: false })
    await newQuery('select 1 as lost')
    expect(await mayShutDown(t.app)).toBe(true)
    await api(page, { askToSaveQueries: true })
    await watchDialogs('Cancel')
    expect(await mayShutDown(t.app)).toBe(false)
    await expect
      .poll(asked)
      .toEqual(['Do you want to save the changes to “Query 1” before quitting?'])

    // Changed rows hold it up whatever that setting says.
    await api(page, { askToSaveQueries: false })
    await rename('Kindred', 'Fledgling')
    await watchDialogs('Cancel')
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(asked).toEqual([QUESTION])
  })

  test('is held up by a value still being typed, but not once Escape has undone it', async () => {
    await typeTitle('Kindred', 'Fledgling')
    await page.keyboard.press('Escape')
    await expect(cell('Kindred')).toBeVisible()
    expect(await mayShutDown(t.app)).toBe(true)

    await typeTitle('Kindred', 'Fledgling')
    await watchDialogs('Cancel')
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(asked).toEqual([QUESTION])
    await expect(page.getByText('1 row changed')).toBeVisible()

    // One key, which opens the field and replaces what was there.
    await page.getByRole('button', { name: 'Discard' }).click()
    await cell('Kindred').click()
    await page.keyboard.press('7')
    await expect(page.getByRole('textbox', { name: 'Input Editor' })).toHaveValue('7')
    await watchDialogs('Cancel')
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(asked).toEqual([QUESTION])
  })

  test('is held up by another window’s changes', async () => {
    const opened = t.app.waitForEvent('window')
    await chooseMenu(t.app, 'New Window')
    const second = await opened
    await connectSqlite(second, database)
    await rename('Kindred', 'Fledgling', second)
    await watchDialogs('Cancel')
    // Windows asks the first window, which has nothing to lose.
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(asked).toEqual([QUESTION])
    await expect(second.getByText('1 row changed')).toBeVisible()
  })

  test('keeps SQL again whose copy was forgotten, then goes on by itself', async () => {
    await newQuery('select 1 as again')
    const susunDb = join(t.dir, 'user-data', 'susun.db')
    const kept = (): string => sqlite(susunDb, 'select tabs from kept_tabs')
    await expect.poll(kept).toContain('select 1 as again')
    await api(page, { keepTabs: false })
    await api(page, { keepTabs: true })
    expect(kept()).toBe('')

    const gone = t.app.waitForEvent('close')
    expect(await mayShutDown(t.app)).toBe(false)
    await gone
    await startAgain()
    await expect(editor()).toHaveText('select 1 as again')
  })

  test('still asks after the page that was being asked crashed', async () => {
    const opened = t.app.waitForEvent('window')
    await chooseMenu(t.app, 'New Window')
    const second = await opened
    await connectSqlite(second, database)
    await rename('Kindred', 'Fledgling')
    await rename('Kindred', 'Parable', second)

    // The first question is never answered, as its page crashes; the next is, with Cancel.
    await t.app.evaluate(({ dialog }) => {
      const global = globalThis as unknown as { windows: number[] }
      global.windows = []
      dialog.showMessageBox = ((window: { id: number }, options: { buttons: string[] }) => {
        global.windows.push(window.id)
        return global.windows.length === 1
          ? new Promise(() => undefined)
          : Promise.resolve({ response: options.buttons.indexOf('Cancel'), checkboxChecked: false })
      }) as unknown as typeof dialog.showMessageBox
    })
    const windows = (): Promise<number[]> =>
      t.app.evaluate(() => (globalThis as unknown as { windows: number[] }).windows)
    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(windows).toHaveLength(1)
    await t.app.evaluate(
      async ({ BrowserWindow }, id) => {
        const contents = BrowserWindow.fromId(id)!.webContents
        const crashed = new Promise((resolve) => contents.once('render-process-gone', resolve))
        contents.forcefullyCrashRenderer()
        await crashed
      },
      (await windows())[0]
    )

    expect(await mayShutDown(t.app)).toBe(false)
    await expect.poll(windows).toHaveLength(2)
    expect(new Set(await windows()).size).toBe(2)
  })
})
