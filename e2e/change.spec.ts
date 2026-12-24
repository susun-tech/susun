import { execFileSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import type { AgentStatus } from '@shared/agent'
import type { Api } from '@shared/api'
import { expectClosed, launch, makeDatabase, type TestApp } from './app'

// A change an AI app asks to make (run_change): it runs only when the user presses Run in the
// window that asks. On SQLite; src/main/db/runChange.conformance.test.ts runs changes on the
// servers.

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'
const NAME = 'Library'

let t: TestApp
let page: Page
let status: AgentStatus
let database: string
let nextId = 1

// Each builds on the one before.
test.describe.configure({ mode: 'serial' })

// What the file holds, read by another program than the app.
const inFile = (sql: string): string => execFileSync(SQLITE3, [database, sql]).toString().trim()

// Calls a tool as an AI app would. An error comes back as its text.
async function tool(
  name: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal
): Promise<unknown> {
  const response = await fetch(status.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: { name, arguments: args }
    }),
    signal
  })
  const body = (await response.json()) as { result: { content: { text: string }[] } }
  const [{ text }] = body.result.content
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// Asks for a change, and gives back the window that asks the user and the call's answer to come.
async function ask(
  sql: string,
  signal?: AbortSignal
): Promise<{ question: Page; answer: Promise<unknown> }> {
  const opened = t.app.waitForEvent('window', { timeout: 10_000 })
  const answer = tool('run_change', { sql }, signal)
  // Looked at later: until then, a failure isn't an unhandled one.
  answer.catch(() => undefined)
  const question = await opened
  await question.getByRole('button', { name: 'Don’t Run' }).waitFor()
  return { question, answer }
}

const press = (question: Page, name: string): Promise<void> =>
  question.getByRole('button', { name, exact: true }).click()

async function connect(): Promise<void> {
  await page.getByText(NAME, { exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
}

test.beforeAll(async () => {
  // Its own port, so an installed Susun with AI access on doesn't get in the way.
  t = await launch({ SUSUN_AGENT_PORT: '47898' })
  page = t.page
  database = makeDatabase(t.dir)
  status = await page.evaluate(
    async ([name, file]) => {
      const api = (window as unknown as { api: Api }).api
      await api.connections.save({
        name,
        config: { type: 'sqlite', file },
        accounts: [],
        account: 0
      })
      await api.settings.set({ aiAccess: true })
      for (;;) {
        const s = await api.agent.status()
        if (s.listening || s.error) return s
        await new Promise((r) => setTimeout(r, 50))
      }
    },
    [NAME, database] as const
  )
  await page.reload()
  await connect()
})
// A question a failed test left open would have every later one refused.
test.afterEach(async () => {
  for (const window of t.app.windows()) if (window !== page) await window.close()
})
test.afterAll(async () => {
  await t.close()
})

test('asking is off until the connection allows it', async () => {
  expect(await tool('get_state')).toMatchObject({ mayAskForChanges: false })
  expect(await tool('run_change', { sql: 'delete from books' })).toMatch(/isn’t turned on/)
  expect(t.app.windows()).toHaveLength(1)

  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: /^Edit connection/ }).click()
  await page.getByRole('switch', { name: /AI may ask to make changes/ }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
  expect(await tool('get_state')).toMatchObject({ mayAskForChanges: true })
})

test('a change runs once the user presses Run, and what they see is what runs', async () => {
  await tool('open_table', { name: 'books' })
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()

  const sql = "update books set title = 'Kindred (1979)' where id = 2"
  const { question, answer } = await ask(sql)
  await expect(question.getByRole('main')).toContainText(`An AI app wants to run this on ${NAME}.`)
  await expect(question.getByRole('main')).toContainText(`SQLite, ${database}`)
  await expect(question.getByRole('textbox', { name: 'The statement' })).toHaveText(sql)
  // A key pressed without looking is a no.
  await expect(question.getByRole('button', { name: 'Don’t Run' })).toBeFocused()
  expect(inFile('select title from books where id = 2')).toBe('Kindred')

  await press(question, 'Run')
  expect(await answer).toMatchObject({ rowsChanged: 1 })
  await expectClosed(question)
  expect(inFile('select title from books where id = 2')).toBe('Kindred (1979)')
  // The tab that shows the table reads it again.
  await expect(page.getByRole('gridcell', { name: 'Kindred (1979)' })).toBeVisible()
  expect(await tool('list_history')).toMatchObject({
    runs: [{ sql, outcome: '1 row changed (asked for by AI)' }]
  })
})

// An AI app stops waiting for an answer that hasn't begun after a minute or so (Claude Code does
// after 60 seconds), long before the five minutes the user has.
test('the AI app’s answer begins at once, while the user is still being asked', async () => {
  const sql = "update books set title = 'Kindred (2003)' where id = 2"
  const opened = t.app.waitForEvent('window')
  const response = await fetch(status.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${status.token}`
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'streamed',
      method: 'tools/call',
      params: { name: 'run_change', arguments: { sql } }
    })
  })
  // The headers are here, and no one has answered yet.
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const question = await opened
  expect(inFile('select title from books where id = 2')).toBe('Kindred (1979)')
  await press(question, 'Run')
  const events = await response.text()
  expect(events).toMatch(/^event: message\ndata: \{.*"id":"streamed".*\}\n\n$/)
  expect(events).toContain('rowsChanged')
  expect(inFile('select title from books where id = 2')).toBe('Kindred (2003)')
})

test('a no, in any of its ways, runs nothing', async () => {
  const no: [string, (question: Page) => Promise<unknown>][] = [
    ['Don’t Run', (question) => press(question, 'Don’t Run')],
    ['Escape', (question) => question.keyboard.press('Escape')],
    // What the title bar's close button does.
    [
      'the window closed',
      (question) =>
        question.evaluate(() => (window as unknown as { api: Api }).api.app.closeWindow())
    ]
  ]
  for (const [name, refuse] of no) {
    const { question, answer } = await ask('delete from books')
    await refuse(question).catch(() => undefined)
    expect(await answer, name).toMatch(/didn’t allow it/)
    await expectClosed(question, name)
  }
  expect(inFile('select count(*) from books')).toBe('3')
})

test('only the window that asks can answer', async () => {
  const { question, answer } = await ask('delete from books')
  // The workspace's page, which carries out the AI's calls, has the same API, and may not use it
  // to say yes, to see the question or to stop it.
  const tried = await page.evaluate(async () => {
    const { agent } = (window as unknown as { api: Api }).api
    const why = (err: Error): string => err.message
    return Promise.all([
      agent.answerChange(true).then(() => 'answered', why),
      agent.change().then(() => 'read', why),
      agent.stopChange().then(() => 'stopped', why)
    ])
  })
  for (const result of tried) expect(result).toMatch(/Only the window that asks/)
  expect(inFile('select count(*) from books')).toBe('3')

  // One question at a time, and a query can't write while it waits.
  expect(await tool('run_change', { sql: 'delete from authors' })).toMatch(/Another change/)
  expect(await tool('run_query', { sql: 'delete from books' })).toMatchObject({
    error: expect.stringMatching(/read-only/)
  })

  // Its own page can't say yes twice for one statement either.
  const twice = await question
    .evaluate(async () => {
      const { agent } = (window as unknown as { api: Api }).api
      const no = agent.answerChange(false).then(() => 'refused')
      const yes = agent.answerChange(true).then(
        () => 'answered',
        (err: Error) => err.message
      )
      return Promise.all([no, yes])
    })
    .catch(() => ['refused', 'closed'])
  expect(twice[1]).not.toBe('answered')
  expect(await answer).toMatch(/didn’t allow it/)
  expect(inFile('select count(*) from books')).toBe('3')
})

test('what isn’t one readable change is refused without asking', async () => {
  for (const [sql, why] of [
    ['delete from books; drop table books', /one statement at a time/],
    ['begin', /transaction/],
    ['select 1', /use run_query/],
    ["attach 'other.db' as other", /run_change runs a statement/],
    ['delete from books where title = \u202e1', /invisible characters/]
  ] as const) {
    expect(await tool('run_change', { sql }), sql).toMatch(why)
  }
  expect(t.app.windows()).toHaveLength(1)
})

test('a long statement can be run only once its end has been in view', async () => {
  const names = Array.from({ length: 80 }, (_, i) => `  ('Author ${i}')`).join(',\n')
  const { question, answer } = await ask(`insert into authors (name) values\n${names}`)
  const run = question.getByRole('button', { name: 'Run', exact: true })
  await question.waitForTimeout(1500)
  await expect(run).toBeDisabled()
  await question.locator('.cm-scroller').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(run).toBeEnabled()
  await run.click()
  expect(await answer).toMatchObject({ rowsChanged: 80 })
})

test('a change that fails is explained to the user, and to the AI without row values', async () => {
  const { question, answer } = await ask("insert into authors (id, name) values (1, 'x')")
  await press(question, 'Run')
  expect(await answer).toMatch(/UNIQUE constraint failed/)
  await expect(question.getByRole('alert')).toContainText('UNIQUE constraint failed')
  await press(question, 'Close')
  await expectClosed(question)
})

test('unsaved changes in a table it names are mentioned', async () => {
  await page.getByRole('tab', { name: 'books', exact: true }).click()
  await page.getByRole('gridcell', { name: 'The Dispossessed' }).dblclick()
  await page.keyboard.type('Edited')
  await page.keyboard.press('Enter')
  const { question, answer } = await ask('alter table books add column pages integer')
  await expect(question.getByRole('main')).toContainText('You have unsaved changes in books.')
  await press(question, 'Don’t Run')
  await answer
  // Not for a table it doesn't name.
  const other = await ask('delete from authors where id = 99')
  await expect(other.question.getByRole('main')).not.toContainText('unsaved')
  await press(other.question, 'Don’t Run')
  await other.answer
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
})

test('an AI app that stops waiting takes its question with it', async () => {
  const app = new AbortController()
  const { question, answer } = await ask('delete from books', app.signal)
  const closed = question.waitForEvent('close')
  app.abort()
  await closed
  await expect(answer).rejects.toThrow()
  expect(inFile('select count(*) from books')).toBe('3')
})

test('the AI activity view lists what was asked for and what came of it', async () => {
  await page.getByRole('tab', { name: /^AI activity/ }).click()
  const view = page.getByRole('region', { name: 'AI activity' })
  await expect(view).toContainText('An AI may ask to make changes here.')
  await expect(view).toContainText('You allowed it: 1 row changed')
  await expect(view).toContainText('You didn’t allow it')
  await expect(view).toContainText('Withdrawn before you answered')
  await page.getByRole('tab', { name: 'Tables' }).click()
})

test('Stop Asking refuses every later one until the next connection', async () => {
  const { question, answer } = await ask('delete from books')
  await press(question, 'Stop Asking')
  expect(await answer).toMatch(/doesn’t want to be asked/)
  await expectClosed(question)
  expect(await tool('run_change', { sql: 'delete from books' })).toMatch(/doesn’t want to be asked/)
  expect(t.app.windows()).toHaveLength(1)
  expect(inFile('select count(*) from books')).toBe('3')

  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: /^Disconnect/ }).click()
  await connect()
  const again = await ask('delete from books where id = 3')
  await press(again.question, 'Run')
  expect(await again.answer).toMatchObject({ rowsChanged: 1 })
  expect(inFile('select count(*) from books')).toBe('2')
})
