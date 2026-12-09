import type Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '@shared/chat'
import { toMessages, toTools, toTurn } from './anthropic'

type Message = Anthropic.Beta.Messages.BetaMessage

const message = (content: unknown[], stop_reason: string): Message =>
  ({ content, stop_reason }) as unknown as Message

describe('toTurn', () => {
  it('takes the text and tool calls, and keeps the content as it came', () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Let me look.' },
      { type: 'tool_use', id: 't1', name: 'run_query', input: { sql: 'select 1' } }
    ]
    expect(toTurn(message(content, 'tool_use'))).toEqual({
      role: 'assistant',
      text: 'Let me look.',
      toolCalls: [{ id: 't1', name: 'run_query', args: { sql: 'select 1' } }],
      provider: 'anthropic',
      raw: content
    })
  })

  it('runs no tool of a turn that was refused or cut off', () => {
    const content = [{ type: 'tool_use', id: 't1', name: 'run_query', input: { sql: 'sel' } }]
    expect(toTurn(message(content, 'refusal'))).toMatchObject({ toolCalls: [], stopped: 'refusal' })
    expect(toTurn(message(content, 'max_tokens'))).toMatchObject({
      toolCalls: [],
      stopped: 'length'
    })
  })
})

describe('toMessages', () => {
  it('sends Claude’s own turn back unchanged, and all of a turn’s results in one message', () => {
    const raw = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 't1', name: 'run_query', input: { sql: 'select 1' } },
      { type: 'tool_use', id: 't2', name: 'get_state', input: {} }
    ]
    const turns: ChatTurn[] = [
      { role: 'user', text: 'How many?' },
      {
        role: 'assistant',
        text: '',
        toolCalls: [
          { id: 't1', name: 'run_query', args: { sql: 'select 1' } },
          { id: 't2', name: 'get_state', args: {} }
        ],
        provider: 'anthropic',
        raw
      },
      {
        role: 'tool',
        results: [
          { id: 't1', name: 'run_query', content: '{"rows":[[1]]}', isError: false },
          { id: 't2', name: 'get_state', content: 'No window.', isError: true }
        ]
      }
    ]
    expect(toMessages(turns)).toEqual([
      { role: 'user', content: 'How many?' },
      { role: 'assistant', content: raw },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: '{"rows":[[1]]}', is_error: false },
          { type: 'tool_result', tool_use_id: 't2', content: 'No window.', is_error: true }
        ]
      }
    ])
  })

  it('rebuilds a turn another provider wrote', () => {
    const turns: ChatTurn[] = [
      {
        role: 'assistant',
        text: 'Looking.',
        toolCalls: [{ id: 'c1', name: 'get_state', args: {} }],
        provider: 'openai'
      }
    ]
    expect(toMessages(turns)).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', id: 'c1', name: 'get_state', input: {} }
        ]
      }
    ])
  })
})

describe('toTools', () => {
  it('streams each tool’s input as it is written', () => {
    const schema = { type: 'object' as const, properties: {}, additionalProperties: false as const }
    expect(toTools([{ name: 'get_state', description: 'Says.', inputSchema: schema }])).toEqual([
      { name: 'get_state', description: 'Says.', input_schema: schema, eager_input_streaming: true }
    ])
  })
})
