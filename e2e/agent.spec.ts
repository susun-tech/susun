import { expect, test, type Page } from '@playwright/test'
import type { AgentStatus } from '@shared/agent'
import type { Api } from '@shared/api'
import { ATTACKS, type Names } from '../src/main/db/readonly.attacks'
import { chooseMenu, connectSqlite, launch, makeDatabase, type TestApp } from './app'

let t: TestApp
let page: Page
let status: AgentStatus
let nextId = 1

// What the read-only attacks act on.
const NAMES: Names = { table: 'readonly_rows', spare: 'readonly_spare', wipe: 'readonly_wipe' }

const readStatus = (): Promise<AgentStatus> =>
  page.evaluate(() => (window as unknown as { api: Api }).api.agent.status())

const setAccess = (on: boolean): Promise<unknown> =>
  page.evaluate((on) => (window as unknown as { api: Api }).api.settings.set({ aiAccess: on }), on)

// One JSON-RPC request to the app's MCP server, as an AI app would send it.
async function rpc(
  method: string,
  params?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; result?: Record<string, unknown> }> {
  const response = await fetch(status.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${status.token}`,
      ...headers
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params })
  })
  const body = (await response.json().catch(() => ({}))) as { result?: Record<string, unknown> }
  return { status: response.status, result: body.result }
}

// A tool call's value (its text, parsed when the call succeeded) and whether it failed.
async function tool(
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ value: unknown; failed: boolean }> {
  const { result } = await rpc('tools/call', { name, arguments: args })
  const [{ text }] = (result?.['content'] ?? [{ text: '' }]) as { text: string }[]
  const failed = result?.['isError'] === true
  let value: unknown = text
  try {
    value = JSON.parse(text)
  } catch {
    // An error in plain words.
  }
  return { value, failed }
}

test.beforeAll(async () => {
  // Its own port, so an installed Susun with AI access on doesn't get in the way.
  t = await launch({ SUSUN_AGENT_PORT: '47899' })
  page = t.page
  await connectSqlite(
    page,
    makeDatabase(
      t.dir,
      `create table ${NAMES.table} (a int); insert into ${NAMES.table} values (1), (2);`
    )
  )
})
test.afterAll(async () => {
  await t.close()
})

test('AI access is off until it is turned on, and then needs the token', async () => {
  status = await readStatus()
  expect(status).toMatchObject({ enabled: false, listening: false })
  await expect(fetch(status.url, { method: 'POST', body: '{}' })).rejects.toThrow()

  await setAccess(true)
  await expect.poll(async () => (await readStatus()).listening).toBe(true)
  status = await readStatus()
  expect(status.token).toMatch(/^[\w-]{40,}$/)

  expect((await rpc('ping', undefined, { Authorization: 'Bearer nope' })).status).toBe(401)
  expect((await rpc('ping', undefined, { Origin: 'https://example.com' })).status).toBe(403)
  const { result } = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' }
  })
  expect(result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'susun' } })
  const listed = (await rpc('tools/list')).result?.['tools'] as { name: string }[]
  expect(listed.map((x) => x.name)).toContain('run_query')
})

test('an AI app reads the database, in a tab the user sees', async () => {
  expect((await tool('get_state')).value).toMatchObject({
    connected: true,
    connection: { database: 'sqlite' }
  })
  expect((await tool('list_tables')).value).toMatchObject({
    tables: [{ name: 'authors' }, { name: 'books' }, { name: NAMES.table }, { name: 'titles' }]
  })
  expect((await tool('describe_table', { name: 'books' })).value).toMatchObject({
    // SQLite numbers the rows itself, which the AI must know to leave the number to it.
    columns: [
      { name: 'id', primaryKey: true, autoIncrement: true },
      { name: 'title' },
      { name: 'author_id' }
    ],
    foreignKeys: [{ references: { name: 'authors' } }]
  })

  const read = await tool('run_query', { sql: 'select title from books order by id' })
  expect(read).toEqual({
    failed: false,
    value: {
      sql: 'select title from books order by id',
      columns: ['title'],
      rows: [['The Dispossessed'], ['Kindred'], ["Lilith's Brood"]],
      rowCount: 3
    }
  })
  await expect(page.getByRole('tab', { name: /AI query/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
  await expect(page.getByText('AI · read-only')).toBeVisible()
})

// Every statement a read-only session must refuse on SQLite (the servers' lists are tried in
// src/main/db/readonly.conformance.test.ts).
test('it can’t change the database', async () => {
  for (const sql of ATTACKS.sqlite(NAMES)) {
    const write = await tool('run_query', { sql })
    expect(write.failed, sql).toBe(true)
    expect(JSON.stringify(write.value), sql).toMatch(/read-only|readonly/i)
  }
  expect(
    (await tool('run_query', { sql: `select a from ${NAMES.table} order by a` })).value
  ).toMatchObject({ rows: [[1], [2]] })
  expect(
    (await tool('run_query', { sql: 'select name from sqlite_master order by name' })).value
  ).toMatchObject({ rows: [['authors'], ['books'], [NAMES.table], ['titles']] })
})

test('it opens tabs for the user, and hands over SQL that writes without running it', async () => {
  await tool('open_table', { name: 'authors' })
  await expect(page.getByRole('tab', { name: /authors/ })).toHaveAttribute('aria-selected', 'true')
  expect((await tool('open_table', { name: 'nope' })).value).toMatch(/no table or view named nope/)

  await tool('open_query', { sql: "update books set title = 'x'" })
  await expect(page.getByRole('tab', { name: /Query 1/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.cm-content').last()).toHaveText("update books set title = 'x'")
  expect(
    (await tool('run_query', { sql: 'select title from books where id = 2' })).value
  ).toMatchObject({ rows: [['Kindred']] })
})

test('it reads the tab the user is on and finds tabs by number, without the user’s rows', async () => {
  const { tabs } = (await tool('get_state')).value as {
    tabs: { tab: number; title: string; inFront?: boolean }[]
  }
  expect(tabs.map((x) => x.title)).toEqual(['AI query', 'authors', 'Query 1'])
  expect(tabs[2]).toMatchObject({ tab: 3, inFront: true })

  await page.locator('.cm-content').last().click()
  await page.keyboard.press('ControlOrMeta+a')
  expect((await tool('read_tab')).value).toMatchObject({
    title: 'Query 1',
    sql: "update books set title = 'x'",
    selectedText: "update books set title = 'x'"
  })

  const first = await tool('read_tab', { tab: 1 })
  expect(first.value).toMatchObject({
    title: 'AI query',
    ai: true,
    lastRun: { state: 'done', statements: [{ rowCount: 1 }] }
  })
  expect(JSON.stringify(first.value)).not.toContain('Kindred')

  await tool('show_tab', { tab: 2 })
  await expect(page.getByRole('tab', { name: /authors/ })).toHaveAttribute('aria-selected', 'true')
  expect((await tool('read_tab')).value).toMatchObject({ title: 'authors', table: 'authors' })
  expect((await tool('show_tab', { tab: 9 })).value).toMatch(/no tab 9/)
})

// The native question a tool asks, answered as the test says, with what it asked kept.
async function answerQuestions(answer: 'Preview' | 'Cancel'): Promise<void> {
  await t.app.evaluate(({ dialog }, answer) => {
    const asked = ((globalThis as { asked?: string[] }).asked ??= [])
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string; buttons?: string[] }
      asked.push(options.message)
      const discard = options.buttons?.indexOf('Don’t Save') ?? -1
      if (discard >= 0) return { response: discard, checkboxChecked: false }
      return { response: options.buttons?.indexOf(answer) ?? 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, answer)
}
const questions = (): Promise<string[]> =>
  t.app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? [])

test('it reads views, saved queries and the history, never their rows', async () => {
  expect((await tool('list_objects')).value).toMatchObject({
    objects: [{ kind: 'view', name: 'titles' }]
  })
  const view = await tool('read_object', { kind: 'view', name: 'titles' })
  expect(view.failed).toBe(false)
  expect((view.value as { sql: string }).sql).toMatch(
    /create view "?titles"? as select title from books/i
  )
  expect((await tool('read_object', { kind: 'view', name: 'nope' })).value).toMatch(
    /no view named nope/
  )

  expect((await tool('list_saved_queries')).value).toEqual({ queries: [] })
  // The user saves the query tab, as query.sql.
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, `${t.dir}/query.sql`)
  await page.getByRole('tab', { name: /Query 1/ }).click()
  await chooseMenu(t.app, 'Save')
  await expect(page.getByRole('tab', { name: /query\.sql/ })).toBeVisible()
  expect((await tool('list_saved_queries')).value).toEqual({
    queries: [{ number: 1, name: 'query.sql' }]
  })
  expect((await tool('read_saved_query', { number: 1 })).value).toEqual({
    name: 'query.sql',
    sql: "update books set title = 'x'"
  })
  expect((await tool('read_saved_query', { number: 2 })).failed).toBe(true)

  // The history is of the user's runs (the AI's own aren't kept in it).
  await tool('open_query', { sql: 'select count(*) from books' })
  await page.getByRole('button', { name: /^Run/ }).last().click()
  await expect(page.getByText('1 row in')).toBeVisible()
  const { runs } = (await tool('list_history', { limit: 5 })).value as {
    runs: { sql: string; status: string; outcome: string }[]
  }
  expect(runs.length).toBeGreaterThan(0)
  expect(runs.length).toBeLessThanOrEqual(5)
  expect(runs[0]).toMatchObject({
    sql: 'select count(*) from books',
    status: 'done',
    outcome: '1 row'
  })
  expect(JSON.stringify(runs)).not.toContain('"3"')

  // A password in the SQL reaches the AI app hidden.
  await tool('open_query', { sql: "update accounts set password = 'hunter2' where id = 1" })
  const tab = JSON.stringify((await tool('read_tab')).value)
  expect(tab).toContain("set password = '•••'")
  expect(tab).not.toContain('hunter2')

  // Run, it fails (there is no such table); its error may quote the statement, so it is left
  // out, in the tab and in the history.
  await page.getByRole('button', { name: /^Run/ }).last().click()
  await expect
    .poll(async () => JSON.stringify((await tool('read_tab')).value))
    .toContain('"state":"failed"')
  const ran = JSON.stringify((await tool('read_tab')).value)
  expect(ran).toContain('The error is left out')
  expect(ran).not.toContain('hunter2')
  const latest = ((await tool('list_history', { limit: 1 })).value as { runs: unknown[] }).runs[0]
  expect(latest).toMatchObject({
    // The history leaves a statement that mentions a password out whole.
    sql: 'update accounts set … -- left out: it mentions a password or secret',
    status: 'failed',
    outcome: expect.stringContaining('The error is left out')
  })
})

test('it previews a script only when the user says yes, and nothing is kept', async () => {
  const sql =
    'alter table books add column pages integer;\n' +
    'create table reviews (id integer primary key, book_id integer references books(id));'

  await answerQuestions('Cancel')
  const declined = await tool('preview_script', { sql })
  expect(declined.failed).toBe(true)
  expect(declined.value).toMatch(/didn’t allow/)
  expect(await questions()).toEqual([expect.stringMatching(/An AI app asks to preview a script/)])
  await expect(page.getByRole('tab', { name: /^Preview: / })).toHaveCount(0)

  // Asked again the next time, not once for the connection.
  await answerQuestions('Preview')
  const previewed = await tool('preview_script', { sql })
  expect(previewed.failed).toBe(false)
  expect(previewed.value).toMatchObject({
    summary: expect.stringMatching(/1 table added.*1 column added|1 column added.*1 table added/),
    tables: expect.arrayContaining([
      expect.objectContaining({ table: 'reviews', status: 'added' }),
      expect.objectContaining({
        table: 'books',
        status: 'changed',
        columns: [expect.objectContaining({ name: 'pages', status: 'added' })]
      })
    ])
  })
  expect((await questions()).length).toBe(2)
  await expect(page.getByRole('tab', { name: /^Preview: / })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  // Rolled back: the database is as it was.
  expect(
    ((await tool('describe_table', { name: 'books' })).value as { columns: unknown[] }).columns
  ).toHaveLength(3)
  expect((await tool('describe_table', { name: 'reviews' })).failed).toBe(true)

  // A script that fails, holding a password: the AI is told neither.
  const failed = await tool('preview_script', { sql: "alter role a password 'hunter2'" })
  expect(failed.failed).toBe(true)
  expect(failed.value).toMatch(/error is left out/)
  expect(JSON.stringify(failed.value)).not.toContain('hunter2')
})

test('the sidebar lists what it did', async () => {
  const button = page.getByRole('tab', { name: /^AI activity/ })
  await expect(button).toHaveAccessibleName('AI activity (new)')
  await button.click()
  await expect(button).toHaveAccessibleName('AI activity')
  const list = page.getByRole('list', { name: 'AI activity' })
  await expect(list.getByText('Wrote a query for you to run').first()).toBeVisible()
  await expect(list.getByText('Asked to preview a script').first()).toBeVisible()
  await expect(list.getByText('You didn’t allow it')).toBeVisible()
  await expect(list.getByText('Opened authors')).toBeVisible()
  await expect(list.getByText(`delete from ${NAMES.table}`, { exact: true })).toBeVisible()
  await expect(list.getByText(/read-only/).first()).toBeVisible()
  await page.getByRole('tab', { name: 'Tables' }).click()
})

test('turning AI access off stops the server', async () => {
  await setAccess(false)
  await expect.poll(async () => (await readStatus()).listening).toBe(false)
  await expect(rpc('ping')).rejects.toThrow()
})
