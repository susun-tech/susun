import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASK_MS, type ChangeOutcome } from '@shared/change'
import type { QueryResult } from '@shared/types'
import { ALREADY_ASKING, Changes, type ApprovalWindow, type ChangeJob } from './changes'

const RESULT: QueryResult = { columns: [], rows: [], rowCount: 1, durationMs: 1 }

// A stand-in for an approval window; its page is known by its name.
class FakeWindow implements ApprovalWindow<string> {
  closed = false
  private readonly listeners: (() => void)[] = []
  constructor(readonly page: string) {}
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const listener of this.listeners) listener()
  }
  onClosed(listener: () => void): void {
    this.listeners.push(listener)
  }
}

interface Setup {
  changes: Changes<string>
  windows: FakeWindow[]
  ran: string[]
  ask: (
    sql: string,
    options?: {
      callId?: string
      from?: 'app' | 'chat'
      connectionId?: string
      asker?: string
      run?: (job: ChangeJob) => Promise<QueryResult>
    }
  ) => Promise<ChangeOutcome>
}

function setup(): Setup {
  const windows: FakeWindow[] = []
  const ran: string[] = []
  const changes = new Changes<string>(() => {
    const window = new FakeWindow(`window ${windows.length}`)
    windows.push(window)
    return window
  })
  return {
    changes,
    windows,
    ran,
    ask: (sql, { callId = 'call', from = 'app', connectionId = 'c1', asker = 'page', run } = {}) =>
      changes.ask({
        callId,
        from,
        connectionId,
        asker,
        request: { from, connection: 'Shop', type: 'sqlite', address: 'a.db', sql, unsaved: [] },
        run:
          run ??
          (async () => {
            ran.push(sql)
            return RESULT
          })
      })
  }
}

const refused = (why: string): unknown => ({ kind: 'refused', why })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('an approved change', () => {
  it('runs once, and its window closes', async () => {
    const { changes, windows, ran, ask } = setup()
    const outcome = ask('delete from t')
    expect(ran).toEqual([])
    expect(changes.requestFor('window 0')).toMatchObject({
      sql: 'delete from t',
      expiresAt: Date.now() + ASK_MS
    })
    const answered = changes.answer('window 0', true)
    // A second press, before the first has finished.
    await expect(changes.answer('window 0', true)).rejects.toThrow(/already been answered/)
    expect(await answered).toBeNull()
    expect(await outcome).toEqual({ kind: 'ran', result: RESULT })
    expect(ran).toEqual(['delete from t'])
    expect(windows[0].closed).toBe(true)
    // The yes was for that statement alone.
    await expect(changes.answer('window 0', true)).rejects.toThrow(/Only the window/)
    const next = ask('drop table t')
    await expect(changes.answer('window 0', true)).rejects.toThrow(/Only the window/)
    await changes.answer('window 1', false)
    expect(await next).toEqual(refused('declined'))
    expect(ran).toEqual(['delete from t'])
  })

  it('that fails says so in its window, which the next question closes', async () => {
    const { changes, windows, ask } = setup()
    const outcome = ask('delete from t', { run: () => Promise.reject(new Error('no such table')) })
    expect(await changes.answer('window 0', true)).toBe('no such table')
    expect(await outcome).toEqual({ kind: 'failed', message: 'no such table' })
    expect(windows[0].closed).toBe(false)
    await expect(changes.answer('window 0', true)).rejects.toThrow(/already been answered/)
    void ask('delete from u')
    expect(windows[0].closed).toBe(true)
    expect(windows[1].closed).toBe(false)
  })

  it('runs on when its window or its caller goes, and can be stopped', async () => {
    const { changes, windows, ask } = setup()
    let job: ChangeJob | undefined
    let finish = (): void => undefined
    const cancel = vi.fn(async () => finish())
    const outcome = ask('update t set a = 1', {
      run: (j) => {
        job = j
        j.cancel = cancel
        return new Promise((resolve) => (finish = () => resolve(RESULT)))
      }
    })
    const answered = changes.answer('window 0', true)
    changes.withdraw('call')
    // The time to answer in is over, not the time to run in.
    vi.advanceTimersByTime(ASK_MS * 2)
    expect(windows[0].closed).toBe(false)
    expect(cancel).not.toHaveBeenCalled()
    await changes.stop('window 0')
    expect(job?.stopped).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
    await answered
    expect(await outcome).toMatchObject({ kind: 'ran' })
  })

  it('is stopped when its connection closes', async () => {
    const { changes, ask } = setup()
    const cancel = vi.fn(async () => undefined)
    void ask('update t set a = 1', {
      run: (j) => {
        j.cancel = cancel
        return new Promise(() => undefined)
      }
    })
    void changes.answer('window 0', true)
    changes.connectionClosed('another')
    expect(cancel).not.toHaveBeenCalled()
    changes.connectionClosed('c1')
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('a change that doesn’t run', () => {
  it('is refused by a no, or by closing the window', async () => {
    const { changes, windows, ran, ask } = setup()
    const declined = ask('delete from t')
    await changes.answer('window 0', false)
    expect(await declined).toEqual(refused('declined'))
    expect(windows[0].closed).toBe(true)
    const closed = ask('delete from t')
    windows[1].close()
    expect(await closed).toEqual(refused('declined'))
    await expect(changes.answer('window 1', true)).rejects.toThrow(/Only the window/)
    expect(ran).toEqual([])
  })

  it('is refused by anything but a plain yes', async () => {
    const { changes, ran, ask } = setup()
    const outcome = ask('delete from t')
    await changes.answer('window 0', 'true' as unknown as boolean)
    expect(await outcome).toEqual(refused('declined'))
    expect(ran).toEqual([])
  })

  it('can be answered only by its own window', async () => {
    const { changes, ran, ask } = setup()
    void ask('delete from t')
    await expect(changes.answer('page', true)).rejects.toThrow(/Only the window/)
    await expect(changes.stop('page')).rejects.toThrow(/Only the window/)
    expect(() => changes.requestFor('page')).toThrow(/Only the window/)
    expect(ran).toEqual([])
  })

  it('is withdrawn when no one answers in time', async () => {
    const { changes, windows, ran, ask } = setup()
    const outcome = ask('delete from t')
    vi.advanceTimersByTime(ASK_MS - 1)
    expect(windows[0].closed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await outcome).toEqual(refused('expired'))
    expect(windows[0].closed).toBe(true)
    await expect(changes.answer('window 0', true)).rejects.toThrow(/Only the window/)
    expect(ran).toEqual([])
  })

  it('is withdrawn with the call, the chat’s request, the account or the connection', async () => {
    const { changes, windows, ran, ask } = setup()
    const byCall = ask('a', { callId: 'x' })
    changes.withdraw('y')
    expect(windows[0].closed).toBe(false)
    changes.withdraw('x')
    expect(await byCall).toEqual(refused('withdrawn'))

    const fromApp = ask('b')
    const fromChat = ask('c', { from: 'chat', connectionId: 'c2' })
    changes.withdrawChat('another page')
    expect(windows[2].closed).toBe(false)
    changes.withdrawChat('page')
    expect(await fromChat).toEqual(refused('withdrawn'))
    expect(windows[1].closed).toBe(false)
    changes.withdrawFrom('c1')
    expect(await fromApp).toEqual(refused('withdrawn'))

    const last = ask('d')
    changes.connectionClosed('c1')
    expect(await last).toEqual(refused('withdrawn'))
    expect(windows.every((w) => w.closed)).toBe(true)
    expect(ran).toEqual([])
  })

  it('waits its turn: one question at a time on a connection', async () => {
    const { changes, windows, ask } = setup()
    void ask('a')
    await expect(ask('b')).rejects.toThrow(ALREADY_ASKING)
    // Another connection has its own.
    void ask('c', { connectionId: 'c2' })
    expect(windows).toHaveLength(2)
    await changes.answer('window 0', false)
    void ask('d')
    expect(windows).toHaveLength(3)
  })

  it('isn’t asked about once the user has had enough, until the connection closes', async () => {
    const { changes, windows, ask } = setup()
    const first = ask('a')
    await changes.answer('window 0', false, true)
    expect(await first).toEqual(refused('stopped-asking'))
    expect(await ask('b')).toEqual(refused('stopped-asking'))
    expect(windows).toHaveLength(1)
    void ask('c', { connectionId: 'c2' })
    expect(windows).toHaveLength(2)
    changes.connectionClosed('c1')
    void ask('d')
    expect(windows).toHaveLength(3)
  })
})
