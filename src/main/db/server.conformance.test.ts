import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserSql,
  dropUserSql,
  grantSql,
  grantsSql,
  killSql,
  maintenanceOf,
  passwordSql,
  processesSql,
  statusSql,
  usersSql,
  variablesSql
} from '@shared/server'
import type { ServerConnectionConfig } from '@shared/types'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'

// The Server tab's SQL on real databases: every statement runs and reads what it should, an
// account is made, granted, changed and dropped, and Kill stops another connection's query.
// Postgres and MySQL run when their variables name a server (as in readonly.conformance.test.ts),
// as an account that may create accounts; SQLite always, on Node's own SQLite.

const ACCOUNT = 'susun_server_test'
const TABLE = 'susun_server_rows'

function configFrom(url: string, type: 'postgres' | 'mysql' | 'mssql'): ServerConnectionConfig {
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

const SERVERS = [
  { name: 'PostgreSQL', env: 'SUSUN_TEST_POSTGRES', type: 'postgres' as const },
  { name: 'MySQL', env: 'SUSUN_TEST_MYSQL', type: 'mysql' as const },
  { name: 'MariaDB', env: 'SUSUN_TEST_MARIADB', type: 'mysql' as const },
  { name: 'SQL Server', env: 'SUSUN_TEST_MSSQL', type: 'mssql' as const }
]

for (const server of SERVERS) {
  const url = process.env[server.env]
  describe.skipIf(!url)(`server tools on ${server.name}`, () => {
    const config = configFrom(url ?? 'x://u:p@h/d', server.type)
    const make = (c: ServerConnectionConfig): PostgresClient | MysqlClient | MssqlClient =>
      c.type === 'postgres'
        ? new PostgresClient(c)
        : c.type === 'mssql'
          ? new MssqlClient(c)
          : new MysqlClient(c)
    const admin = make(config)
    const { type } = server
    const host = type === 'mysql' ? '%' : undefined

    async function dropAccount(): Promise<void> {
      for (const sql of dropUserSql(type, ACCOUNT, host)) await admin.query(sql).catch(() => {})
    }

    beforeAll(async () => {
      await admin.connect()
      await dropAccount()
      await admin.query(`drop table if exists ${TABLE}`)
      await admin.query(`create table ${TABLE} (id int primary key)`)
    })
    afterAll(async () => {
      await dropAccount()
      await admin.query(`drop table if exists ${TABLE}`)
      await admin.disconnect()
    })

    it('reads variables, status and accounts', async () => {
      expect((await admin.query(variablesSql(type))).rows.length).toBeGreaterThan(50)
      expect((await admin.query(statusSql(type))).rows.length).toBeGreaterThan(5)
      const users = (await admin.query(usersSql(type) ?? '')).rows.map((r) => r[0])
      expect(users).toContain(config.user)
    })

    it('makes an account, grants it a table, changes its password and drops it', async () => {
      await admin.query(createUserSql(type, ACCOUNT, 'First-pass-1', host))
      const on = { name: TABLE, ...(type === 'postgres' ? { schema: 'public' } : {}) }
      await admin.query(grantSql(type, true, ['select', 'insert'], on, ACCOUNT, host))
      const granted = (await admin.query(grantsSql(type, ACCOUNT, host) ?? '')).rows.map((r) =>
        r.join(' ')
      )
      expect(granted.join('\n').toLowerCase()).toMatch(/select/)
      expect(granted.join('\n').toLowerCase()).toMatch(/insert/)
      await admin.query(passwordSql(type, ACCOUNT, "Second 'pass' 2", host))
      // It logs in with the new password and reads the table it was granted.
      const account = make({ ...config, user: ACCOUNT, password: "Second 'pass' 2" })
      await account.connect()
      expect((await account.query(`select count(*) from ${TABLE}`)).rows[0][0]).toBe(
        type === 'postgres' ? '0' : 0
      )
      await account.disconnect()
      await admin.query(grantSql(type, false, ['insert'], on, ACCOUNT, host))
      await dropAccount()
      const users = (await admin.query(usersSql(type) ?? '')).rows.map((r) => r[0])
      expect(users).not.toContain(ACCOUNT)
    })

    it('lists another connection’s query, and Kill stops it', async () => {
      const other = make(config)
      await other.connect()
      // Found by its session's id: another test file may be running the same query meanwhile.
      const idSql =
        type === 'postgres'
          ? 'select pg_backend_pid()'
          : type === 'mssql'
            ? 'select @@spid'
            : 'select connection_id()'
      const id = Number((await other.query(idSql)).rows[0][0])
      const sleeping = other
        .query(
          type === 'postgres'
            ? 'select pg_sleep(30)'
            : type === 'mssql'
              ? "waitfor delay '00:00:30'"
              : 'select sleep(30)'
        )
        .then(
          (r) => r,
          (err: Error) => err
        )
      // The other query shows once the server has it, which a loaded machine may take a while for.
      let mine: unknown[] | undefined
      for (let tries = 0; !mine && tries < 50; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        const { rows } = await admin.query(processesSql(type) ?? '')
        mine = rows.find(
          (r) => Number(r[0]) === id && /sleep\(30\)|waitfor delay/.test(String(r.at(-1)))
        )
      }
      expect(mine).toBeDefined()
      // SQL Server can only end the other connection.
      await admin.query(
        killSql(type, mine?.[0] as number, type === 'mssql' ? 'connection' : 'query')
      )
      const outcome = await sleeping
      // MariaDB's SLEEP() returns 1 when interrupted, rather than failing.
      if (outcome instanceof Error) {
        expect(outcome.message).toMatch(/cancel|interrupt|kill|closed|terminat/i)
      } else expect(outcome.rows[0][0]).toBe(1)
      await other.disconnect()
    }, 20_000)

    it('runs each maintenance statement', async () => {
      for (const item of maintenanceOf(type, { name: TABLE })) {
        await admin.query(item.sql)
      }
    })
  })
}

describe('server tools on SQLite', () => {
  const db = new DatabaseSync(':memory:')
  afterAll(() => db.close())

  it('reads its settings and size, and runs its maintenance', () => {
    const variables = db.prepare(variablesSql('sqlite')).all() as { Name: string }[]
    expect(variables.map((v) => v.Name)).toContain('journal_mode')
    const status = db.prepare(statusSql('sqlite')).all() as { Name: string }[]
    expect(status.map((s) => s.Name)).toContain('Size in bytes')
    db.exec('create table t (id integer primary key)')
    for (const item of maintenanceOf('sqlite', { name: 't' })) db.prepare(item.sql).all()
  })
})
