import { expect, test, type Locator, type Page } from '@playwright/test'
import { Client } from 'pg'
import { launch, type TestApp } from './app'

// Row-level security on Postgres: the mark in the Tables view, the Structure view's policies, and
// SQL: Create table with them. Runs only when SUSUN_TEST_POSTGRES names a server, as a URL to a
// database the test may make tables in. SQL Server's is in mssql.spec.ts.
const URL_ = process.env.SUSUN_TEST_POSTGRES
const server = URL_ ? new URL(URL_) : undefined

let t: TestApp
let page: Page

async function asAdmin(sql: string): Promise<void> {
  const client = new Client({ connectionString: URL_ })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

const DROP =
  'drop table if exists susun_e2e_orders, susun_e2e_locked, susun_e2e_plain, susun_e2e_narrowed'

test.skip(!URL_, 'needs SUSUN_TEST_POSTGRES')

test.beforeAll(async () => {
  await asAdmin(`${DROP};
    create table susun_e2e_orders (id int primary key, customer text not null);
    alter table susun_e2e_orders enable row level security;
    create policy own_orders on susun_e2e_orders using (customer = current_user);
    create policy no_negatives on susun_e2e_orders as restrictive for insert to pg_monitor
      with check (id > 0);
    create table susun_e2e_locked (id int primary key);
    alter table susun_e2e_locked enable row level security;
    create table susun_e2e_plain (id int primary key);
    create table susun_e2e_narrowed (id int primary key);
    alter table susun_e2e_narrowed enable row level security;
    create policy a_narrow on susun_e2e_narrowed as restrictive using (id > 0);
    create policy b_adds on susun_e2e_narrowed for insert;
    create policy c_none on susun_e2e_narrowed as restrictive for select`)
  t = await launch()
  page = t.page
  await page.getByLabel('Host').fill(server?.hostname ?? '')
  await page.getByLabel('Port').fill(server?.port || '5432')
  await page.getByRole('textbox', { name: 'User' }).fill(decodeURIComponent(server?.username ?? ''))
  await page.locator('input[type="password"]').fill(decodeURIComponent(server?.password ?? ''))
  await page.getByLabel('Database').fill(decodeURIComponent(server?.pathname.slice(1) ?? ''))
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
})
test.afterAll(async () => {
  await t?.close()
  await asAdmin(DROP).catch(() => {})
})

const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) })

// The innermost section with the heading: the pane around it is one too.
const section = (): Locator =>
  page
    .locator('section:visible')
    .filter({ has: page.getByRole('heading', { name: 'Row-level security' }) })
    .last()

async function structureOf(name: string): Promise<void> {
  await table(name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View structure' }).click()
  await expect(page.getByLabel('Table name')).toHaveValue(name)
}

test('the Tables view marks the tables that have it on', async () => {
  await expect(table('susun_e2e_orders')).toHaveText('susun_e2e_ordersRLS')
  await expect(table('susun_e2e_orders')).toHaveAttribute(
    'title',
    'public.susun_e2e_orders (row-level security is on)'
  )
  await expect(table('susun_e2e_locked')).toHaveText('susun_e2e_lockedRLS')
  await expect(table('susun_e2e_plain')).toHaveText('susun_e2e_plain')
})

test('the Structure view lists a table’s policies and says what they do', async () => {
  await structureOf('susun_e2e_orders')
  await expect(section()).toContainText('On. An account uses only the rows these policies allow.')
  const rows = section().getByRole('table', { name: 'Policies' }).getByRole('row')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1).getByRole('cell')).toHaveText([
    'no_negatives',
    'insert',
    'pg_monitor',
    'restrictive',
    '',
    '(id > 0)'
  ])
  await expect(rows.nth(2).getByRole('cell')).toHaveText([
    'own_orders',
    'all',
    'public',
    'permissive',
    '(customer = CURRENT_USER)',
    'Same as Using'
  ])

  await structureOf('susun_e2e_locked')
  await expect(section()).toContainText('On, with no policies, so an account sees no rows.')
  await structureOf('susun_e2e_plain')
  await expect(section()).toContainText('Off.')
  await expect(section().getByRole('table')).toHaveCount(0)
})

test('it says so when the policies there let no rows be read', async () => {
  await structureOf('susun_e2e_narrowed')
  await expect(section()).toContainText('On, but no permissive policy lets rows be read')
  const rows = section().getByRole('table', { name: 'Policies' }).getByRole('row')
  const rules = (row: number): Locator => rows.nth(row).getByRole('cell')
  await expect(rules(1)).toHaveText([
    'a_narrow',
    'all',
    'public',
    'restrictive',
    '(id > 0)',
    'Same as Using'
  ])
  // What a policy leaves out: a permissive one allows nothing, a restrictive one limits nothing.
  await expect(rules(2)).toHaveText([
    'b_adds',
    'insert',
    'public',
    'permissive',
    '',
    'None: no rows'
  ])
  await expect(rules(3)).toHaveText([
    'c_none',
    'select',
    'public',
    'restrictive',
    'None: no limit',
    ''
  ])
})

test('SQL: Create table makes the policies too', async () => {
  await table('susun_e2e_orders').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'SQL: Create table' }).click()
  const editor = page.locator('.cm-content:visible').last()
  await expect(editor).toContainText(
    'alter table "public"."susun_e2e_orders" enable row level security;'
  )
  await expect(editor).toContainText(
    'create policy "no_negatives" on "public"."susun_e2e_orders" as restrictive for insert to "pg_monitor" with check ((id > 0));'
  )
})

test('turning it on in a query tab shows at once', async () => {
  await structureOf('susun_e2e_plain')
  await page.getByRole('button', { name: 'New query' }).first().click()
  await page.locator('.cm-content:visible').last().click()
  await page.keyboard.insertText('alter table susun_e2e_plain enable row level security')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(table('susun_e2e_plain')).toHaveText('susun_e2e_plainRLS')
  await structureOf('susun_e2e_plain')
  await expect(section()).toContainText('On, with no policies')
})
