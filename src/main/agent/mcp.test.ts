import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentResult, AgentTool } from '@shared/agent'
import { createMcp, SIGN_OF_LIFE_MS, type HttpResponse } from './mcp'

const TOOLS: AgentTool[] = [
  {
    name: 'echo',
    description: 'Says it back.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
]

function server(
  call?: (tool: string, args: Record<string, unknown>, gone: AbortSignal) => Promise<AgentResult>
): {
  post: (
    body: unknown,
    headers?: Record<string, string | undefined>,
    gone?: AbortSignal
  ) => Promise<HttpResponse>
  handle: ReturnType<typeof createMcp>
} {
  const handle = createMcp({
    token: 'secret',
    hosts: ['127.0.0.1:1234'],
    version: '0.1.0',
    tools: TOOLS,
    call: call ?? (async (tool, args) => ({ ok: true, value: { tool, args } }))
  })
  return {
    handle,
    post: (body, headers = {}, gone) =>
      handle({
        gone,
        method: 'POST',
        headers: { host: '127.0.0.1:1234', authorization: 'Bearer secret', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      })
  }
}

const rpc = (method: string, params?: unknown, id: unknown = 1): unknown => ({
  jsonrpc: '2.0',
  id,
  method,
  params
})
const result = (response: HttpResponse): Record<string, unknown> =>
  (JSON.parse(response.body) as { result: Record<string, unknown> }).result

describe('who may call', () => {
  it('needs the token', async () => {
    const { post } = server()
    expect((await post(rpc('ping'), { authorization: undefined })).status).toBe(401)
    expect((await post(rpc('ping'), { authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await post(rpc('ping'), { authorization: 'Bearer secretx' })).status).toBe(401)
    expect((await post(rpc('ping'))).status).toBe(200)
  })

  it('refuses a web page, and a Host that isn’t this machine’s', async () => {
    const { post } = server()
    expect((await post(rpc('ping'), { origin: 'https://example.com' })).status).toBe(403)
    expect((await post(rpc('ping'), { origin: 'http://127.0.0.1:1234' })).status).toBe(403)
    expect((await post(rpc('ping'), { host: 'evil.example:1234' })).status).toBe(403)
  })

  it('takes only POST', async () => {
    const { handle } = server()
    const response = await handle({
      method: 'GET',
      headers: { host: '127.0.0.1:1234', authorization: 'Bearer secret' },
      body: ''
    })
    expect(response.status).toBe(405)
    expect(response.headers['Allow']).toBe('POST')
  })
})

describe('the protocol', () => {
  it('initializes at the version asked for, or its newest', async () => {
    const { post } = server()
    const asked = result(await post(rpc('initialize', { protocolVersion: '2025-03-26' })))
    expect(asked).toMatchObject({
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'susun', version: '0.1.0' }
    })
    const unknown = result(await post(rpc('initialize', { protocolVersion: '2099-01-01' })))
    expect(unknown['protocolVersion']).toBe('2025-06-18')
  })

  it('accepts a notification without answering it', async () => {
    const { post } = server()
    const response = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(response).toMatchObject({ status: 202, body: '' })
  })

  it('lists the tools', async () => {
    const { post } = server()
    expect(result(await post(rpc('tools/list')))).toEqual({ tools: TOOLS })
  })

  it('calls a tool and gives its value as text', async () => {
    const { post } = server()
    const called = result(await post(rpc('tools/call', { name: 'echo', arguments: { a: 1 } })))
    const [content] = called['content'] as { type: string; text: string }[]
    expect(content.type).toBe('text')
    expect(JSON.parse(content.text)).toEqual({ tool: 'echo', args: { a: 1 } })
    expect(called['isError']).toBeUndefined()
  })

  it('gives a tool’s failure to the model as an error result', async () => {
    const { post } = server(async () => ({ ok: false, error: 'No database is connected.' }))
    expect(result(await post(rpc('tools/call', { name: 'echo' })))).toEqual({
      content: [{ type: 'text', text: 'No database is connected.' }],
      isError: true
    })
  })

  it('tells a call that no one waits for it any more', async () => {
    const calls: { tool: string; gone: AbortSignal; end: () => void }[] = []
    const { post } = server(
      (tool, _args, gone) =>
        new Promise((resolve) => {
          calls.push({ tool, gone, end: () => resolve({ ok: true, value: null }) })
        })
    )
    const call = (id: unknown, gone?: AbortSignal): Promise<HttpResponse> =>
      post(rpc('tools/call', { name: 'echo' }, id), {}, gone)
    const cancel = (requestId: unknown): Promise<HttpResponse> =>
      post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })

    // The client hung up.
    const client = new AbortController()
    const first = call(1, client.signal)
    const second = call(2)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    client.abort()
    expect(calls.map((c) => c.gone.aborted)).toEqual([true, false])

    // It cancelled a request, by its id: 2, not "2".
    expect(await cancel('2')).toMatchObject({ status: 202 })
    expect(calls[1].gone.aborted).toBe(false)
    await cancel(2)
    expect(calls[1].gone.aborted).toBe(true)

    // One that has been answered can't be cancelled.
    const third = call(3)
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    for (const { end } of calls) end()
    await Promise.all([first, second, third])
    await cancel(3)
    expect(calls[2].gone.aborted).toBe(false)
  })

  it('refuses an unknown tool, an unknown method and what isn’t JSON', async () => {
    const { post } = server()
    const error = async (body: unknown): Promise<number> =>
      (JSON.parse((await post(body)).body) as { error: { code: number } }).error.code
    expect(await error(rpc('tools/call', { name: 'nope', arguments: {} }))).toBe(-32602)
    expect(await error(rpc('resources/list'))).toBe(-32601)
    expect(await error('{')).toBe(-32700)
    expect(await error(42)).toBe(-32600)
  })

  it('answers a batch, leaving out its notifications', async () => {
    const { post } = server()
    const response = await post([
      rpc('ping', undefined, 1),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      rpc('tools/list', undefined, 2)
    ])
    expect((JSON.parse(response.body) as { id: number }[]).map((a) => a.id)).toEqual([1, 2])
  })
})

// What keeps an AI app waiting for a slow query, or for the user to answer about a change.
describe('a tool call’s answer as a stream', () => {
  const STREAMS = { accept: 'application/json, text/event-stream' }
  const echo = (id: number, _meta?: unknown): unknown =>
    rpc('tools/call', { name: 'echo', arguments: { id }, _meta }, id)

  // Reads the stream: what has come so far, and its end.
  function read(response: HttpResponse): { sent: string[]; ended: Promise<void> } {
    const sent: string[] = []
    if (!response.rest) throw new Error('not a stream')
    return { sent, ended: response.rest((text) => sent.push(text)) }
  }
  const message = (sent: string): unknown => {
    const data = /^event: message\ndata: (.*)\n\n$/.exec(sent)?.[1]
    if (!data) throw new Error(`not an event: ${sent}`)
    return JSON.parse(data)
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('begins before the tool is done, and shows it is alive until then', async () => {
    vi.useFakeTimers()
    let finish: (result: AgentResult) => void = () => undefined
    const { post } = server(() => new Promise((resolve) => (finish = resolve)))
    const response = await post(echo(7), STREAMS)
    expect(response).toMatchObject({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
      body: ''
    })
    const { sent, ended } = read(response)
    await vi.advanceTimersByTimeAsync(SIGN_OF_LIFE_MS * 2)
    // Comments, which a client reads past.
    expect(sent).toEqual([': still working\n\n', ': still working\n\n'])

    finish({ ok: true, value: 'done' })
    await ended
    expect(sent).toHaveLength(3)
    expect(message(sent[2])).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: '"done"' }] }
    })
    await vi.advanceTimersByTimeAsync(SIGN_OF_LIFE_MS * 2)
    expect(sent).toHaveLength(3)
  })

  it('tells a client that asked of its progress, by the token it gave', async () => {
    vi.useFakeTimers()
    let finish: (result: AgentResult) => void = () => undefined
    const { post } = server(() => new Promise((resolve) => (finish = resolve)))
    const { sent, ended } = read(await post(echo(1, { progressToken: 0 }), STREAMS))
    await vi.advanceTimersByTimeAsync(SIGN_OF_LIFE_MS * 2)
    expect(sent.map(message)).toEqual(
      [1, 2].map((progress) => ({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken: 0, progress }
      }))
    )
    finish({ ok: true, value: null })
    await ended
  })

  it('withdraws a call whose client hung up, and stops there if the call fails', async () => {
    let gone: AbortSignal | undefined
    const client = new AbortController()
    const { post } = server(async (_tool, _args, signal) => {
      gone = signal
      await new Promise((resolve) => signal.addEventListener('abort', resolve))
      throw new Error('gone')
    })
    const { sent, ended } = read(await post(echo(1), STREAMS, client.signal))
    client.abort()
    await expect(ended).rejects.toThrow('gone')
    expect(gone?.aborted).toBe(true)
    expect(sent).toEqual([])
  })

  it('answers each message of a batch in an event of its own', async () => {
    const { post } = server()
    const { sent, ended } = read(
      await post(
        [echo(1), { jsonrpc: '2.0', method: 'notifications/initialized' }, echo(2)],
        STREAMS
      )
    )
    await ended
    expect(new Set(sent.map((s) => (message(s) as { id: number }).id))).toEqual(new Set([1, 2]))
    expect(sent).toHaveLength(2)
  })

  it('is plain JSON for a client that takes no stream, and for any other request', async () => {
    const { post } = server()
    const plain = await post(echo(1), { accept: 'application/json' })
    expect(plain.rest).toBeUndefined()
    expect(result(plain)).toHaveProperty('content')
    const listed = await post(rpc('tools/list'), STREAMS)
    expect(listed.rest).toBeUndefined()
    expect(result(listed)).toEqual({ tools: TOOLS })
  })
})
