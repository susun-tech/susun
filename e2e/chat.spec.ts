import { execFileSync } from 'node:child_process'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import type { Api } from '@shared/api'
import type { Settings } from '@shared/types'
import { connectSqlite, launch, makeDatabase, settingsIn, type TestApp } from './app'

// The chat panel, against stand-ins for the providers on this machine: one server that speaks
// both OpenAI's chat completions and Anthropic's messages, as streams. No real key or provider.

// A request's body, as far as the stand-ins and the tests read it.
interface Sent {
  model: string
  messages: { role: string; content: string | { type: string; content: string }[] }[]
  tools: { function?: { name: string } }[]
}

let t: TestApp
let page: Page
let provider: Server
let address: string
let database: string
// What the app sent, newest last.
const requests: { path: string; headers: IncomingMessage['headers']; body: Sent }[] = []

const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'
const SQL = 'select count(*) as n from books'
const FAKE_KEY = 'sk-ant-test-not-a-real-key'

const sse = (events: [string | null, unknown][]): string =>
  events
    .map(([name, data]) => `${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(data)}\n\n`)
    .join('')

// The tool result an OpenAI conversation ends in, if it ends in one.
const openAiResult = (body: Sent): string | undefined =>
  body.messages.at(-1)?.role === 'tool' ? (body.messages.at(-1)?.content as string) : undefined

function openAiAnswer(body: Sent): string {
  const result = openAiResult(body)
  // A stand-in told to delete tries to, by asking for the change when told to ask.
  const asked: string = body.messages.findLast((m) => m.role === 'user')?.content as string
  const sql = /delete/i.test(asked) ? 'delete from books' : SQL
  const name = /ask/i.test(asked) ? 'run_change' : 'run_query'
  if (result === undefined) {
    return (
      sse([
        [null, { choices: [{ delta: { content: 'Let me count.' } }] }],
        [
          null,
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      function: { name, arguments: '{"sql":' }
                    }
                  ]
                }
              }
            ]
          }
        ],
        [
          null,
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: `${JSON.stringify(sql)}}` } }]
                }
              }
            ]
          }
        ],
        [null, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]
      ]) + 'data: [DONE]\n\n'
    )
  }
  let n: unknown
  try {
    n = JSON.parse(result).rows?.[0]?.[0]
  } catch {
    // An error in plain words.
  }
  const text =
    n === undefined ? `It failed: ${result}` : `There are **${JSON.stringify(n)}** books.`
  return (
    sse([
      [null, { choices: [{ delta: { content: text.slice(0, 9) } }] }],
      [null, { choices: [{ delta: { content: text.slice(9) }, finish_reason: 'stop' }] }]
    ]) + 'data: [DONE]\n\n'
  )
}

function anthropicAnswer(body: Sent): string {
  const last = body.messages[body.messages.length - 1]
  const result = Array.isArray(last.content)
    ? last.content.find((b) => b.type === 'tool_result')
    : undefined
  const start: [string, unknown] = [
    'message_start',
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    }
  ]
  const end = (stop_reason: string): [string, unknown][] => [
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason, stop_sequence: null },
        usage: { output_tokens: 5 }
      }
    ],
    ['message_stop', { type: 'message_stop' }]
  ]
  if (!result) {
    return sse([
      start,
      [
        'content_block_start',
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'list_tables', input: {} }
        }
      ],
      [
        'content_block_delta',
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{}' }
        }
      ],
      ...end('tool_use')
    ])
  }
  const names = (JSON.parse(result.content).tables as { name: string }[]).map((t) => t.name)
  return sse([
    start,
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
    ],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: `Claude sees: ${names.join(', ')}.` }
      }
    ],
    ...end('end_turn')
  ])
}

const chatApi = <T>(run: (chat: Api['chat']) => Promise<T>): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.api.chat)`) as Promise<T>

const set = (changes: Partial<Settings>): Promise<unknown> =>
  page.evaluate((changes) => (window as unknown as { api: Api }).api.settings.set(changes), changes)

async function say(text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message' }).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

test.beforeAll(async () => {
  provider = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      const body = text ? JSON.parse(text) : null
      requests.push({ path, headers: request.headers, body })
      if (path === '/v1/chat/completions') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(openAiAnswer(body))
      } else if (path.startsWith('/v1/messages')) {
        if (request.headers.authorization !== `Bearer ${FAKE_KEY}`) {
          response.writeHead(401, { 'Content-Type': 'application/json' })
          response.end(
            JSON.stringify({
              type: 'error',
              error: { type: 'authentication_error', message: 'invalid api key' }
            })
          )
          return
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(anthropicAnswer(body))
      } else if (path === '/v1/models') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: 'stand-in-large' }, { id: 'stand-in-small' }] }))
      } else {
        response.writeHead(404, { 'Content-Type': 'application/json' })
        response.end(
          JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: path } })
        )
      }
    })
  })
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
  address = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`
  t = await launch({ SUSUN_ANTHROPIC_URL: address, SUSUN_AGENT_PORT: '47897' })
  page = t.page
  database = makeDatabase(t.dir)
  await connectSqlite(page, database)
})
test.afterAll(async () => {
  await t.close()
  provider.close()
})

test('the chat panel opens from the top bar and says what it needs first', async () => {
  await page.getByRole('button', { name: 'AI chat' }).click()
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  await expect(panel).toContainText('To chat, Susun needs an API key for Claude (Anthropic).')
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeDisabled()
  await expect(panel.getByRole('button', { name: 'Open Settings' })).toBeVisible()
})

test('Settings keeps a key without showing it again, and lists a provider’s models', async () => {
  const opened = t.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Open Settings' }).click()
  const settings = await opened

  await settings.getByRole('combobox', { name: 'Provider' }).click()
  await settings.getByRole('option', { name: 'Custom (OpenAI-compatible)' }).click()
  const url = settings.getByRole('textbox', { name: 'Address' })
  await url.fill(`${address}/v1`)
  await url.blur()
  await settings.getByRole('button', { name: 'List models' }).click()
  await expect(settings.getByRole('status').last()).toContainText('2 models listed')
  const model = settings.getByRole('combobox', { name: 'Model' })
  await model.fill('stand-in-large')
  await model.blur()

  const key = settings.getByLabel(/^API key/)
  await key.fill('local-key')
  await settings.getByRole('button', { name: 'Save key' }).click()
  await expect(settings.getByText('API key (one is saved)')).toBeVisible()
  // The field is empty again: the key went to the main process and doesn't come back.
  await expect(key).toHaveValue('')
  expect(await chatApi((chat) => chat.keys())).toEqual({
    anthropic: false,
    openai: false,
    custom: true
  })
  await settings.getByRole('button', { name: 'Remove key' }).click()
  await expect(settings.getByText('API key (one is saved)')).toBeHidden()

  await expect
    .poll(() => settingsIn(page))
    .toMatchObject({
      chatProvider: 'custom',
      chatBaseUrl: `${address}/v1`,
      chatModelCustom: 'stand-in-large'
    })
  await settings.close()
})

test('a model on a custom address runs a query in a tab and answers from its rows', async () => {
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  await expect(panel.getByRole('heading', { name: /AI chat/ })).toContainText('stand-in-large')
  await say('How many books are there?')

  await expect(panel.getByRole('log')).toContainText('There are 3 books.')
  await expect(panel.getByRole('log')).toContainText('How many books are there?')
  await expect(panel.getByRole('list', { name: 'What it did' })).toContainText('Ran a query')
  // The user sees the query where it ran.
  await expect(page.getByRole('tab', { name: 'AI query' })).toBeVisible()

  const sent = requests.filter((r) => r.path === '/v1/chat/completions')
  expect(sent).toHaveLength(2)
  // No key is saved for the custom address, so none is sent.
  expect(sent[0].headers.authorization).toBeUndefined()
  expect(sent[0].body).toMatchObject({ model: 'stand-in-large', stream: true })
  expect(sent[0].body.messages[0].content).toContain('SQLite')
  expect(sent[0].body.tools.map((x) => x.function?.name)).toContain('run_query')
  expect(JSON.parse(openAiResult(sent[1].body) ?? '')).toMatchObject({ rows: [[3]] })
})

test('what a model sends cannot change the database', async () => {
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  await say('Please delete every book.')
  await expect(panel.getByRole('log')).toContainText('It failed:')
  await expect(panel.getByRole('list', { name: 'What it did' }).last()).toContainText(
    /Ran a query: .+/
  )
  expect(execFileSync(SQLITE3, [database, 'select count(*) from books']).toString().trim()).toBe(
    '3'
  )
})

// A packaged build ignores SUSUN_ANTHROPIC_URL, so there these two would go to Anthropic itself.
const PACKAGED = Boolean(process.env.SUSUN_E2E_PACKAGED)

test('Claude answers through its own API, with the key from the keychain', async () => {
  test.skip(PACKAGED, 'a packaged build can’t be pointed at the stand-in')
  await page.evaluate(
    (key) => (window as unknown as { api: Api }).api.chat.setKey('anthropic', key),
    FAKE_KEY
  )
  await set({ chatProvider: 'anthropic', chatModelAnthropic: 'claude-opus-5-5' })
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  await panel.getByRole('button', { name: 'New chat' }).click()
  await expect(panel.getByRole('log')).not.toContainText('There are 3 books.')
  await say('What tables are there?')

  await expect(panel.getByRole('log')).toContainText('Claude sees: authors, books, titles.')
  const sent = requests.filter((r) => r.path.startsWith('/v1/messages'))
  expect(sent).toHaveLength(2)
  expect(sent[0].headers.authorization).toBe(`Bearer ${FAKE_KEY}`)
  expect(sent[0].body).toMatchObject({
    model: 'claude-opus-5-5',
    stream: true,
    fallbacks: 'default',
    cache_control: { type: 'ephemeral' }
  })
  expect(sent[0].headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
  expect(sent[0].body.tools[0]).toMatchObject({ eager_input_streaming: true })
  // Its own turn went back as it came, followed by the tool's result.
  expect(sent[1].body.messages.at(-2)).toMatchObject({
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'list_tables' }]
  })
})

test('a refused key is said in plain words', async () => {
  test.skip(PACKAGED, 'a packaged build can’t be pointed at the stand-in')
  await chatApi((chat) => chat.setKey('anthropic', 'sk-ant-test-wrong'))
  await say('Hello?')
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  await expect(panel.getByRole('alert')).toHaveText(
    'Anthropic refused the API key. Check it in Settings.'
  )
})

test('the chat’s model can ask for a change, which runs only if the user says so', async () => {
  const books = (): string =>
    execFileSync(SQLITE3, [database, 'select count(*) from books']).toString().trim()
  await set({ chatProvider: 'custom' })
  await page.evaluate(
    (file) =>
      (window as unknown as { api: Api }).api.connections.save({
        name: 'Library',
        config: { type: 'sqlite', file },
        accounts: [],
        account: 0,
        aiWrites: true
      }),
    database
  )
  await page.reload()
  await page.getByText('Library', { exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
  const panel = page.getByRole('complementary', { name: 'AI chat' })
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'AI chat' }).click()

  const ask = async (): Promise<Page> => {
    const opened = t.app.waitForEvent('window', { timeout: 10_000 })
    await say('Ask to delete every book.')
    return opened
  }
  // Stop in the chat takes the question with it.
  const first = await ask()
  await expect(first.getByRole('main')).toContainText('The AI chat wants to run this on Library.')
  const closed = first.waitForEvent('close')
  await panel.getByRole('button', { name: 'Stop' }).click()
  await closed
  expect(books()).toBe('3')

  const second = await ask()
  await second.getByRole('button', { name: 'Don’t Run' }).click()
  await expect(panel.getByRole('log')).toContainText('It failed: The user didn’t allow it')
  await expect(panel.getByRole('list', { name: 'What it did' }).last()).toHaveText(
    'Asked to make a change: You didn’t allow it'
  )
  expect(books()).toBe('3')

  const third = await ask()
  await third.getByRole('button', { name: 'Run', exact: true }).click()
  await expect.poll(books).toBe('0')
  // What the model is told of it.
  const told = (): string => openAiResult(requests.at(-1)?.body as Sent) ?? ''
  await expect.poll(told).toContain('rowsChanged')
  expect(JSON.parse(told())).toMatchObject({ rowsChanged: 3 })
})
