import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DbType, QueryResult, ServerConnectionConfig } from '@shared/types'
import type { DbClient } from './client'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'
import { LEFT_OPEN, runChange, STOPPED } from './runChange'

// A change the user approved, on real servers: what is reported as done is kept, and what isn't
// says so. Each runs when its variable names a server (as in readonly.conformance.test.ts).
// SQLite's is tried through the app, by e2e/change.spec.ts.

type ServerType = Exclude<DbType, 'sqlite'>

const PORTS = { postgres: 5432, mysql: 3306, mssql: 1433 }

const SERVERS = (
  [
    ['PostgreSQL', 'SUSUN_TEST_POSTGRES', 'postgres'],
    ['MySQL', 'SUSUN_TEST_MYSQL', 'mysql'],
    ['MariaDB', 'SUSUN_TEST_MARIADB', 'mysql'],
    ['SQL Server', 'SUSUN_TEST_MSSQL', 'mssql']
  ] as const
).flatMap(([name, env, type]) => {
  const url = process.env[env]
  return url ? [{ name, type, config: config(url, type) }] : []
})

function config(url: string, type: ServerType): ServerConnectionConfig {
  const { hostname, port, username, password, pathname } = new URL(url)
  return {
    type,
    host: hostname,
    port: Number(port) || PORTS[type],
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    ssl: type === 'mssql' ? 'require' : 'off'
  }
}

function client(config: ServerConnectionConfig): DbClient {
  if (config.type === 'postgres') return new PostgresClient(config)
  return config.type === 'mysql' ? new MysqlClient(config) : new MssqlClient(config)
}

// Holds a row for longer than the test waits, so a change to it has to.
const SLEEP: Record<ServerType, string> = {
  postgres: 'update susun_change set a = 9 where a = 1 and pg_sleep(30) is not null',
  mysql: 'update susun_change set a = 9 where a = 1 and sleep(30) = 0',
  mssql: "update susun_change set a = 9 where a = 1\nwaitfor delay '00:00:30'"
}

it.skipIf(SERVERS.length > 0)('needs a server (see the comment above)', () => {})

describe.each(SERVERS)('a change on $name', ({ type, config }) => {
  // Looks at what was kept, on a connection of its own.
  let watcher: DbClient
  const kept = async (): Promise<number[]> =>
    (await watcher.query('select a from susun_change order by a')).rows.map((r) => Number(r[0]))

  // As the app runs one: on a client made for it, which then closes.
  const change = async (
    sql: string,
    job = { stopped: false },
    started?: (client: DbClient) => void
  ): Promise<QueryResult> => {
    const own = client(config)
    await own.connect()
    started?.(own)
    try {
      return await runChange(own, type, sql, job)
    } finally {
      await own.disconnect()
    }
  }

  beforeAll(async () => {
    watcher = client(config)
    await watcher.connect()
  })
  beforeEach(async () => {
    await watcher.query('drop table if exists susun_change_made')
    await watcher.query('drop table if exists susun_change')
    await watcher.query('create table susun_change (a int primary key)')
    await watcher.query('insert into susun_change values (1), (2)')
  })
  afterAll(async () => {
    await watcher.query('drop table if exists susun_change_made')
    await watcher.query('drop table if exists susun_change')
    await watcher.disconnect()
  })

  it('is kept once it has run', async () => {
    expect(await change('insert into susun_change values (3), (4)')).toMatchObject({ rowCount: 2 })
    expect(await change('delete from susun_change where a = 1')).toMatchObject({ rowCount: 1 })
    expect(await kept()).toEqual([2, 3, 4])
    await change('create table susun_change_made (a int)')
    expect((await watcher.query('select a from susun_change_made')).rows).toEqual([])
  })

  it.runIf(type !== 'mysql')('gives back the rows a change returns', async () => {
    const sql =
      type === 'mssql'
        ? 'delete from susun_change output deleted.a where a = 2'
        : 'delete from susun_change where a = 2 returning a'
    expect((await change(sql)).rows).toEqual([[2]])
    expect(await kept()).toEqual([1])
  })

  it('that fails keeps nothing', async () => {
    await expect(change('insert into susun_change values (5), (1)')).rejects.toThrow()
    expect(await kept()).toEqual([1, 2])
  })

  it.runIf(type !== 'mssql')('is one statement, whatever its text says', async () => {
    await expect(change('delete from susun_change; delete from susun_change')).rejects.toThrow()
    expect(await kept()).toEqual([1, 2])
  })

  // With autocommit off on the server, closing the connection would roll the change back.
  it.runIf(type === 'mysql')('is kept on a server that doesn’t commit by itself', async () => {
    const own = client(config)
    await own.connect()
    await own.query('set autocommit = 0')
    await runChange(own, type, 'insert into susun_change values (7)', { stopped: false })
    await own.disconnect()
    expect(await kept()).toEqual([1, 2, 7])
  })

  it.runIf(type === 'mssql')('that leaves a transaction open is said not to be kept', async () => {
    const sql = 'begin transaction\ndelete from susun_change'
    await expect(change(sql)).rejects.toThrow(LEFT_OPEN)
    expect(await kept()).toEqual([1, 2])
  })

  it('can be stopped', async () => {
    const job = { stopped: false }
    const running = change(SLEEP[type], job, (own) => {
      setTimeout(() => {
        job.stopped = true
        void own.cancel()
      }, 1000)
    })
    await expect(running).rejects.toThrow(STOPPED)
  }, 15_000)
})
