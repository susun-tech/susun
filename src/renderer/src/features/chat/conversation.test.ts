import { describe, expect, it } from 'vitest'
import type { AgentCall } from '@shared/agent'
import type { AssistantTurn, ChatTurn } from '@shared/chat'
import { converse, MAX_STEPS, runTool } from './conversation'

const says = (text: string): AssistantTurn => ({
  role: 'assistant',
  text,
  toolCalls: [],
  provider: 'custom'
})

const calls = (...names: string[]): AssistantTurn => ({
  role: 'assistant',
  text: '',
  toolCalls: names.map((name, i) => ({
    id: `c${i}`,
    name,
    args: name === 'run_query' ? { sql: 'select 1' } : {}
  })),
  provider: 'custom'
})

describe('converse', () => {
  it('carries out the model’s tools and sends their results until it answers', async () => {
    const answers = [calls('run_query', 'get_state'), says('One row.')]
    const sent: ChatTurn[][] = []
    const done: AgentCall[] = []
    const pushed: ChatTurn[] = []
    const ended = await converse([{ role: 'user', text: 'How many?' }], {
      send: async (turns) => {
        sent.push([...turns])
        return answers.shift() ?? says('')
      },
      carryOut: async (call) => {
        done.push(call)
        return call.tool === 'run_query'
          ? { ok: true, value: { rows: [[1]] } }
          : { ok: false, error: 'No window.' }
      },
      push: (turn) => pushed.push(turn),
      stopped: () => false
    })
    expect(ended).toBe('done')
    expect(done.map((c) => [c.tool, c.args])).toEqual([
      ['run_query', { sql: 'select 1' }],
      ['get_state', {}]
    ])
    expect(pushed.map((t) => t.role)).toEqual(['assistant', 'tool', 'assistant'])
    expect(sent[1][2]).toEqual({
      role: 'tool',
      results: [
        { id: 'c0', name: 'run_query', content: '{"rows":[[1]]}', isError: false },
        { id: 'c1', name: 'get_state', content: 'No window.', isError: true }
      ]
    })
  })

  it('stops a model that never stops asking', async () => {
    let requests = 0
    const ended = await converse([{ role: 'user', text: 'Go' }], {
      send: async () => {
        requests++
        return calls('get_state')
      },
      carryOut: async () => ({ ok: true, value: {} }),
      push: () => {},
      stopped: () => false
    })
    expect(ended).toBe('steps')
    expect(requests).toBe(MAX_STEPS)
  })

  it('answers every call of a turn the user stopped, without running them', async () => {
    let stopped = false
    let ran = 0
    const pushed: ChatTurn[] = []
    const ended = await converse([{ role: 'user', text: 'Go' }], {
      send: async () => {
        stopped = true
        return calls('get_state', 'get_state')
      },
      carryOut: async () => {
        ran++
        return { ok: true, value: {} }
      },
      push: (turn) => pushed.push(turn),
      stopped: () => stopped
    })
    expect(ended).toBe('stopped')
    expect(ran).toBe(0)
    expect(pushed[1]).toMatchObject({
      role: 'tool',
      results: [{ isError: true }, { isError: true }]
    })
  })
})

describe('runTool', () => {
  it('refuses an unknown tool or wrong arguments without carrying anything out', async () => {
    const never = async (): Promise<never> => {
      throw new Error('carried out')
    }
    expect(await runTool({ id: 'a', name: 'drop_everything', args: {} }, never)).toMatchObject({
      isError: true,
      content: 'There is no tool named drop_everything.'
    })
    expect(await runTool({ id: 'b', name: 'run_query', args: {} }, never)).toMatchObject({
      isError: true,
      content: '“sql” is required.'
    })
  })
})
