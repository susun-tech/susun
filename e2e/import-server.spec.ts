import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { Client } from 'pg'
import { launch, type TestApp } from './app'

// An import into a server, which inserts on a connection of its own in one transaction and can be
// cancelled part way. This runs only when SUSUN_TEST_POSTGRES names one (as in
// src/main/db/readonly.conformance.test.ts), as a login that may create tables.
const URL_ = process.env.SUSUN_TEST_POSTGRES
const admin = URL_ ? new URL(URL_) : undefined

const TABLE = 'susun_e2e_import'
// A table whose trigger takes a millisecond a row, so an import into it is still going when it
// is cancelled.
const SLOW = 'susun_e2e_import_slow'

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
  await asAdmin(`drop table if exists ${TABLE}, ${SLOW}`)
  await asAdmin('drop function if exists susun_e2e_nap()')
}

test.skip(!URL_, 'needs SUSUN_TEST_POSTGRES')

test.beforeAll(async () => {
  await drop()
  await asAdmin(
    `create table ${TABLE} (id int primary key, at timestamp, amount numeric, ok boolean, doc jsonb)`
  )
  await asAdmin(`create table ${SLOW} (id int primary key)`)
  await asAdmin(
    `create function susun_e2e_nap() returns trigger language plpgsql as $$ begin perform pg_sleep(0.001); return new; end $$`
  )
  await asAdmin(
    `create trigger nap before insert on ${SLOW} for each row execute function susun_e2e_nap()`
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

async function pick(path: string): Promise<void> {
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
  }, path)
}

const dialog = (): Locator => page.getByRole('dialog', { name: /^Import into/ })
const pill = (): Locator => page.getByRole('button', { name: /^Import(ed|ing| failed)/ })

async function importInto(name: string, path: string): Promise<void> {
  await pick(path)
  await page.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) }).click({ button: 'right' })
  await page.getByRole('menu').last().getByRole('menuitem', { name: 'Import from CSV…' }).click()
  await dialog().getByRole('button', { name: 'Import' }).click()
}

test('the database turns each field into its column’s type', async () => {
  const path = join(t.dir, 'rows.csv')
  const lines = ['id,at,amount,ok,doc']
  for (let i = 1; i <= 20000; i++)
    lines.push(`${i},2026-12-10 01:02:03.456789,${i}.5,true,"{""n"":${i}}"`)
  writeFileSync(path, lines.join('\n'))
  await importInto(TABLE, path)
  await expect(pill()).toHaveText('Imported 20,000 rows')
  const rows = await asAdmin<{ count: string; at: string; amount: string; ok: boolean; n: number }>(
    `select count(*) over () as count, at::text, amount::text, ok, (doc->>'n')::int as n from ${TABLE} where id = 20000`
  )
  expect(rows).toEqual([
    { count: '1', at: '2026-12-10 01:02:03.456789', amount: '20000.5', ok: true, n: 20000 }
  ])
  expect((await asAdmin<{ count: string }>(`select count(*) from ${TABLE}`))[0].count).toBe('20000')
})

test('an import under way says how far it is, and Cancel keeps none of it and stops the server', async () => {
  await pill().click()
  await page.getByRole('dialog', { name: 'Imports' }).getByRole('button', { name: 'Clear' }).click()
  const path = join(t.dir, 'slow.csv')
  writeFileSync(path, `id\n${Array.from({ length: 200000 }, (_, i) => i + 1).join('\n')}\n`)
  await importInto(SLOW, path)
  await expect(pill()).toHaveText(/^Importing… [1-9][\d,]* rows \(\d+%\)$/)
  await pill().click()
  const imports = page.getByRole('dialog', { name: 'Imports' })
  await expect(imports.getByRole('status')).toHaveText(/rows so far/)
  await imports.getByRole('button', { name: 'Cancel' }).click()
  await expect(pill()).toHaveCount(0)

  expect((await asAdmin<{ count: string }>(`select count(*) from ${SLOW}`))[0].count).toBe('0')
  await expect
    .poll(async () => {
      const rows = await asAdmin<{ count: string }>(
        `select count(*) from pg_stat_activity where pid <> pg_backend_pid() and query like '%${SLOW}%' and state <> 'idle'`
      )
      return rows[0].count
    })
    .toBe('0')
})
