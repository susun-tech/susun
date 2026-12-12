import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConnectionConfig, DbType } from '@shared/types'
import { STREAM_BATCH, type StreamingClient } from './client'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'

// `stream`, which an export reads a table through, tried on real servers. Each runs only when
// its variable names one, as a URL to a database the tests may make a table in (the same
// variables as readonly.conformance.test.ts, which the release workflow sets). SQLite's, which
// needs Electron's utility process, is tried in the end-to-end test (e2e/export.spec.ts).
type ServerType = Exclude<DbType, 'sqlite'>
type ServerConfig = Extract<ConnectionConfig, { type: ServerType }>

const SERVERS: { name: string; env: string; type: ServerType }[] = [
  { name: 'PostgreSQL', env: 'SUSUN_TEST_POSTGRES', type: 'postgres' },
  { name: 'MySQL', env: 'SUSUN_TEST_MYSQL', type: 'mysql' },
  { name: 'MariaDB', env: 'SUSUN_TEST_MARIADB', type: 'mysql' },
  { name: 'SQL Server', env: 'SUSUN_TEST_MSSQL', type: 'mssql' }
]

const TABLE = 'susun_stream_rows'
const ROWS = 25_000

// 0 to 99,999 from five lists of digits, which every database can do without a setting.
const DIGITS =
  '(select 0 as d union all select 1 union all select 2 union all select 3 union all select 4 union all select 5 union all select 6 union all select 7 union all select 8 union all select 9)'
const NUMBERS = `select a.d + b.d * 10 + c.d * 100 + e.d * 1000 + f.d * 10000 as n from ${DIGITS} a, ${DIGITS} b, ${DIGITS} c, ${DIGITS} e, ${DIGITS} f`

function configFrom(url: string, type: ServerType): ServerConfig {
  const { hostname, port, username, password, pathname } = new URL(url)
  return {
    type,
    host: hostname,
    port: Number(port) || (type === 'postgres' ? 5432 : type === 'mssql' ? 1433 : 3306),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    // A SQL Server in a container has a certificate of its own making.
    ssl: type === 'mssql' ? 'require' : 'off'
  }
}

function create(config: ServerConfig): StreamingClient {
  if (config.type === 'mssql') return new MssqlClient(config)
  return config.type === 'postgres' ? new PostgresClient(config) : new MysqlClient(config)
}

for (const server of SERVERS) {
  const url = process.env[server.env]
  describe.skipIf(!url)(`stream on ${server.name}`, () => {
    const config = configFrom(url ?? 'x://u:p@h/d', server.type)
    let client: StreamingClient

    beforeAll(async () => {
      const admin = create(config)
      await admin.connect()
      await admin.query(`drop table if exists ${TABLE}`)
      await admin.query(
        // SQL Server's timestamp is a row version, not a time.
        `create table ${TABLE} (n int primary key, big bigint, at ${server.type === 'mssql' ? 'datetime2(0)' : 'timestamp'}, label varchar(40))`
      )
      await admin.query(
        `insert into ${TABLE} select n, 9007199254740993, '2026-12-10 01:02:03', concat('row ', n) ` +
          `from (${NUMBERS}) numbers where n < ${ROWS}`
      )
      await admin.disconnect()
    })

    afterAll(async () => {
      const admin = create(config)
      await admin.connect()
      await admin.query(`drop table if exists ${TABLE}`)
      await admin.disconnect()
    })

    // A new client for each: a stream stopped early may leave MySQL's closed.
    const connect = async (): Promise<StreamingClient> => {
      client = create(config)
      await client.connect()
      return client
    }

    it('hands over every row in batches, more than a query keeps', async () => {
      await connect()
      const sizes: number[] = []
      let columns: string[] = []
      let first: unknown[] | undefined
      let last: unknown[] | undefined
      const total = await client.stream(
        `select * from ${TABLE} order by n`,
        [],
        async (names, rows) => {
          columns = names
          sizes.push(rows.length)
          first ??= rows[0]
          last = rows.at(-1)
        }
      )
      expect(total).toBe(ROWS)
      expect(columns).toEqual(['n', 'big', 'at', 'label'])
      expect(sizes).toEqual(Array.from({ length: ROWS / STREAM_BATCH }, () => STREAM_BATCH))
      // As `query` gives them: a bigint that doesn't fit a number and a time are both text.
      expect(first).toEqual([0, '9007199254740993', '2026-12-10 01:02:03', 'row 0'])
      expect(last?.[3]).toBe(`row ${ROWS - 1}`)
      // The connection is still good.
      expect((await client.query('select 1')).rows).toEqual([[1]])
      await client.disconnect()
    })

    it('takes parameters, and gives the columns of a result without rows', async () => {
      await connect()
      const batches: [string[], unknown[][]][] = []
      const placeholder = server.type === 'postgres' ? '$1' : server.type === 'mssql' ? '@p1' : '?'
      const total = await client.stream(
        `select n, label from ${TABLE} where n < ${placeholder}`,
        [-1],
        async (names, rows) => void batches.push([names, rows])
      )
      expect(total).toBe(0)
      expect(batches).toEqual([[['n', 'label'], []]])
      await client.disconnect()
    })

    it('waits for each batch to be dealt with before reading the next', async () => {
      await connect()
      let busy = false
      let overlapped = false
      await client.stream(`select * from ${TABLE} where n < 5000`, [], async () => {
        if (busy) overlapped = true
        busy = true
        await new Promise((resolve) => setTimeout(resolve, 5))
        busy = false
      })
      expect(overlapped).toBe(false)
      await client.disconnect()
    })

    it('stops when a batch can’t be dealt with, and still disconnects', async () => {
      await connect()
      let batches = 0
      await expect(
        client.stream(`select * from ${TABLE}`, [], async () => {
          if (++batches === 2) throw new Error('disk full')
        })
      ).rejects.toThrow('disk full')
      expect(batches).toBe(2)
      await client.disconnect()
    })

    it('fails on a statement the server refuses', async () => {
      await connect()
      await expect(
        client.stream('select * from susun_no_such_table', [], async () => {})
      ).rejects.toThrow(/susun_no_such_table/)
      await client.disconnect()
    })

    it('is stopped by cancel while the server is working', async () => {
      await connect()
      const sleep =
        server.type === 'postgres'
          ? 'select pg_sleep(20)'
          : server.type === 'mssql'
            ? "waitfor delay '00:00:20'"
            : 'select sleep(20)'
      const started = Date.now()
      const stream = client.stream(sleep, [], async () => {}).catch((err: Error) => err)
      await new Promise((resolve) => setTimeout(resolve, 300))
      await client.cancel()
      // MySQL's interrupted SLEEP returns a row rather than an error; either way it has ended.
      await stream
      expect(Date.now() - started).toBeLessThan(10_000)
      await client.disconnect()
    })
  })
}
