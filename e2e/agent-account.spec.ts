import { expect, test, type Page } from '@playwright/test'
import { Client } from 'pg'
import type { AgentStatus } from '@shared/agent'
import type { Api } from '@shared/api'
import { expectClosed, launch, type TestApp } from './app'

// The AI's account, which needs a server with accounts: this runs only when SUSUN_TEST_POSTGRES
// names one (as in src/main/db/readonly.conformance.test.ts), as a login that may create roles.
const URL_ = process.env.SUSUN_TEST_POSTGRES
const admin = URL_ ? new URL(URL_) : undefined

// Three logins: two the user switches between, and one kept for AI access.
const ROLES = ['susun_e2e_owner', 'susun_e2e_viewer', 'susun_e2e_ai']
const PASSWORD = 'e2e-only'

let t: TestApp
let page: Page
let status: AgentStatus
let nextId = 1

async function asAdmin(statements: string[]): Promise<void> {
  const client = new Client({ connectionString: URL_ })
  await client.connect()
  try {
    for (const sql of statements) await client.query(sql)
  } finally {
    await client.end()
  }
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const response = await fetch(status.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  const body = (await response.json()) as { result: { content: { text: string }[] } }
  const [{ text }] = body.result.content
  try {
    return JSON.parse(text)
  } catch {
    // An error in plain words.
    return text
  }
}

const whoRuns = async (): Promise<unknown> =>
  ((await tool('run_query', { sql: 'select current_user' })) as { rows: unknown[][] }).rows[0][0]

// Saves the connection with its three accounts and what AI access uses, and connects as the first.
async function connect(aiAccess: 'off' | 'own' | number, aiWrites = false): Promise<void> {
  await page.evaluate(
    ([host, port, database, roles, password, aiAccess, aiWrites]) =>
      (window as unknown as { api: Api }).api.connections.save({
        name: 'accounts',
        config: { type: 'postgres', host, port, database, user: '', password: '', ssl: 'off' },
        accounts: roles.map((user) => ({ user, password })),
        account: 0,
        aiAccess,
        aiWrites
      }),
    [
      admin?.hostname ?? '',
      Number(admin?.port) || 5432,
      decodeURIComponent(admin?.pathname.slice(1) ?? ''),
      ROLES,
      PASSWORD,
      aiAccess,
      aiWrites
    ] as const
  )
  await page.reload()
  await page.getByText('accounts', { exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
  status = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.settings.set({ aiAccess: true })
    for (;;) {
      const s = await api.agent.status()
      if (s.listening || s.error) return s
      await new Promise((r) => setTimeout(r, 50))
    }
  })
}

test.skip(!URL_, 'SUSUN_TEST_POSTGRES is not set')

// What the AI's account may and may not use: one table it may read, and a table, a view and a
// function it has no rights to.
const DROP_OBJECTS = [
  'drop table if exists susun_e2e_new',
  'drop view if exists susun_e2e_view',
  'drop function if exists susun_e2e_fn()',
  'drop table if exists susun_e2e_unseen',
  'drop table if exists susun_e2e_seen'
]

test.beforeAll(async () => {
  await asAdmin([
    ...DROP_OBJECTS,
    ...ROLES.map((role) => `drop role if exists ${role}`),
    ...ROLES.map((role) => `create role ${role} login password '${PASSWORD}'`),
    'create table susun_e2e_seen (id int primary key)',
    'create table susun_e2e_unseen (id int primary key, seen_id int references susun_e2e_seen (id))',
    'insert into susun_e2e_unseen (id) values (424242)',
    'create view susun_e2e_view as select 1 as a',
    "create function susun_e2e_fn() returns int language sql as 'select 1'",
    'revoke execute on function susun_e2e_fn() from public',
    'grant select on susun_e2e_seen to susun_e2e_ai',
    // What a preview needs, which runs as the user's own account.
    'grant create on schema public to susun_e2e_owner, susun_e2e_viewer',
    // The user can read the table the AI can't, or a script would have nothing to give away.
    'grant select, references on susun_e2e_unseen to susun_e2e_owner, susun_e2e_viewer'
  ])
})
test.afterAll(async () => {
  await asAdmin([
    ...DROP_OBJECTS,
    'revoke create on schema public from susun_e2e_owner, susun_e2e_viewer',
    ...ROLES.map((role) => `drop role if exists ${role}`)
  ])
})
test.beforeEach(async () => {
  t = await launch({ SUSUN_AGENT_PORT: '47899' })
  page = t.page
})
test.afterEach(async () => {
  await t.close()
})

test('the AI’s queries log in as the account chosen for it, and stay on it', async () => {
  await connect(2)
  expect(await whoRuns()).toBe('susun_e2e_ai')
  expect(await tool('get_state')).toMatchObject({ connection: { account: 'susun_e2e_ai' } })

  // The user switches their own account: the AI's session is not theirs to move.
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: /^Switch account/ }).click()
  await page.getByRole('menuitemradio', { name: 'susun_e2e_viewer' }).click()
  await expect(page.getByRole('button', { name: /^Connection: / })).toContainText(
    'susun_e2e_viewer'
  )
  expect(await whoRuns()).toBe('susun_e2e_ai')

  // Its reads of the schema go through a session of its own, as its account too.
  const aiSessions = async (): Promise<number> =>
    Number(
      (
        (await tool('run_query', {
          sql: "select count(*) from pg_stat_activity where usename = 'susun_e2e_ai'"
        })) as { rows: unknown[][] }
      ).rows[0][0]
    )
  const before = await aiSessions()
  expect(await tool('list_tables')).toMatchObject({ tables: expect.any(Array) })
  expect(await tool('list_objects')).toMatchObject({ objects: expect.any(Array) })
  expect(await aiSessions()).toBe(before + 1)

  // It sees only what its account may use: Postgres would show it every table in the catalog.
  const names = ((await tool('list_tables')) as { tables: { name: string }[] }).tables.map(
    (x) => x.name
  )
  expect(names).toContain('susun_e2e_seen')
  expect(names).not.toContain('susun_e2e_unseen')
  expect(names).not.toContain('susun_e2e_view')
  expect(await tool('describe_table', { name: 'susun_e2e_unseen' })).toMatch(
    /no table or view named susun_e2e_unseen/
  )
  // The key from the table it can't see to the one it can is left out too.
  expect(await tool('describe_table', { name: 'susun_e2e_seen' })).toMatchObject({
    referencedBy: []
  })
  const objects = ((await tool('list_objects')) as { objects: { name: string }[] }).objects.map(
    (x) => x.name
  )
  expect(objects).not.toContain('susun_e2e_fn')
  expect(objects).not.toContain('susun_e2e_view')
  expect(await tool('read_object', { kind: 'view', name: 'susun_e2e_view' })).toMatch(
    /no view named susun_e2e_view/
  )

  // A preview runs as the user, so an AI with an account of its own can't ask for one: nothing
  // opens and nobody is asked. It is told to leave the script in a tab instead.
  const tabsTold = async (): Promise<{ kind: string; inFront?: true }[]> =>
    ((await tool('get_state')) as { tabs: { kind: string; inFront?: true }[] }).tabs
  const open = await tabsTold()
  const sql =
    'create table susun_e2e_new (id int primary key, u int references susun_e2e_unseen (id))'
  expect(await tool('preview_script', { sql })).toMatch(/uses an account of its own.*open_query/)
  expect(await tabsTold()).toEqual(open)
  await expect(page.getByRole('tab', { name: /^Preview: / })).toHaveCount(0)
  // The user previews it themselves, and the AI isn't told of the preview's tab: which table it
  // shows, or that it opened at all, says how the script went.
  await tool('open_query', { sql })
  await t.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { buttons?: string[] }
      return {
        response: Math.max(options.buttons?.indexOf('Preview') ?? 0, 0),
        checkboxChecked: false
      }
    }) as typeof dialog.showMessageBox
  })
  const withScript = await tabsTold()
  expect(withScript).toHaveLength(open.length + 1)
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(page.getByRole('tab', { name: /^Preview: / })).toBeVisible()
  expect(await tabsTold()).toEqual(withScript)
  expect(JSON.stringify(await tabsTold())).not.toMatch(/susun_e2e_new|Preview: /)
  expect(await tool('read_tab')).toMatchObject({ kind: 'query' })

  // The user's own SQL (history, saved queries) was run as the user, and isn't shared with an
  // account of the AI's own, which may see less.
  for (const name of ['list_history', 'list_saved_queries']) {
    expect(await tool(name), name).toMatch(/only when AI access uses the account the user/)
  }

  await page.getByRole('tab', { name: /^AI activity/ }).click()
  await expect(page.getByRole('note', { name: 'The AI’s account' })).toContainText(
    'AI queries log in as susun_e2e_ai'
  )
  // Nothing of the user's is left unsaved at close.
  await page.getByRole('tab', { name: 'Tables' }).click()
})

test('they log in as the user’s account when the user chooses that, and the app says so', async () => {
  await connect('own')
  expect(await whoRuns()).toBe('susun_e2e_owner')
  // The AI sees what the user sees, so the user's own SQL may go to it.
  expect(await tool('list_history')).toMatchObject({ runs: expect.any(Array) })
  // And it may ask for a preview, and is told what it shows.
  await t.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { buttons?: string[] }
      return {
        response: Math.max(options.buttons?.indexOf('Preview') ?? 0, 0),
        checkboxChecked: false
      }
    }) as typeof dialog.showMessageBox
  })
  const preview = await tool('preview_script', {
    sql: 'create table susun_e2e_new (id int primary key, u int references susun_e2e_unseen (id))'
  })
  expect(preview).toMatchObject({
    summary: '1 table added',
    tables: [{ table: 'public.susun_e2e_new', status: 'added' }]
  })
  expect(await tool('preview_script', { sql: "copy susun_e2e_seen to program 'true'" })).toMatch(
    /reaches outside the database/
  )

  await page.getByRole('tab', { name: /^AI activity/ }).click()
  const note = page.getByRole('note', { name: 'The AI’s account' })
  await expect(note).toContainText('AI queries log in as your account, susun_e2e_owner')
  await expect(note.getByRole('button', { name: 'Copy SQL to make one' })).toBeVisible()
})

test('a switch of the user’s account stops an AI query only where it reads as that account', async () => {
  // Starts an AI query on `table` that waits for a lock, switches the user's account while it
  // does, then lets it go on. Returns its answer.
  const acrossSwitch = async (table: string): Promise<unknown> => {
    const client = new Client({ connectionString: URL_ })
    await client.connect()
    try {
      await client.query(`begin; lock table ${table} in access exclusive mode`)
      const answer = tool('run_query', { sql: `select current_user, count(*) from ${table}` })
      const waiting = `select 1 from pg_locks where relation = '${table}'::regclass and not granted`
      await expect.poll(async () => (await client.query(waiting)).rows.length).toBe(1)
      await page.getByRole('button', { name: /^Connection: / }).click()
      await page.getByRole('menuitem', { name: /^Switch account/ }).click()
      await page.getByRole('menuitemradio', { name: 'susun_e2e_viewer' }).click()
      // The whole text: while it is switching, it says “Connecting to accounts as …”.
      await expect(page.getByRole('button', { name: /^Connection: / })).toHaveText(
        /^accounts\s*susun_e2e_viewer$/
      )
      await client.query('commit')
      return await answer
    } finally {
      await client.end()
    }
  }

  // An account of the AI's own isn't the user's to switch: its query finishes.
  await connect(2)
  expect(await acrossSwitch('susun_e2e_seen')).toMatchObject({ rows: [['susun_e2e_ai', '0']] })
  expect(await whoRuns()).toBe('susun_e2e_ai')

  // The user's account is: the query is stopped, the AI is told why, and the next one reads as
  // the account switched to.
  await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    for (const saved of await api.connections.list()) await api.connections.remove(saved.id)
  })
  await connect('own')
  expect(await acrossSwitch('susun_e2e_unseen')).toMatch(/^The user switched to another account/)
  expect(await whoRuns()).toBe('susun_e2e_viewer')
})

test('changing “AI access uses” while connected takes effect at once', async () => {
  await connect('own')
  expect(await whoRuns()).toBe('susun_e2e_owner')
  expect(await tool('list_tables')).toMatchObject({ tables: expect.any(Array) })
  expect(await tool('list_history')).toMatchObject({ runs: expect.any(Array) })

  // Saved again (as another window's connect screen would), now with an account for the AI.
  await page.evaluate(
    async ([roles, password]) => {
      const api = (window as unknown as { api: Api }).api
      const saved = (await api.connections.list()).find((c) => c.name === 'accounts')
      if (!saved) throw new Error('not saved')
      await api.connections.save({
        id: saved.id,
        name: saved.name,
        config: saved.config,
        accounts: roles.map((user) => ({ user, password })),
        account: 0,
        aiAccess: 2
      })
    },
    [ROLES, PASSWORD] as const
  )
  // The sessions opened as the user's account are gone: the next ones log in as the AI's.
  expect(await whoRuns()).toBe('susun_e2e_ai')
  expect(await tool('list_history')).toMatch(/only when AI access uses the account the user/)
  expect(await tool('list_tables')).toMatchObject({ tables: expect.any(Array) })
  const aiOwned = (
    (await tool('run_query', {
      sql: "select count(*) from pg_stat_activity where usename = 'susun_e2e_owner' and backend_type = 'client backend' and application_name = ''"
    })) as { rows: unknown[][] }
  ).rows[0][0]
  // Only the user's own session is left logged in as the user (the AI's were closed).
  expect(Number(aiOwned)).toBeLessThanOrEqual(1)
})

test('until the user chooses, an AI app reads nothing of the database', async () => {
  await connect('off')
  expect(await tool('get_state')).toEqual({
    connected: true,
    connection: { name: 'accounts', database: 'postgres' },
    aiAccess: expect.stringMatching(/not allowed/)
  })
  for (const [name, args] of [
    ['list_tables', {}],
    ['describe_table', { name: 'pg_class' }],
    ['run_query', { sql: 'select 1' }],
    ['open_table', { name: 'pg_class' }],
    ['open_query', { sql: 'select 1' }],
    ['read_tab', {}]
  ] as const) {
    expect(await tool(name, args), name).toMatch(/AI access is not allowed on this connection/)
  }
  // No tab was opened for it.
  await expect(page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab')).toHaveCount(0)

  await page.getByRole('tab', { name: /^AI activity/ }).click()
  const note = page.getByRole('note', { name: 'The AI’s account' })
  await expect(note).toContainText('AI apps can’t read this database')
  await expect(note.getByRole('button', { name: 'Copy SQL to make one' })).toBeVisible()
})

test('a connection that isn’t saved has nowhere to allow it, so it is refused', async () => {
  await page.getByLabel('Host').fill(admin?.hostname ?? '')
  await page.getByLabel('Port').fill(admin?.port || '5432')
  await page.getByRole('textbox', { name: 'User' }).fill(ROLES[0])
  await page.locator('input[type="password"]').fill(PASSWORD)
  await page.getByLabel('Database').fill(decodeURIComponent(admin?.pathname.slice(1) ?? ''))
  // Even with an account chosen: the choice is kept only by saving.
  await page.getByRole('combobox', { name: 'AI access uses' }).click()
  await page.getByRole('option', { name: 'The account you’re connected as' }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
  status = await page.evaluate(async () => {
    const api = (window as unknown as { api: Api }).api
    await api.settings.set({ aiAccess: true })
    for (;;) {
      const s = await api.agent.status()
      if (s.listening || s.error) return s
      await new Promise((r) => setTimeout(r, 50))
    }
  })
  expect(await tool('run_query', { sql: 'select 1' })).toMatch(/needs a saved connection/)
  expect(await tool('list_tables')).toMatch(/needs a saved connection/)
})

test('a change runs as the account AI access uses, which may not be able to make it', async () => {
  const ask = async (sql: string): Promise<{ question: Page; answer: Promise<unknown> }> => {
    const opened = t.app.waitForEvent('window', { timeout: 10_000 })
    const answer = tool('run_change', { sql })
    return { question: await opened, answer }
  }
  const rows = async (table: string): Promise<number> => {
    const client = new Client({ connectionString: URL_ })
    await client.connect()
    try {
      return Number((await client.query(`select count(*) as n from ${table}`)).rows[0].n)
    } finally {
      await client.end()
    }
  }

  // The user is the owner here, and the AI has an account that can only read: approving doesn't
  // lend it the user's rights.
  await connect(2, true)
  const refused = await ask('insert into susun_e2e_seen values (1)')
  await expect(refused.question.getByRole('main')).toContainText(
    'as susun_e2e_ai (the account kept for AI access)'
  )
  await refused.question.getByRole('button', { name: 'Run', exact: true }).click()
  expect(await refused.answer).toMatch(/permission denied for table susun_e2e_seen/)
  await expect(refused.question.getByRole('alert')).toContainText('permission denied')
  expect(await rows('susun_e2e_seen')).toBe(0)

  // Given the right to, it can. The question before closes to make way for this one.
  await asAdmin(['grant insert on susun_e2e_seen to susun_e2e_ai'])
  const allowed = await ask('insert into susun_e2e_seen values (1) returning id')
  await expectClosed(refused.question)
  await allowed.question.getByRole('button', { name: 'Run', exact: true }).click()
  expect(await allowed.answer).toMatchObject({ rows: [[1]] })
  expect(await rows('susun_e2e_seen')).toBe(1)
  await asAdmin(['revoke insert on susun_e2e_seen from susun_e2e_ai', 'delete from susun_e2e_seen'])

  // Switching accounts, or turning the setting off, ends what was asked before it.
  const waiting = await ask('insert into susun_e2e_seen values (2)')
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: /^Switch account/ }).click()
  await page.getByRole('menuitemradio', { name: 'susun_e2e_viewer' }).click()
  expect(await waiting.answer).toMatch(/withdrawn before the user answered/)
  const late = await ask('insert into susun_e2e_seen values (3)')
  await page.evaluate(
    async ([roles, password]) => {
      const api = (window as unknown as { api: Api }).api
      const saved = (await api.connections.list()).find((c) => c.name === 'accounts')
      if (!saved) throw new Error('not saved')
      await api.connections.save({
        id: saved.id,
        name: saved.name,
        config: saved.config,
        accounts: roles.map((user) => ({ user, password })),
        account: 0,
        aiAccess: 2,
        aiWrites: false
      })
    },
    [ROLES, PASSWORD] as const
  )
  await late.question.getByRole('button', { name: 'Run', exact: true }).click()
  expect(await late.answer).toMatch(/Asking for changes isn’t turned on/)
  expect(await rows('susun_e2e_seen')).toBe(0)
})
