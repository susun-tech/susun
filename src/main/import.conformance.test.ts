import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConnectionConfig, DbType } from '@shared/types'
import type { DbClient } from './db/client'
import { MysqlClient } from './db/mysql'
import { PostgresClient } from './db/postgres'
import { importCsv } from './import'

// A CSV import on real servers: the database turns each field's text into its column's type,
// and a refused row rolls the whole file back. Each runs only when its variable names a server,
// as a URL (the same variables as readonly.conformance.test.ts). SQLite is tried in
// e2e/import.spec.ts.
type ServerType = Exclude<DbType, 'sqlite'>
type ServerConfig = Extract<ConnectionConfig, { type: ServerType }>

const SERVERS: { name: string; env: string; type: ServerType }[] = [
  { name: 'PostgreSQL', env: 'SUSUN_TEST_POSTGRES', type: 'postgres' },
  { name: 'MySQL', env: 'SUSUN_TEST_MYSQL', type: 'mysql' },
  { name: 'MariaDB', env: 'SUSUN_TEST_MARIADB', type: 'mysql' }
]

const TABLE = 'susun_import_rows'

function configFrom(url: string, type: ServerType): ServerConfig {
  const { hostname, port, username, password, pathname } = new URL(url)
  return {
    type,
    host: hostname,
    port: Number(port) || (type === 'postgres' ? 5432 : 3306),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    ssl: 'off'
  }
}

async function* pieces(text: string): AsyncIterable<string> {
  // Small pieces, so records and characters are split between them.
  for (let i = 0; i < text.length; i += 7) yield text.slice(i, i + 7)
}

const CSV = [
  'id,amount,big,at,day,flag,label,doc',
  '1,12.50,9007199254740993,2026-12-10 01:02:03,2026-12-10,true,"a, ""b""",{"k":1}',
  '2,,,,,,,',
  '3,0,-1,2000-01-01 00:00:00,2000-01-01,false,"",[]',
  '4,1,2,2026-01-01 00:00:00,2026-01-01,true,日本語,null'
].join('\r\n')

for (const server of SERVERS) {
  const url = process.env[server.env]
  describe.skipIf(!url)(`CSV import on ${server.name}`, () => {
    const config = configFrom(url ?? 'x://u:p@h/d', server.type)
    const postgres = config.type === 'postgres'
    let client: DbClient

    beforeAll(async () => {
      client = postgres ? new PostgresClient(config) : new MysqlClient(config)
      await client.connect()
      await client.query(`drop table if exists ${TABLE}`)
      await client.query(
        `create table ${TABLE} (id int primary key, amount numeric(10, 2), big bigint, ` +
          `at timestamp null, day date, flag boolean, label varchar(40), doc ${postgres ? 'jsonb' : 'json'}, ` +
          `note varchar(10) default 'none')`
      )
    })
    afterAll(async () => {
      await client.query(`drop table if exists ${TABLE}`).catch(() => {})
      await client.disconnect()
    })

    const COLUMNS = ['id', 'amount', 'big', 'at', 'day', 'flag', 'label', 'doc']
    const run = async (text: string): Promise<number> => {
      const types = new Map(
        (await client.listColumns({ name: TABLE })).map((c) => [c.name, c.dataType])
      )
      return importCsv(pieces(text), {
        type: server.type,
        table: { name: TABLE },
        delimiter: ',',
        header: true,
        mapping: { columns: COLUMNS, sources: COLUMNS.map((_, i) => i) },
        dataTypes: COLUMNS.map((c) => types.get(c) ?? ''),
        insert: async ({ sql, params }) => {
          await client.query(sql, params)
        }
      })
    }

    it('converts each field to its column’s type', async () => {
      await client.query('begin')
      expect(await run(CSV)).toBe(4)
      await client.query('commit')
      const { rows } = await client.query(
        `select id, amount, big, at, day, flag, label, doc, note from ${TABLE} order by id`
      )
      // MySQL's booleans are numbers, a bigint that fits is a number, and JSON arrives as text.
      const flag = (v: unknown): unknown => (v === null ? null : v === true || Number(v) === 1)
      const doc = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : v)
      expect(
        rows.map((r) => [
          r[0],
          r[1],
          r[2] === null ? null : String(r[2] as string | number),
          r[3],
          r[4],
          flag(r[5]),
          r[6],
          doc(r[7]),
          r[8]
        ])
      ).toEqual([
        [
          1,
          '12.50',
          '9007199254740993',
          '2026-12-10 01:02:03',
          '2026-12-10',
          true,
          'a, "b"',
          { k: 1 },
          'none'
        ],
        [2, null, null, null, null, null, null, null, 'none'],
        [3, '0.00', '-1', '2000-01-01 00:00:00', '2000-01-01', false, '', [], 'none'],
        [4, '1.00', '2', '2026-01-01 00:00:00', '2026-01-01', true, '日本語', null, 'none']
      ])
    })

    it('keeps nothing of a file with a row the database refuses', async () => {
      await client.query('begin')
      // Row 5 is new, but row 1 is already there.
      await expect(run(`${COLUMNS.join(',')}\n5,,,,,,,\n1,,,,,,,\n`)).rejects.toThrow(
        /lines 2 to 3 was refused/
      )
      await client.query('rollback')
      const { rows } = await client.query(`select count(*) from ${TABLE}`)
      expect(Number(rows[0][0])).toBe(4)
    })
  })
}
