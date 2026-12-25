import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import type { Api } from '@shared/api'
import { connectSqlite, launch, makeDatabase, settingsIn, type TestApp } from './app'

// Anonymous usage reports, sent to a stand-in server on this machine in PostHog's place
// (SUSUN_USAGE_URL), so nothing here reaches PostHog. A packaged build ignores that variable.
const PACKAGED = Boolean(process.env.SUSUN_E2E_PACKAGED)

interface Sent {
  path: string
  body: string
}

let server: Server
let sent: Sent[]
let t: TestApp

test.beforeEach(async () => {
  sent = []
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const raw = Buffer.concat(chunks)
      const zipped = request.headers['content-encoding'] === 'gzip'
      sent.push({ path: request.url ?? '', body: (zipped ? gunzipSync(raw) : raw).toString() })
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":1}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})

test.afterEach(async () => {
  await t?.close()
  await new Promise((resolve) => server.close(resolve))
})

function launchReporting(): Promise<TestApp> {
  const { port } = server.address() as AddressInfo
  return launch({ SUSUN_USAGE_URL: `http://127.0.0.1:${port}` })
}

// Every event in what was sent, whichever of PostHog's shapes the request has.
function events(): {
  event: string
  distinct_id: string
  options?: unknown
  properties: Record<string, unknown>
}[] {
  return sent.flatMap(({ body }) => {
    const parsed = JSON.parse(body) as { batch?: never[] }
    return parsed.batch ?? [parsed as never]
  })
}

test('a copy run from the source code can’t report, and doesn’t ask', async () => {
  // A packaged copy has the project's token, so it can.
  test.skip(PACKAGED, 'a packaged build can report')
  t = await launch()
  const { page } = t
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { api: Api }).api.usage.available())).toBe(
    false
  )
  await expect(page.getByRole('region', { name: 'Share anonymous usage reports?' })).toHaveCount(0)
})

test.describe('where reports can be sent', () => {
  test.skip(PACKAGED, 'a packaged build can’t be pointed at the stand-in')

  test('nothing is sent before an answer, or after No', async () => {
    t = await launchReporting()
    const { page } = t
    const question = page.getByRole('region', { name: 'Share anonymous usage reports?' })
    await expect(question).toBeVisible()
    expect((await settingsIn(page)).usageReports).toBeNull()

    await question.getByRole('button', { name: 'No' }).click()
    await expect(question).toHaveCount(0)
    expect((await settingsIn(page)).usageReports).toBe(false)
    await connectSqlite(page, makeDatabase(t.dir))
    await page.waitForTimeout(500)
    expect(sent).toEqual([])
  })

  test('Yes sends one event: an id, the version and the system, nothing of the database', async () => {
    t = await launchReporting()
    const { page } = t
    const question = page.getByRole('region', { name: 'Share anonymous usage reports?' })
    await question.getByRole('button', { name: 'Yes' }).click()
    await expect(question).toHaveCount(0)
    await expect.poll(() => sent.length).toBe(1)

    const file = makeDatabase(t.dir)
    await connectSqlite(page, file)
    await page.waitForTimeout(500)
    expect(sent.length).toBe(1)

    const [event] = events()
    expect(event?.event).toBe('app opened')
    expect(event?.distinct_id).toMatch(/^[0-9a-f-]{36}$/)
    const version = await t.app.evaluate(({ app }) => app.getVersion())
    // The properties Susun gives. The rest are PostHog's library's own, named with a `$`.
    const own = Object.fromEntries(
      Object.entries(event?.properties ?? {}).filter(([key]) => !key.startsWith('$'))
    )
    expect(own).toEqual({ app_version: version, platform: `${process.platform}-${process.arch}` })
    expect(event?.options).toEqual({ process_person_profile: false })
    expect(event?.properties['$geoip_disable']).not.toBe(true)
    expect(sent[0]?.body).not.toContain(basename(t.dir))
    expect(sent[0]?.body).not.toContain('authors')
  })

  test('the next start reports with the same id, and turning it off stops that', async () => {
    t = await launchReporting()
    await t.page
      .getByRole('region', { name: 'Share anonymous usage reports?' })
      .getByRole('button', { name: 'Yes' })
      .click()
    await expect.poll(() => sent.length).toBe(1)
    const first = events()[0]?.distinct_id

    // The same user-data folder, started again.
    await t.app.close()
    const { port } = server.address() as AddressInfo
    t = await launch({ SUSUN_USAGE_URL: `http://127.0.0.1:${port}` }, t.dir)
    await expect.poll(() => sent.length).toBe(2)
    expect(events()[1]?.distinct_id).toBe(first)

    await t.page.evaluate(() =>
      (window as unknown as { api: Api }).api.settings.set({ usageReports: false })
    )
    await t.page.waitForTimeout(500)
    expect(sent.length).toBe(2)
  })
})
