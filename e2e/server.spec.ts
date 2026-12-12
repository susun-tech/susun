import { expect, test, type Locator, type Page } from '@playwright/test'
import { Client } from 'pg'
import { connectSqlite, launch, makeDatabase, type TestApp } from './app'

// The Server tab and a table's Maintenance menu: on SQLite always, and on Postgres (processes with
// Kill, and the account forms) when SUSUN_TEST_POSTGRES names a server, as an account that may
// create roles.

const URL_ = process.env.SUSUN_TEST_POSTGRES
const ACCOUNT = 'susun_e2e_server'

async function openServer(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: 'Server tools' }).click()
  await expect(page.getByRole('heading', { name: 'Server' })).toBeVisible()
}

test.describe('on SQLite', () => {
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

  test('shows its settings and size, with no processes or users', async () => {
    await openServer(page)
    const views = page.getByRole('radiogroup', { name: 'Show' })
    await expect(views.getByRole('radio')).toHaveText(['Variables', 'Status'])
    await expect(page.getByRole('gridcell', { name: 'journal_mode' })).toBeVisible()
    await page.getByLabel('Filter variables').fill('page')
    await expect(page.getByRole('gridcell', { name: 'page_size' })).toBeVisible()
    await expect(page.getByRole('gridcell', { name: 'journal_mode' })).toHaveCount(0)
    await views.getByRole('radio', { name: 'Status' }).click()
    await expect(page.getByRole('gridcell', { name: 'Size in bytes' })).toBeVisible()
  })

  test('a table’s Maintenance runs its statement in a query tab', async () => {
    await page.getByRole('treeitem', { name: /^books\b/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Maintenance' }).click()
    await page.getByRole('menuitem', { name: 'Check integrity' }).click()
    await expect(page.locator('.cm-content').last()).toHaveText('pragma integrity_check("books");')
    await expect(page.getByRole('gridcell', { name: 'ok' })).toBeVisible()
  })
})

test.describe('on PostgreSQL', () => {
  test.skip(!URL_, 'needs SUSUN_TEST_POSTGRES')
  const admin = URL_ ? new URL(URL_) : undefined
  let t: TestApp
  let page: Page
  let other: Client

  async function asAdmin(sql: string): Promise<unknown[]> {
    const client = new Client({ connectionString: URL_ })
    await client.connect()
    try {
      return (await client.query(sql)).rows
    } finally {
      await client.end()
    }
  }

  test.beforeAll(async () => {
    await asAdmin(`drop role if exists ${ACCOUNT}`)
    t = await launch()
    page = t.page
    await page.getByLabel('Host').fill(admin?.hostname ?? '')
    await page.getByLabel('Port').fill(admin?.port || '5432')
    await page
      .getByRole('textbox', { name: 'User' })
      .fill(decodeURIComponent(admin?.username ?? ''))
    await page.locator('input[type="password"]').fill(decodeURIComponent(admin?.password ?? ''))
    await page.getByLabel('Database').fill(decodeURIComponent(admin?.pathname.slice(1) ?? ''))
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.getByRole('button', { name: /^Connection: / }).waitFor()
    // Confirmations are answered yes.
    await t.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({
        response: 0,
        checkboxChecked: false
      })) as typeof dialog.showMessageBox
    })
  })
  test.afterAll(async () => {
    await other?.end().catch(() => {})
    await t?.close()
    await asAdmin(`drop role if exists ${ACCOUNT}`)
  })

  const row = (text: string): Locator =>
    page.getByRole('table', { name: 'Processes' }).getByRole('row').filter({ hasText: text })

  test('lists other connections, and ends one', async () => {
    other = new Client({ connectionString: URL_, application_name: 'susun-e2e-victim' })
    other.on('error', () => {})
    await other.connect()
    await openServer(page)
    await expect(row('susun-e2e-victim')).toHaveCount(1)
    await row('susun-e2e-victim').getByRole('button', { name: 'End connection' }).click()
    await expect(row('susun-e2e-victim')).toHaveCount(0)
    await expect(other.query('select 1')).rejects.toThrow()
  })

  test('adds a user, grants it a table, and drops it', async () => {
    await page.getByRole('radio', { name: 'Users' }).click()
    await page.getByRole('button', { name: 'Add user…' }).click()
    const form = page.getByRole('dialog', { name: 'Add a user' })
    await form.getByLabel('User name').fill(ACCOUNT)
    await form.getByLabel('Password', { exact: true }).fill('secret pass')
    // The password isn't shown in the SQL.
    await expect(form.getByLabel('SQL to run')).toHaveText(
      `create role "${ACCOUNT}" login password '••••••••';`
    )
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(form).toHaveCount(0)

    await page.getByRole('list', { name: 'Users' }).getByRole('button', { name: ACCOUNT }).click()
    await page.getByRole('button', { name: 'Grant or revoke…' }).click()
    const grant = page.getByRole('dialog', { name: /^Grant or revoke/ })
    await expect(grant.getByLabel('SQL to run')).toHaveText(
      `grant select on all tables in schema "public" to "${ACCOUNT}";`
    )
    await grant.getByRole('button', { name: 'Run' }).click()
    await expect(grant).toHaveCount(0)
    expect(
      await asAdmin(`select 1 from pg_roles where rolname = '${ACCOUNT}' and rolcanlogin`)
    ).toHaveLength(1)

    await page.getByRole('button', { name: 'Drop user…' }).click()
    await page
      .getByRole('dialog', { name: /^Drop/ })
      .getByRole('button', { name: 'Drop user' })
      .click()
    await expect(
      page.getByRole('list', { name: 'Users' }).getByRole('button', { name: ACCOUNT })
    ).toHaveCount(0)
  })
})
