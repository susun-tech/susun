import { describe, expect, it } from 'vitest'
import { AGENT_TOOLS } from './agent'
import { invalidArgs, systemPrompt } from './chat'

const tool = (name: string): (typeof AGENT_TOOLS)[number] => {
  const found = AGENT_TOOLS.find((t) => t.name === name)
  if (!found) throw new Error(name)
  return found
}

describe('invalidArgs', () => {
  it('passes what the schema allows', () => {
    expect(invalidArgs(tool('run_query'), { sql: 'select 1' })).toBeNull()
    expect(invalidArgs(tool('get_state'), {})).toBeNull()
    expect(invalidArgs(tool('read_tab'), {})).toBeNull()
    expect(invalidArgs(tool('read_tab'), { tab: 2 })).toBeNull()
  })

  it('names a missing, unknown or mistyped argument', () => {
    expect(invalidArgs(tool('run_query'), {})).toBe('“sql” is required.')
    expect(invalidArgs(tool('run_query'), { sql: 'select 1', force: true })).toBe(
      '“force” is not an argument of run_query.'
    )
    expect(invalidArgs(tool('run_query'), { sql: 7 })).toBe('“sql” must be text.')
    expect(invalidArgs(tool('show_tab'), { tab: 1.5 })).toBe('“tab” must be a whole number.')
  })
})

describe('systemPrompt', () => {
  it('names the connected database’s dialect, or says how to find out', () => {
    expect(systemPrompt({ database: 'postgres' })).toContain('PostgreSQL')
    expect(systemPrompt({})).toContain('get_state')
  })
})
