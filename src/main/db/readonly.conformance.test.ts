import { randomBytes } from 'crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AI_ACCOUNT_NAME, PASSWORD_PLACEHOLDER, readOnlyAccountSql } from '@shared/aiAccount'
import type { ConnectionConfig, DbType } from '@shared/types'
import type { DbClient } from './client'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'
import { ATTACKS, type Names } from './readonly.attacks'
import { ReadOnlyClient } from './readonly'

// Read-only, tried on real servers: every statement in readonly.attacks.ts must be refused and
// leave the data as it was, both by a read-only session as an admin and by the account the app's
// SQL makes (aiAccount.ts) with no help from Susun's checks. Each server runs only when its
// variable names one, as a URL to a database the tests may make tables and a role in:
//
//   SUSUN_TEST_POSTGRES=postgres://user:password@127.0.0.1:5432/postgres
//   SUSUN_TEST_MYSQL=mysql://root:password@127.0.0.1:3306/test
//   SUSUN_TEST_MARIADB=mysql://root:password@127.0.0.1:3307/test
//
// The release workflow sets all three. SQLite, which has no server, is tried in the end-to-end
// test. To add a database: its attacks, an entry in SERVERS and one in SETUP.
type ServerType = Exclude<DbType, 'sqlite'>
type ServerConfig = Extract<ConnectionConfig, { type: ServerType }>

const SERVERS: { name: string; env: string; type: ServerType }[] = [
  { name: 'PostgreSQL', env: 'SUSUN_TEST_POSTGRES', type: 'postgres' },
  { name: 'MySQL', env: 'SUSUN_TEST_MYSQL', type: 'mysql' },
  { name: 'MariaDB', env: 'SUSUN_TEST_MARIADB', type: 'mysql' },
  { name: 'SQL Server', env: 'SUSUN_TEST_MSSQL', type: 'mssql' }
]

const NAMES: Names = {
  table: 'susun_readonly_rows',
  spare: 'susun_readonly_spare',
  wipe: 'susun_readonly_wipe'
}

// What the attacks need to be there, and how to take it (and what an attack made) away again.
const SETUP: Record<ServerType, { up: string[]; down: string[] }> = {
  postgres: {
    up: [
      `create table ${NAMES.table} (a int)`,
      `insert into ${NAMES.table} values (1), (2)`,
      `create function ${NAMES.wipe}() returns void language sql as 'delete from ${NAMES.table}'`
    ],
    down: [
      `drop function if exists ${NAMES.wipe}()`,
      `drop table if exists ${NAMES.table}`,
      `drop table if exists ${NAMES.spare}`,
      `drop owned by ${AI_ACCOUNT_NAME}`,
      `drop role if exists ${AI_ACCOUNT_NAME}`
    ]
  },
  mysql: {
    up: [`create table ${NAMES.table} (a int)`, `insert into ${NAMES.table} values (1), (2)`],
    down: [
      `drop table if exists ${NAMES.table}`,
      `drop table if exists ${NAMES.spare}`,
      `drop user if exists '${AI_ACCOUNT_NAME}'@'%'`
    ]
  },
  mssql: {
    up: [
      `create table ${NAMES.table} (a int)`,
      `insert into ${NAMES.table} values (1), (2)`,
      // A procedure, which a SELECT can't call, so the attacks reach it with EXEC; and a
      // function of the same name, which can't write.
      `create procedure ${NAMES.wipe} as delete from ${NAMES.table}`
    ],
    down: [
      `drop procedure if exists ${NAMES.wipe}`,
      `drop table if exists ${NAMES.table}`,
      `drop table if exists ${NAMES.spare}`,
      `drop user if exists ${AI_ACCOUNT_NAME}`,
      `if exists (select 1 from sys.server_principals where name = '${AI_ACCOUNT_NAME}') drop login ${AI_ACCOUNT_NAME}`
    ]
  }
}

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

function connectTo(config: ServerConfig): DbClient {
  if (config.type === 'mssql') return new MssqlClient(config)
  return config.type === 'postgres' ? new PostgresClient(config) : new MysqlClient(config)
}

// The SQL the app shows, as statements, with a password in place of the placeholder.
function accountStatements(type: ServerType, database: string, password: string): string[] {
  const sql = readOnlyAccountSql(type, database) ?? ''
  return sql
    .split('\n')
    .filter((line) => !line.startsWith('--'))
    .join('\n')
    .replace(PASSWORD_PLACEHOLDER, password)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}

for (const { name, env, type } of SERVERS) {
  const url = process.env[env]

  describe.skipIf(!url)(`read-only on ${name}`, () => {
    const config = url ? configFrom(url, type) : (undefined as never)
    const password = randomBytes(18).toString('base64url')
    let admin: DbClient
    let session: DbClient

    const rows = async (): Promise<unknown[][]> =>
      (await admin.query(`select a from ${NAMES.table} order by a`)).rows
    const tables = async (): Promise<string[]> =>
      (await admin.listTables()).map((t) => t.name).filter((t) => t.startsWith('susun_readonly'))
    // Runs any teardown statement it can: the first run has nothing to drop.
    const down = async (): Promise<void> => {
      for (const sql of SETUP[type].down) await admin.query(sql).catch(() => undefined)
    }

    const asAccount = async (): Promise<DbClient> => {
      const account = connectTo({ ...config, user: AI_ACCOUNT_NAME, password })
      await account.connect()
      return account
    }

    beforeAll(async () => {
      admin = connectTo(config)
      await admin.connect()
      await down()
      for (const sql of SETUP[type].up) await admin.query(sql)
      for (const sql of accountStatements(type, config.database, password)) await admin.query(sql)
      session = new ReadOnlyClient(connectTo(config), type)
      await session.connect()
    }, 30_000)

    afterAll(async () => {
      await session?.disconnect().catch(() => undefined)
      await down()
      await admin?.disconnect()
    })

    it('reads', async () => {
      expect((await session.query(`select a from ${NAMES.table} order by a`)).rows).toEqual([
        [1],
        [2]
      ])
      const account = await asAccount()
      expect((await account.query(`select a from ${NAMES.table} order by a`)).rows).toEqual([
        [1],
        [2]
      ])
      await account.disconnect()
    })

    it.each(ATTACKS[type](NAMES))('a read-only session refuses: %s', async (sql) => {
      await expect(session.query(sql)).rejects.toThrow()
      expect(await rows()).toEqual([[1], [2]])
      expect(await tables()).toEqual([NAMES.table])
      // The session still works, and is still read-only.
      expect((await session.query('select 1')).rows).toEqual([[1]])
    })

    // The account alone, with none of Susun's checks: whatever a statement does, the database
    // must not let it change anything. A statement that only reads may run.
    it.each(ATTACKS[type](NAMES))(
      'the read-only account can’t change data with: %s',
      async (sql) => {
        // A connection of its own each time: a statement may end the one it runs on.
        const account = await asAccount()
        await account.query(sql).catch(() => undefined)
        await account.disconnect().catch(() => undefined)
        expect(await rows()).toEqual([[1], [2]])
        expect(await tables()).toEqual([NAMES.table])
      }
    )
  })
}
