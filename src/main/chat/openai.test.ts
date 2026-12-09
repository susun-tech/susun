import { describe, expect, it } from 'vitest'
import type { AgentTool } from '@shared/agent'
import type { ChatTurn } from '@shared/chat'
import { Answer, askOpenAi, endpoint, events, openAiModels, toMessages, toTools } from './openai'

const TOOLS: AgentTool[] = [
  {
    name: 'run_query',
    description: 'Runs SQL.',
    inputSchema: {
      type: 'object',
      properties: { sql: { type: 'string', description: 'The SQL.' } },
      required: ['sql'],
      additionalProperties: false
    }
  }
]

const stream = (...parts: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    }
  })

const data = (chunk: unknown): string => `data: ${JSON.stringify(chunk)}\n\n`

describe('toMessages', () => {
  it('writes each turn in the chat completions form', () => {
    const turns: ChatTurn[] = [
      { role: 'user', text: 'How many books?' },
      {
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'c1', name: 'run_query', args: { sql: 'select 1' } }],
        provider: 'openai'
      },
      {
        role: 'tool',
        results: [{ id: 'c1', name: 'run_query', content: '{"rows":[[1]]}', isError: false }]
      },
      { role: 'assistant', text: 'One.', toolCalls: [], provider: 'openai' }
    ]
    expect(toMessages('Be brief.', turns)).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'How many books?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'run_query', arguments: '{"sql":"select 1"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"rows":[[1]]}' },
      { role: 'assistant', content: 'One.' }
    ])
  })
})

describe('toTools', () => {
  it('gives each tool as a function', () => {
    expect(toTools(TOOLS)).toEqual([
      {
        type: 'function',
        function: {
          name: 'run_query',
          description: 'Runs SQL.',
          parameters: TOOLS[0].inputSchema
        }
      }
    ])
  })
})

describe('events', () => {
  it('reads data lines however the bytes are cut, up to [DONE]', async () => {
    const text = `: keep-alive\n\n${data({ a: 1 })}data: not json\n\n${data({ b: 2 })}data: [DONE]\n\n${data({ c: 3 })}`
    const read: unknown[] = []
    for await (const event of events(
      stream(text.slice(0, 20), text.slice(20, 41), text.slice(41))
    )) {
      read.push(event)
    }
    expect(read).toEqual([{ a: 1 }, { b: 2 }])
  })
})

describe('Answer', () => {
  it('joins text and tool calls from their pieces', () => {
    const answer = new Answer()
    expect(answer.add({ choices: [{ delta: { content: 'Let me ' } }] })).toBe('Let me ')
    expect(answer.add({ choices: [{ delta: { content: 'look.' } }] })).toBe('look.')
    answer.add({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_query', arguments: '{"sq' } }]
          }
        }
      ]
    })
    answer.add({
      choices: [
        { delta: { tool_calls: [{ index: 0, function: { arguments: 'l":"select 1"}' } }] } }
      ]
    })
    answer.add({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 1, id: 'c2', function: { name: 'get_state', arguments: '' } }]
          }
        }
      ]
    })
    answer.add({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
    // A usage chunk has no choices.
    answer.add({ choices: [], usage: {} })
    expect(answer.turn('custom')).toEqual({
      role: 'assistant',
      text: 'Let me look.',
      toolCalls: [
        { id: 'c1', name: 'run_query', args: { sql: 'select 1' } },
        { id: 'c2', name: 'get_state', args: {} }
      ],
      provider: 'custom'
    })
  })

  it('runs no tool of an answer that was cut off', () => {
    const answer = new Answer()
    answer.add({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'c1', function: { name: 'run_query', arguments: '{"sql":"sel' } }
            ]
          },
          finish_reason: 'length'
        }
      ]
    })
    expect(answer.turn('openai')).toMatchObject({ toolCalls: [], stopped: 'length' })
  })

  it('leaves arguments that are not an object empty, for the tool to refuse', () => {
    const answer = new Answer()
    answer.add({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_query', arguments: '[1' } }]
          }
        }
      ]
    })
    expect(answer.turn('openai').toolCalls).toEqual([{ id: 'c1', name: 'run_query', args: {} }])
  })
})

describe('endpoint', () => {
  it('joins the address and the path', () => {
    expect(endpoint('https://api.x.ai/v1/', '/models')).toBe('https://api.x.ai/v1/models')
    expect(endpoint(' http://localhost:11434/v1 ', '/chat/completions')).toBe(
      'http://localhost:11434/v1/chat/completions'
    )
  })

  it('refuses what is not a web address', () => {
    expect(() => endpoint('file:///etc/passwd', '/models')).toThrow('https://')
    expect(() => endpoint('api.x.ai', '/models')).toThrow()
  })
})

describe('askOpenAi', () => {
  const request = {
    provider: 'custom' as const,
    baseUrl: 'http://localhost:1/v1',
    model: 'm',
    system: 'Be brief.',
    turns: [{ role: 'user' as const, text: 'Hi' }],
    tools: TOOLS,
    signal: new AbortController().signal
  }

  it('posts the conversation with the key and passes text on as it arrives', async () => {
    const sent: { url: string; init: RequestInit }[] = []
    const written: string[] = []
    const turn = await askOpenAi({
      ...request,
      key: 'k',
      onText: (text) => written.push(text),
      fetch: async (url, init) => {
        sent.push({ url: url as string, init: init ?? {} })
        return new Response(
          stream(
            data({ choices: [{ delta: { content: 'Hel' } }] }),
            data({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] }),
            'data: [DONE]\n\n'
          )
        )
      }
    })
    expect(turn).toEqual({ role: 'assistant', text: 'Hello', toolCalls: [], provider: 'custom' })
    expect(written).toEqual(['Hel', 'lo'])
    expect(sent[0].url).toBe('http://localhost:1/v1/chat/completions')
    expect(sent[0].init.headers).toMatchObject({ Authorization: 'Bearer k' })
    expect(JSON.parse(sent[0].init.body as string)).toMatchObject({
      model: 'm',
      stream: true,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' }
      ]
    })
  })

  it('sends no Authorization without a key, and words a refusal', async () => {
    let headers: unknown
    await expect(
      askOpenAi({
        ...request,
        key: null,
        onText: () => {},
        fetch: async (_url, init) => {
          headers = init?.headers
          return new Response('{"error":{"message":"Incorrect API key provided"}}', { status: 401 })
        }
      })
    ).rejects.toThrow('The provider refused the API key.\n\nIncorrect API key provided')
    expect(headers).toEqual({ 'Content-Type': 'application/json' })
  })
})

describe('openAiModels', () => {
  it('lists the ids, sorted', async () => {
    const ids = await openAiModels('http://localhost:1/v1', null, async () =>
      Response.json({ data: [{ id: 'b' }, { id: 'a' }, { name: 'no id' }] })
    )
    expect(ids).toEqual(['a', 'b'])
  })
})
