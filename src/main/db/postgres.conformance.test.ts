import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Client } from 'pg'
import type { ServerConnectionConfig } from '@shared/types'
import { PostgresClient } from './postgres'

// The Postgres client on a real server: runs when SUSUN_TEST_POSTGRES names one, as a URL
// (`postgres://user:password@host:port/database`).
const url = process.env.SUSUN_TEST_POSTGRES

function postgresConfig(value: string): ServerConnectionConfig {
  const { hostname, port, username, password, pathname } = new URL(value)
  return {
    type: 'postgres',
    host: hostname,
    port: Number(port) || 5432,
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    ssl: 'off'
  }
}

describe.skipIf(!url)('Postgres client', () => {
  const client = new PostgresClient(postgresConfig(url ?? 'x://u:p@h/d'))
  const warnings: string[] = []
  const onWarning = (warning: Error): void => {
    warnings.push(warning.message)
  }

  beforeAll(async () => {
    await client.connect()
    process.on('warning', onWarning)
  })

  afterEach(() => {
    warnings.length = 0
  })

  afterAll(async () => {
    process.off('warning', onWarning)
    await client.disconnect()
  })

  // The connection's own session is shared (the sidebar, table tabs, each query tab's table
  // names), so its calls overlap. They run one at a time, in order, without leaning on pg's own
  // queue, which pg deprecates.
  it('runs calls made at once one after another, in the order made', async () => {
    const order: string[] = []
    const note = <T>(name: string, work: Promise<T>): Promise<T> =>
      work.then((value) => {
        order.push(name)
        return value
      })
    const [slow, tables, quick] = await Promise.all([
      note('slow', client.query('select pg_sleep(0.2), 1 as n')),
      note('tables', client.listTables()),
      note('quick', client.query('select 2 as n'))
    ])
    expect(order).toEqual(['slow', 'tables', 'quick'])
    expect(slow.rows).toEqual([['', 1]])
    expect(Array.isArray(tables)).toBe(true)
    expect(quick.rows).toEqual([[2]])
    // Warnings come on the next turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve))
    expect(warnings.filter((w) => w.includes('already executing a query'))).toEqual([])
  })

  it('goes on after a call that fails', async () => {
    const failed = client.query('select * from no_such_table')
    const next = client.query('select 3 as n')
    await expect(failed).rejects.toThrow(/no_such_table/)
    expect((await next).rows).toEqual([[3]])
  })

  // Without an answer the call would never settle: an AI's query, say, whose session closes as it
  // ends (a switch of account, a disconnect).
  it('fails a query whose connection closes between its end and the server being ready', async () => {
    const other = new PostgresClient(postgresConfig(url ?? ''))
    await other.connect()
    const { client: pg } = other as unknown as {
      client: Client & { connection: NodeJS.EventEmitter }
    }
    pg.connection.once('commandComplete', () => void pg.end())
    await expect(other.query('select 1')).rejects.toThrow('Connection terminated')
    await expect(other.query('select 1')).rejects.toThrow()
    await other.disconnect()
  })

  it('fails a stream whose connection the server drops part way', async () => {
    const other = new PostgresClient(postgresConfig(url ?? ''))
    await other.connect()
    const pid = (await other.query('select pg_backend_pid()')).rows[0][0]
    let batches = 0
    const streamed = other.stream('select * from generate_series(1, 100000)', [], async () => {
      if (batches++ === 0) await client.query('select pg_terminate_backend($1)', [pid])
    })
    await expect(streamed).rejects.toThrow(/terminat/)
    expect(batches).toBeLessThan(100)
    await other.disconnect()
  })
})
