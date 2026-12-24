import { expect, test, type Locator, type Page } from '@playwright/test'
import { Connection, Request } from 'tedious'
import { launch, type TestApp } from './app'

// SQL Server in the app: connecting, the table list, a table's rows (paged with OFFSET ... FETCH)
// and editing one, a script of GO batches, the structure editor, views and routines, and the
// Server tab. Runs only when SUSUN_TEST_MSSQL names a server, as a URL
// (`mssql://user:password@host:port/database`) to a database the test may make tables in.
const URL_ = process.env.SUSUN_TEST_MSSQL
const server = URL_ ? new URL(URL_) : undefined

let t: TestApp
let page: Page

// Runs SQL as the test's own admin, outside the app.
async function asAdmin(sql: string): Promise<unknown[][]> {
  const conn = new Connection({
    server: server?.hostname ?? '',
    authentication: {
      type: 'default',
      options: {
        userName: decodeURIComponent(server?.username ?? ''),
        password: decodeURIComponent(server?.password ?? '')
      }
    },
    options: {
      port: Number(server?.port || 1433),
      database: decodeURIComponent(server?.pathname.slice(1) ?? ''),
      encrypt: true,
      trustServerCertificate: true
    }
  })
  await new Promise<void>((resolve, reject) =>
    conn.connect((err) => (err ? reject(err) : resolve()))
  )
  try {
    return await new Promise((resolve, reject) => {
      const rows: unknown[][] = []
      const request = new Request(sql, (err) => (err ? reject(err) : resolve(rows)))
      request.on('row', (columns) => rows.push(columns.map((c: { value: unknown }) => c.value)))
      conn.execSqlBatch(request)
    })
  } finally {
    conn.close()
  }
}

// The policy goes first, since it holds on to its table and function.
const DROP_SECURED = `drop security policy if exists susun_e2e_policy;
  drop view if exists susun_e2e_seen; drop table if exists susun_e2e_secured; drop function if exists dbo.susun_e2e_rule`

test.skip(!URL_, 'needs SUSUN_TEST_MSSQL')

test.beforeAll(async () => {
  await asAdmin(DROP_SECURED)
  await asAdmin(`drop view if exists susun_e2e_names; drop table if exists susun_e2e_people;
    create table susun_e2e_people (id int identity primary key, name nvarchar(40) not null, born date);
    insert into susun_e2e_people (name, born)
      select top 250 concat(N'person ', row_number() over (order by (select null))), '2000-01-02'
      from sys.all_objects;
    exec('create view susun_e2e_names as select name from susun_e2e_people')`)
  t = await launch()
  page = t.page
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: 'SQL Server' }).click()
  await expect(page.getByLabel('Port', { exact: true })).toHaveValue('1433')
  await page.getByLabel('Host', { exact: true }).fill(server?.hostname ?? '')
  await page.getByLabel('Port', { exact: true }).fill(server?.port || '1433')
  await page
    .getByRole('textbox', { name: 'User', exact: true })
    .fill(decodeURIComponent(server?.username ?? ''))
  await page
    .getByLabel('Password', { exact: true })
    .fill(decodeURIComponent(server?.password ?? ''))
  await page.getByLabel('Database').fill(decodeURIComponent(server?.pathname.slice(1) ?? ''))
  // A server in a container has a certificate of its own making.
  await page.getByRole('radio', { name: 'Require' }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
})
test.afterAll(async () => {
  await t?.close()
  await asAdmin(DROP_SECURED).catch(() => {})
  await asAdmin('drop view if exists susun_e2e_names; drop table if exists susun_e2e_people').catch(
    () => {}
  )
})

const table = (name: string): Locator =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) })

test('lists the tables by schema, and pages through a table’s rows', async () => {
  await expect(page.getByRole('treeitem', { name: /^dbo/ })).toBeVisible()
  await table('susun_e2e_people').dblclick()
  await expect(page.getByRole('gridcell', { name: 'person 1', exact: true })).toBeVisible()
  await expect(page.getByRole('gridcell', { name: '2000-01-02' }).first()).toBeVisible()
  await expect(page.getByRole('status')).toHaveText(/Rows 1–100/)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByRole('status')).toHaveText(/Rows 101–200/)
  await expect(page.getByRole('gridcell', { name: 'person 101', exact: true })).toBeVisible()
})

test('edits a cell and saves it', async () => {
  await page.getByRole('gridcell', { name: 'person 101', exact: true }).dblclick()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.keyboard.type('Ada')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
  expect(await asAdmin('select name from susun_e2e_people where id = 101')).toEqual([['Ada']])
})

test('runs a script of GO batches, each sent whole', async () => {
  await page.getByRole('button', { name: 'New query' }).first().click()
  await page.locator('.cm-content').last().click()
  await page.keyboard.type(
    "declare @n int = 3;\nselect @n * 14 as answer;\ngo\nselect count(*) as people from susun_e2e_people where name like N'person%'"
  )
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('gridcell', { name: '249' })).toBeVisible()
  await page
    .getByRole('tablist', { name: 'Results' })
    .getByRole('tab', { name: 'Result 1' })
    .click()
  await expect(page.getByRole('gridcell', { name: '42' })).toBeVisible()
})

test('changes a table’s structure after showing the SQL', async () => {
  await table('susun_e2e_people').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View structure' }).click()
  await page.getByRole('button', { name: 'Add a column' }).click()
  await page.getByLabel('Column 4 name').fill('city')
  await page.getByLabel('Column 4 type').fill('nvarchar(60)')
  await page.getByLabel('Column 4 default').fill("N'Oslo'")
  await page.getByRole('button', { name: 'Review SQL…' }).click()
  const review = page.getByRole('dialog', { name: /^Change “/ })
  await expect(review.getByLabel('SQL to run')).toHaveText(
    "set xact_abort on;\ngo\n\nbegin transaction;\ngo\n\nalter table [dbo].[susun_e2e_people] add [city] nvarchar(60) null default N'Oslo';\ngo\n\ncommit;\ngo\n\nset xact_abort off;\ngo\n"
  )
  await review.getByRole('button', { name: 'Run' }).click()
  await expect(review).toHaveCount(0)
  expect(await asAdmin("select count(*) from susun_e2e_people where city = N'Oslo'")).toEqual([[0]])
  expect(
    await asAdmin(
      "select count(*) from sys.columns where object_id = object_id('susun_e2e_people') and name = 'city'"
    )
  ).toEqual([[1]])
})

test('marks a table with a security policy, and lists its rules', async () => {
  await asAdmin(`create table susun_e2e_secured (id int primary key, owner sysname);
    exec('create view dbo.susun_e2e_seen with schemabinding
      as select id, owner from dbo.susun_e2e_secured');
    exec('create function dbo.susun_e2e_rule(@owner sysname) returns table with schemabinding
      as return select 1 as ok where @owner = user_name()');
    exec('create security policy susun_e2e_policy
      add filter predicate dbo.susun_e2e_rule(owner) on dbo.susun_e2e_secured,
      add filter predicate dbo.susun_e2e_rule(owner) on dbo.susun_e2e_seen with (state = on)')`)
  await page.getByRole('button', { name: 'Reload tables' }).click()
  await expect(table('susun_e2e_secured')).toHaveText('susun_e2e_securedRLS')
  await expect(table('susun_e2e_people')).toHaveText('susun_e2e_people')
  await expect(table('susun_e2e_seen')).toHaveText('susun_e2e_seenview · RLS')
  await table('susun_e2e_secured').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View structure' }).click()
  await expect(
    page.getByRole('table', { name: 'Policies' }).getByRole('row').nth(1).getByRole('cell')
  ).toHaveText(['dbo.susun_e2e_policy', 'filter', 'on', '([dbo].[susun_e2e_rule]([owner]))'])
  await table('susun_e2e_secured').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'SQL: Create table' }).click()
  await expect(page.locator('.cm-content:visible').last()).toContainText(
    '-- Not in this script: the security policies on this table, [dbo].[susun_e2e_policy].'
  )
  // Though it begins with a comment, a run that makes a table is seen: the list reads again.
  await asAdmin(DROP_SECURED)
  await expect(table('susun_e2e_secured')).toHaveText('susun_e2e_securedRLS')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(table('susun_e2e_secured')).toHaveText('susun_e2e_secured')
  await expect(table('susun_e2e_seen')).toHaveCount(0)
})

test('lists views and routines, and opens one as CREATE OR ALTER', async () => {
  await page.getByRole('tab', { name: 'Views and routines' }).click()
  await page
    .getByRole('list', { name: 'Views' })
    .getByRole('button', { name: /susun_e2e_names/ })
    .click()
  await expect(page.locator('.cm-content').last()).toContainText(
    'create or alter view susun_e2e_names as select name from susun_e2e_people'
  )
  await page.getByRole('tab', { name: 'Tables' }).click()
})

test('the Server tab lists connections, with End connection only', async () => {
  await page.getByRole('button', { name: /^Connection: / }).click()
  await page.getByRole('menuitem', { name: 'Server tools' }).click()
  await expect(page.getByRole('heading', { name: 'Server' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop query' })).toHaveCount(0)
  await page.getByRole('radio', { name: 'Variables' }).click()
  await page.getByLabel('Filter variables').fill('max server')
  await expect(page.getByRole('gridcell', { name: 'max server memory (MB)' })).toBeVisible()
})

test('previews a script, and keeps none of it, whatever it tries to commit', async () => {
  await t.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({
      response: 0,
      checkboxChecked: false
    })) as typeof dialog.showMessageBox
  })
  const nickname = async (): Promise<unknown[][]> =>
    asAdmin(
      "select count(*) from sys.columns where object_id = object_id('susun_e2e_people') and name = 'nickname'"
    )
  await page.getByRole('button', { name: 'New query' }).first().click()
  const editor = page.locator('.cm-content:visible').last()
  const write = async (text: string): Promise<void> => {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(text)
  }
  const preview = (): Promise<void> =>
    page.getByRole('button', { name: 'Preview', exact: true }).click()

  // The script's own transaction, as Susun's and EF Core's scripts have it.
  await write(
    'begin transaction;\ngo\nalter table susun_e2e_people add nickname nvarchar(20);\ngo\ncommit;'
  )
  await preview()
  await expect(page.getByRole('tab', { name: /^Preview: Query/ })).toBeVisible()
  await expect(page.getByRole('status', { name: 'What would change' })).toHaveText('1 column added')
  expect(await nickname()).toEqual([[0]])
  await page.getByRole('button', { name: /^Close Preview: Query/ }).click()

  // A loop that would commit every transaction open, the preview's included.
  await write(
    'begin transaction;\ngo\nalter table susun_e2e_people add nickname nvarchar(20);\ngo\nwhile @@trancount > 0 commit'
  )
  await preview()
  await expect(page.getByText(/Statement 3 failed.*Nothing was kept/)).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Preview: Query/ })).toHaveCount(0)
  expect(await nickname()).toEqual([[0]])
})
