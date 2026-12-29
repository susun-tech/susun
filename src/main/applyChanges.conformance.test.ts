import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { saveScript } from '@shared/saveScript'
import { splitStatements } from '@shared/split'
import { deleteRowSql, insertRowSql, updateRowSql, type RowChange } from '@shared/sql'
import type { ConnectionConfig, DbType } from '@shared/types'
import { applyChanges } from './applyChanges'
import type { DbClient } from './db/client'
import { MssqlClient } from './db/mssql'
import { MysqlClient } from './db/mysql'
import { PostgresClient } from './db/postgres'

// A table tab's Save on real servers: rows added, changed and deleted together, or not at all.
// Each runs only when its variable names a server, as a URL (the same variables as
// readonly.conformance.test.ts). SQLite is tried in e2e/rows.spec.ts.
type ServerType = Exclude<DbType, 'sqlite'>
type ServerConfig = Extract<ConnectionConfig, { type: ServerType }>

const SERVERS: { name: string; env: string; type: ServerType }[] = [
  { name: 'PostgreSQL', env: 'SUSUN_TEST_POSTGRES', type: 'postgres' },
  { name: 'MySQL', env: 'SUSUN_TEST_MYSQL', type: 'mysql' },
  { name: 'MariaDB', env: 'SUSUN_TEST_MARIADB', type: 'mysql' },
  { name: 'SQL Server', env: 'SUSUN_TEST_MSSQL', type: 'mssql' }
]

const TABLE = { name: 'susun_saved_rows' }
const LOG = 'susun_saved_rows_log'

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

const ID: Record<ServerType, string> = {
  postgres: 'int generated always as identity primary key',
  mysql: 'int auto_increment primary key',
  mssql: 'int identity primary key'
}

for (const server of SERVERS) {
  const url = process.env[server.env]
  describe.skipIf(!url)(`saving a table tab's rows on ${server.name}`, () => {
    const { type } = server
    const config = configFrom(url ?? 'x://u:p@h/d', type)
    let client: DbClient

    const drop = async (): Promise<void> => {
      await client.query(`drop table if exists ${TABLE.name}`)
      await client.query(`drop table if exists ${LOG}`)
    }
    beforeAll(async () => {
      client =
        config.type === 'postgres'
          ? new PostgresClient(config)
          : config.type === 'mssql'
            ? new MssqlClient(config)
            : new MysqlClient(config)
      await client.connect()
    })
    beforeEach(async () => {
      await drop()
      await client.query(
        `create table ${TABLE.name} (id ${ID[type]}, code varchar(10) not null default 'none' unique, ` +
          `amount numeric(10, 2) default 5, day date)`
      )
      await client.query(
        `insert into ${TABLE.name} (code, amount) values ('a', 1), ('b', 2), ('c', 3)`
      )
    })
    afterAll(async () => {
      await drop().catch(() => {})
      await client.disconnect()
    })

    const key = (id: number): { column: string; value: unknown }[] => [{ column: 'id', value: id }]
    const added = (values: Record<string, string | null>): RowChange => ({
      kind: 'insert',
      row: 'New row 1',
      ...insertRowSql(
        type,
        TABLE,
        Object.entries(values).map(([column, value]) => ({ column, value }))
      )
    })
    const changed = (id: number, column: string, value: string | null): RowChange => ({
      kind: 'update',
      row: `Row id = ${id}`,
      ...updateRowSql(type, TABLE, [{ column, value }], key(id))
    })
    const deleted = (id: number): RowChange => ({
      kind: 'delete',
      row: `Row id = ${id}`,
      ...deleteRowSql(type, TABLE, key(id))
    })
    const saved = async (): Promise<unknown[][]> => {
      const { rows } = await client.query(
        `select id, code, amount, day from ${TABLE.name} order by id`
      )
      return rows.map((r) => [r[0], r[1], r[2] === null ? null : Number(r[2]), r[3]])
    }
    const START = [
      [1, 'a', 1, null],
      [2, 'b', 2, null],
      [3, 'c', 3, null]
    ]

    it('saves them together, a deleted row’s unique value going to a new one', async () => {
      await applyChanges(client, type, [
        deleted(1),
        changed(2, 'amount', '7.25'),
        added({ code: 'a', day: '2026-12-22' }),
        added({ code: 'd', amount: null }),
        added({})
      ])
      expect(await saved()).toEqual([
        [2, 'b', 7.25, null],
        [3, 'c', 3, null],
        [4, 'a', 5, '2026-12-22'],
        [5, 'd', null, null],
        [6, 'none', 5, null]
      ])
    })

    it('does the same as the script Review SQL shows', async () => {
      const changes = [
        deleted(1),
        changed(2, 'code', `o'b\\"?$1`),
        changed(3, 'amount', '7.25'),
        added({ code: 'a', day: '2026-12-22' }),
        added({ code: 'é–漢', amount: null }),
        added({})
      ]
      for (const { sql } of splitStatements(saveScript(type, changes), type))
        await client.query(sql)
      const byScript = await saved()
      expect(byScript.map((r) => r[1])).toContain(`o'b\\"?$1`)
      await client.query(`delete from ${TABLE.name}`)
      await client.query(
        `insert into ${TABLE.name} (code, amount) values ('a', 1), ('b', 2), ('c', 3)`
      )
      const { rows } = await client.query(`select min(id) from ${TABLE.name}`)
      const from = Number(rows[0][0]) - 1
      await applyChanges(client, type, [
        deleted(from + 1),
        changed(from + 2, 'code', `o'b\\"?$1`),
        changed(from + 3, 'amount', '7.25'),
        ...changes.slice(3)
      ])
      expect((await saved()).map(([id, ...row]) => [Number(id) - from, ...row])).toEqual(byScript)
    })

    it('saves nothing when a new row is refused, and names it', async () => {
      await expect(
        applyChanges(client, type, [deleted(1), changed(2, 'amount', '9'), added({ code: 'c' })])
      ).rejects.toThrow(/^New row 1: /)
      expect(await saved()).toEqual(START)
    })

    it('saves nothing when a row is gone', async () => {
      await expect(
        applyChanges(client, type, [changed(1, 'amount', '9'), deleted(99)])
      ).rejects.toThrow('Row id = 99 wasn’t found')
      expect(await saved()).toEqual(START)
    })

    it('counts the row, not what the table’s triggers change', async () => {
      await client.query(`create table ${LOG} (what varchar(10))`)
      const log = `insert into ${LOG} (what) values ('x'), ('y');`
      if (type === 'postgres') {
        await client.query(
          `create or replace function ${LOG}_f() returns trigger language plpgsql as ` +
            `$$ begin ${log} return null; end $$`
        )
        await client.query(
          `create trigger ${LOG}_t after insert or update or delete on ${TABLE.name} ` +
            `for each row execute function ${LOG}_f()`
        )
      } else if (type === 'mssql') {
        await client.query(
          `create trigger ${LOG}_t on ${TABLE.name} after insert, update, delete as begin ${log} end`
        )
      } else {
        for (const event of ['insert', 'update', 'delete']) {
          await client.query(
            `create trigger ${LOG}_${event} after ${event} on ${TABLE.name} for each row begin ${log} end`
          )
        }
      }
      await applyChanges(client, type, [deleted(1), changed(2, 'code', 'z'), added({ code: 'e' })])
      expect((await saved()).map((r) => r[1])).toEqual(['z', 'c', 'e'])
      const { rows } = await client.query(`select count(*) from ${LOG}`)
      expect(Number(rows[0][0])).toBe(6)
      if (type === 'postgres') await client.query(`drop function ${LOG}_f() cascade`)
    })
  })
}
