import { execFileSync } from 'node:child_process'
import { connect } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { Server, utils, type Connection } from 'ssh2'
import type { Api } from '@shared/api'
import { launch, type TestApp } from './app'

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

// A Postgres connection through an SSH server: a stand-in one this test runs (ssh2's own server),
// which forwards to the database SUSUN_TEST_POSTGRES names (as in
// src/main/db/readonly.conformance.test.ts). No real SSH server is involved.
const URL_ = process.env.SUSUN_TEST_POSTGRES
const db = URL_ ? new URL(URL_) : undefined

const HOST_KEY = utils.generateKeyPairSync('ed25519')

let t: TestApp
let page: Page
let ssh: Server
let sshPort = 0
const connections: Connection[] = []
const forwarded: string[] = []

test.skip(!URL_, 'needs SUSUN_TEST_POSTGRES')

test.beforeAll(async () => {
  ssh = new Server({ hostKeys: [HOST_KEY.private] }, (client) => {
    connections.push(client)
    client.on('error', () => {})
    client.on('authentication', (ctx) =>
      ctx.method === 'password' && ctx.username === 'me' && ctx.password === 'pw'
        ? ctx.accept()
        : ctx.reject(['password'])
    )
    client.on('ready', () =>
      client.on('tcpip', (accept, _reject, info) => {
        forwarded.push(`${info.destIP}:${info.destPort}`)
        const channel = accept()
        const socket = connect(info.destPort, info.destIP)
        socket.on('error', () => channel.close())
        channel.pipe(socket).pipe(channel)
      })
    )
  })
  await new Promise<void>((resolve) => ssh.listen(0, '127.0.0.1', resolve))
  sshPort = (ssh.address() as { port: number }).port
  t = await launch()
  page = t.page
})
test.afterAll(async () => {
  await t?.close()
  ssh?.close()
})

// The message boxes the main process shows, answered with the first button (Trust), except the
// question about saving the query tab.
async function answerDialogs(): Promise<void> {
  await t.app.evaluate(({ dialog }) => {
    const asked: string[] = []
    ;(globalThis as unknown as { asked: string[] }).asked = asked
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string; buttons: string[] }
      // Quitting asks about the query tab: don't save it.
      const discard = options.buttons.indexOf('Don’t Save')
      if (discard >= 0) return { response: discard, checkboxChecked: false }
      asked.push(options.message)
      return { response: 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  })
}

async function asked(): Promise<string[]> {
  return t.app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)
}

async function fillForm(sshPassword: string): Promise<void> {
  // As the SSH server sees it.
  await page.getByLabel('Host', { exact: true }).fill(db?.hostname ?? '')
  await page.getByLabel('Port', { exact: true }).fill(db?.port || '5432')
  await page
    .getByRole('textbox', { name: 'User', exact: true })
    .fill(decodeURIComponent(db?.username ?? ''))
  await page.getByLabel('Database').fill(decodeURIComponent(db?.pathname.slice(1) ?? ''))
  const tunnel = page.getByRole('switch', { name: 'Connect through an SSH server' })
  if (!(await tunnel.isChecked())) await tunnel.click()
  await page.getByLabel('SSH host').fill('127.0.0.1')
  await page.getByLabel('SSH port').fill(String(sshPort))
  await page.getByLabel('SSH user').fill('me')
  await page.getByLabel('SSH password').fill(sshPassword)
}

test('a wrong SSH password says the SSH server refused the login', async () => {
  await answerDialogs()
  await fillForm('wrong')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('status')).toContainText(`refused the login as “me”`)
})

test('connects through the SSH server, asking once to trust its key', async () => {
  await fillForm('pw')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
  expect(await asked()).toEqual([`Trust the SSH server 127.0.0.1:${sshPort}?`])
  expect(forwarded.at(-1)).toBe(`${db?.hostname}:${db?.port || '5432'}`)
  // A query tab's session goes through the same SSH connection.
  const before = connections.length
  await page
    .getByRole('button', { name: /^New query/ })
    .first()
    .click()
  await page.locator('.cm-content').last().click()
  await page.keyboard.type('select 6 * 7 as answer')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('gridcell', { name: '42' })).toBeVisible()
  expect(connections.length).toBe(before)
})

test('a saved connection keeps its SSH password encrypted, and its trusted key', async () => {
  const config = {
    type: 'postgres' as const,
    host: db?.hostname ?? '',
    port: Number(db?.port || 5432),
    user: '',
    password: '',
    database: decodeURIComponent(db?.pathname.slice(1) ?? ''),
    ssl: 'off' as const,
    ssh: { host: '127.0.0.1', port: sshPort, user: 'me', auth: 'password' as const, password: 'pw' }
  }
  const user = decodeURIComponent(db?.username ?? '')
  await page.evaluate(
    ({ config, user }) =>
      (window as unknown as { api: Api }).api.connections.save({
        name: 'Through SSH',
        config,
        accounts: [{ user, password: '' }],
        account: 0
      }),
    { config, user }
  )
  // On disk, the config has no SSH password, and the secret isn't it in plain text.
  const file = join(t.dir, 'user-data', 'susun.db')
  const row = execFileSync(SQLITE3, [file, 'select config, hex(ssh_secret) from connections'], {
    encoding: 'utf8'
  })
  expect(row).toContain('"ssh":{"host":"127.0.0.1"')
  expect(row).not.toContain('"password":"pw"')
  expect(row).not.toContain(Buffer.from('"pw"').toString('hex').toUpperCase())

  // Started again on the same data, it connects without asking about the key.
  await t.app.close()
  t = await launch({}, t.dir)
  page = t.page
  await answerDialogs()
  const saved = await page.evaluate(() =>
    (window as unknown as { api: Api }).api.connections.list()
  )
  expect(saved[0].config).toMatchObject({ ssh: { password: 'pw' } })
  const id = await page.evaluate(
    (c) => (window as unknown as { api: Api }).api.db.connect(c.config, c.id, c.accountId),
    saved[0]
  )
  const result = await page.evaluate(
    (id) => (window as unknown as { api: Api }).api.db.query(id, 'select 1 as one'),
    id
  )
  expect(result.rows).toEqual([[1]])
  expect(await asked()).toEqual([])
})
