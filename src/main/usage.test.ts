import { describe, expect, it } from 'vitest'
import { createUsage, type Usage, type UsageClient, type UsageEvent } from './usage'

interface Fake {
  usage: Usage
  events: UsageEvent[]
  connects: number
  shutdowns: number
  id: string | null
}

function fake(savedId: string | null = null): Fake {
  const state: Fake = { usage: null as never, events: [], connects: 0, shutdowns: 0, id: savedId }
  let made = 0
  const client: UsageClient = {
    capture: (event) => void state.events.push(event),
    flush: () => Promise.reject(new Error('offline')),
    shutdown: async () => {
      state.shutdowns++
    }
  }
  state.usage = createUsage({
    connect: () => {
      state.connects++
      return client
    },
    id: {
      get: () => state.id,
      set: (id) => void (state.id = id),
      clear: () => void (state.id = null)
    },
    newId: () => `id-${++made}`,
    version: '1.2.3',
    platform: 'darwin-arm64'
  })
  return state
}

describe('usage reports', () => {
  it('does nothing while they are off', () => {
    const f = fake()
    f.usage.set(false)
    expect(f.connects).toBe(0)
    expect(f.events).toEqual([])
    expect(f.id).toBeNull()
  })

  it('sends one event when turned on, with only the version and the system', () => {
    const f = fake()
    f.usage.set(true)
    f.usage.set(true)
    expect(f.connects).toBe(1)
    expect(f.events).toEqual([
      {
        distinctId: 'id-1',
        event: 'app opened',
        properties: {
          app_version: '1.2.3',
          platform: 'darwin-arm64'
        },
        options: { process_person_profile: false },
        disableGeoip: false
      }
    ])
    expect(f.id).toBe('id-1')
  })

  it('keeps the id of an earlier start', () => {
    const f = fake('kept')
    f.usage.set(true)
    expect(f.events[0]?.distinctId).toBe('kept')
    expect(f.id).toBe('kept')
  })

  it('forgets the id when turned off, and makes another when turned on again', () => {
    const f = fake()
    f.usage.set(true)
    f.usage.set(false)
    expect(f.shutdowns).toBe(1)
    expect(f.id).toBeNull()
    f.usage.set(true)
    expect(f.events.map((event) => event.distinctId)).toEqual(['id-1', 'id-2'])
  })
})
