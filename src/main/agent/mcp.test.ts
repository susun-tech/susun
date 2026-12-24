import { describe, expect, it, vi } from 'vitest'
import type { AgentResult, AgentTool } from '@shared/agent'
import { createMcp, type HttpResponse } from './mcp'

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
