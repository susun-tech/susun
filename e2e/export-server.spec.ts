import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { Client } from 'pg'
import { launch, type TestApp } from './app'

// Export from a server, which reads on a connection of its own and can be cancelled part way.
// This runs only when SUSUN_TEST_POSTGRES names one (as in
// src/main/db/readonly.conformance.test.ts), as a login that may create tables.
const URL_ = process.env.SUSUN_TEST_POSTGRES
const admin = URL_ ? new URL(URL_) : undefined

const TABLE = 'susun_e2e_export'
// A view that waits at every twentieth row, a millisecond (some 15 on Windows), so an export of it is
// still going when it is cancelled.
const SLOW = 'susun_e2e_slow'

let t: TestApp
let page: Page

async function asAdmin<T = unknown>(sql: string): Promise<T[]> {
  const client = new Client({ connectionString: URL_ })
  await client.connect()
  try {
    return (await client.query(sql)).rows as T[]
  } finally {
    await client.end()
  }
}

async function drop(): Promise<void> {
  await asAdmin(`drop view if exists ${SLOW}`)
  await asAdmin(`drop table if exists ${TABLE}`)
}

test.skip(!URL_, 'needs SUSUN_TEST_POSTGRES')

test.beforeAll(async () => {
  await drop()
  await asAdmin(
    `create table ${TABLE} as select n, 9007199254740993::bigint as big, ` +
      `timestamp '2026-12-10 01:02:03.456789' as at, 'row ' || n as label ` +
      `from generate_series(1, 30000) n`
  )
  await asAdmin(
    `create view ${SLOW} as select n, case when n % 20 = 0 then pg_sleep(0.001)::text end as nap ` +
      `from generate_series(1, 200000) n`
  )
  t = await launch()
  page = t.page
  await page.getByLabel('Host').fill(admin?.hostname ?? '')
  await page.getByLabel('Port').fill(admin?.port || '5432')
  await page.getByRole('textbox', { name: 'User' }).fill(decodeURIComponent(admin?.username ?? ''))
  await page.locator('input[type="password"]').fill(decodeURIComponent(admin?.password ?? ''))
  await page.getByLabel('Database').fill(decodeURIComponent(admin?.pathname.slice(1) ?? ''))
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
})
test.afterAll(async () => {
  await t?.close()
  await drop()
})

async function saveTo(path: string): Promise<void> {
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, path)
}

const menu = (): Locator => page.getByRole('menu').last()
const pill = (): Locator => page.getByRole('button', { name: /^Export(ed|ing| failed)/ })

async function exportFromMenu(name: string, format: string): Promise<void> {
  await page.getByRole('treeitem', { name: new RegExp(`^${name}`) }).click({ button: 'right' })
  await menu().getByRole('menuitem', { name: 'Export' }).click()
  await menu().getByRole('menuitem', { name: format }).click()
}

test('a table’s rows stream to a file, with values as the database writes them', async () => {
  const path = join(t.dir, 'rows.csv')
  await saveTo(path)
  await exportFromMenu(TABLE, 'CSV…')
  await expect(pill()).toHaveText('Exported 30,000 rows')
  const lines = readFileSync(path, 'utf8').split('\n')
  expect(lines).toHaveLength(30_002)
  expect(lines[0]).toBe('n,big,at,label')
  expect(lines[1]).toBe('1,9007199254740993,2026-12-10 01:02:03.456789,row 1')
  expect(lines[30_000]).toBe('30000,9007199254740993,2026-12-10 01:02:03.456789,row 30000')
})

test('an export under way says how far it is, and Cancel stops it and the server', async () => {
  const path = join(t.dir, 'slow.csv')
  await saveTo(path)
  await exportFromMenu(SLOW, 'CSV…')
  await expect(pill()).toHaveText(/^Exporting… [1-9][\d,]* rows$/)
  await pill().click()
  const exports = page.getByRole('dialog', { name: 'Exports' })
  await expect(exports.getByRole('status')).toHaveText(/rows so far/)
  await exports.getByRole('button', { name: 'Cancel' }).click()
  // The cancelled one goes; the first test's stays.
  await expect(exports.getByRole('listitem')).toHaveCount(1)
  await expect(exports.getByRole('listitem')).toHaveText(/rows\.csv/)
  await page.keyboard.press('Escape')

  expect(existsSync(path)).toBe(false)
  expect(readdirSync(t.dir).filter((f) => f.startsWith('slow'))).toEqual([])
  // The statement isn't left running on the server.
  await expect
    .poll(async () => {
      const rows = await asAdmin<{ count: string }>(
        `select count(*) from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() and query like '%${SLOW}%'`
      )
      return rows[0].count
    })
    .toBe('0')
})
