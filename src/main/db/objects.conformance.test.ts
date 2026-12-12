import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dropObjectSql, editScript, type DbObject } from '@shared/objects'
import { splitStatements } from '@shared/split'
import type { DbType, QueryResult } from '@shared/types'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { objectCreateSql, listObjects } from './objects'
import { PostgresClient } from './postgres'

// Views, routines, triggers and events on real databases: each kind listed, its edit script
// opened and run as a query tab runs it (split into statements by the app's own splitter), and
// still there afterwards. Postgres and MySQL run when their variables name a server (as in
// readonly.conformance.test.ts); SQLite always, on Node's own SQLite.
type Db = { query(sql: string, params?: unknown[]): Promise<QueryResult>; close(): Promise<void> }

function server(env: string, type: 'postgres' | 'mysql' | 'mssql'): (() => Promise<Db>) | null {
  const url = process.env[env]
  if (!url) return null
  return async () => {
    const { hostname, port, username, password, pathname } = new URL(url)
    const config = {
      type,
      host: hostname,
      port: Number(port) || (type === 'postgres' ? 5432 : type === 'mssql' ? 1433 : 3306),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: decodeURIComponent(pathname.slice(1)),
      ssl: type === 'mssql' ? ('require' as const) : ('off' as const)
    }
    const client =
      type === 'postgres'
        ? new PostgresClient({ ...config, type })
        : type === 'mssql'
          ? new MssqlClient({ ...config, type })
          : new MysqlClient({ ...config, type })
    await client.connect()
    return { query: (sql, params) => client.query(sql, params), close: () => client.disconnect() }
  }
}

async function sqlite(): Promise<Db> {
  const db = new DatabaseSync(':memory:')
  return {
    query: async (sql, params = []) => {
      const stmt = db.prepare(sql)
      const columns = stmt.columns().map((c) => c.name)
      if (columns.length === 0) {
        stmt.run(...(params as never[]))
        return { columns: [], rows: [], rowCount: 0, durationMs: 0 }
      }
      stmt.setReturnArrays(true)
      const rows = stmt.all(...(params as never[])) as unknown as unknown[][]
      return { columns, rows, rowCount: rows.length, durationMs: 0 }
    },
    close: async () => db.close()
  }
}

const P = 'susun_obj_'

// What each database gets, in its own words.
const SETUP: Record<DbType, string[]> = {
  postgres: [
    `create table ${P}t (id integer primary key, n integer)`,
    `create view ${P}v with (security_barrier = true) as select id from ${P}t with local check option`,
    `create materialized view ${P}m as select id from ${P}t`,
    `create index ${P}m_id on ${P}m (id)`,
    `grant select on ${P}m to public`,
    `create function ${P}f(a integer) returns integer language sql as $$ select a + 1 $$`,
    `create procedure ${P}p() language plpgsql as $$ begin perform 1; end $$`,
    `create function ${P}tf() returns trigger language plpgsql as $$ begin new.n := 1; return new; end $$`,
    `create trigger ${P}trg before insert on ${P}t for each row execute function ${P}tf()`
  ],
  mysql: [
    `create table ${P}t (id int primary key, n int)`,
    `create view ${P}v as select id from ${P}t`,
    `create function ${P}f(a int) returns int deterministic return a + 1`,
    `create procedure ${P}p() begin select 1; end`,
    `create trigger ${P}trg before insert on ${P}t for each row begin set new.n = 1; end`,
    `create event ${P}e on schedule every 1 day disable do delete from ${P}t where id < 0`
  ],
  mssql: [
    `create table ${P}t (id int primary key, n int)`,
    `create view ${P}v as select id from ${P}t`,
    `create function ${P}f(@a int) returns int as begin return @a + 1 end`,
    `create procedure ${P}p as select 1 as one`,
    `create trigger ${P}trg on ${P}t after insert as update ${P}t set n = 1 where id in (select id from inserted)`
  ],
  sqlite: [
    `create table ${P}t (id integer primary key, n integer)`,
    `create view ${P}v as select id from ${P}t`,
    `create trigger ${P}trg after insert on ${P}t begin update ${P}t set n = 1 where id = new.id; end`
  ]
}

const CLEANUP: Record<DbType, string[]> = {
  postgres: [
    `drop table if exists ${P}t cascade`,
    `drop function if exists ${P}f(integer)`,
    `drop procedure if exists ${P}p()`,
    `drop function if exists ${P}tf() cascade`
  ],
  mysql: [
    `drop event if exists ${P}e`,
    `drop view if exists ${P}v`,
    `drop function if exists ${P}f`,
    `drop procedure if exists ${P}p`,
    `drop table if exists ${P}t`
  ],
  mssql: [
    `drop view if exists ${P}v`,
    `drop function if exists ${P}f`,
    `drop procedure if exists ${P}p`,
    `drop table if exists ${P}t`
  ],
  sqlite: [`drop view if exists ${P}v`, `drop table if exists ${P}t`]
}

const TARGETS: { name: string; type: DbType; connect: (() => Promise<Db>) | null }[] = [
  { name: 'PostgreSQL', type: 'postgres', connect: server('SUSUN_TEST_POSTGRES', 'postgres') },
  { name: 'MySQL', type: 'mysql', connect: server('SUSUN_TEST_MYSQL', 'mysql') },
  { name: 'MariaDB', type: 'mysql', connect: server('SUSUN_TEST_MARIADB', 'mysql') },
  { name: 'SQL Server', type: 'mssql', connect: server('SUSUN_TEST_MSSQL', 'mssql') },
  { name: 'SQLite', type: 'sqlite', connect: sqlite }
]

for (const target of TARGETS) {
  describe.skipIf(!target.connect)(`views and routines on ${target.name}`, () => {
    const { type } = target
    let db: Db

    beforeAll(async () => {
      db = await (target.connect as () => Promise<Db>)()
      for (const sql of CLEANUP[type]) await db.query(sql).catch(() => {})
      for (const sql of SETUP[type]) await db.query(sql)
    })
    afterAll(async () => {
      for (const sql of CLEANUP[type]) await db.query(sql).catch(() => {})
      await db.close()
    })

    const ours = async (): Promise<DbObject[]> =>
      (await listObjects(db, type)).filter((o) => o.name.startsWith(P))

    it('lists each kind', async () => {
      const kinds = (await ours()).map(
        (o) => `${o.kind} ${o.name}${o.table ? ` on ${o.table}` : ''}`
      )
      const expected = {
        postgres: [
          `function ${P}f`,
          `function ${P}tf`,
          `materialized view ${P}m`,
          `procedure ${P}p`,
          `trigger ${P}trg on ${P}t`,
          `view ${P}v`
        ],
        mysql: [
          `event ${P}e`,
          `function ${P}f`,
          `procedure ${P}p`,
          `trigger ${P}trg on ${P}t`,
          `view ${P}v`
        ],
        mssql: [`function ${P}f`, `procedure ${P}p`, `trigger ${P}trg on ${P}t`, `view ${P}v`],
        sqlite: [`trigger ${P}trg on ${P}t`, `view ${P}v`]
      }[type]
      expect(kinds.sort()).toEqual(expected.sort())
    })

    it('opens each one’s SQL, which runs as a script and leaves it there', async () => {
      for (const object of await ours()) {
        const script = editScript(type, object, await objectCreateSql(db, type, object))
        for (const statement of splitStatements(script, type)) {
          await db.query(statement.sql).catch((err: Error) => {
            throw new Error(`${object.kind} ${object.name}: ${err.message}\n${statement.sql}`)
          })
        }
      }
      expect((await ours()).length).toBe(SETUP[type].length - 1 - (type === 'postgres' ? 2 : 0))
      if (type === 'postgres') {
        // A view keeps its options; a materialized view its index and grant.
        const view = await db.query(
          `select array_to_string(reloptions, ',') from pg_class where relname = '${P}v'`
        )
        expect(view.rows).toEqual([['security_barrier=true,check_option=local']])
        const index = await db.query(`select indexname from pg_indexes where tablename = '${P}m'`)
        expect(index.rows).toEqual([[`${P}m_id`]])
        const grant = await db.query(`select has_table_privilege('public', '${P}m', 'select')`)
        expect(grant.rows).toEqual([[true]])
      }
      // The trigger still does what it did.
      await db.query(`insert into ${P}t (id) values (7)`)
      expect((await db.query(`select n from ${P}t where id = 7`)).rows).toEqual([[1]])
    })

    it.runIf(type === 'postgres' || type === 'sqlite')(
      'leaves one dropped first as it was when its CREATE fails',
      async () => {
        const kind = type === 'postgres' ? 'materialized view' : 'trigger'
        const object = (await ours()).find((o) => o.kind === kind)
        if (!object) throw new Error(`no ${kind}`)
        const script = editScript(type, object, await objectCreateSql(db, type, object))
        // The tab stops at the CREATE, broken here, and the user runs rollback.
        const broken = script
          .replace(/\ncommit;\n$/, '')
          .replace(/(drop [^;]*;\s*)create/i, '$1create oops')
        let stopped = false
        for (const statement of splitStatements(broken, type)) {
          stopped = await db.query(statement.sql).then(
            () => false,
            () => true
          )
          if (stopped) break
        }
        expect(stopped).toBe(true)
        await db.query('rollback')
        expect((await ours()).some((o) => o.kind === kind && o.name === object.name)).toBe(true)
      }
    )

    it('drops each one', async () => {
      for (const object of (await ours()).filter(
        (o) => o.kind !== 'function' || type !== 'postgres' || o.name !== `${P}tf`
      )) {
        await db.query(dropObjectSql(type, object))
      }
      const left = (await ours()).map((o) => o.name)
      expect(left).toEqual(type === 'postgres' ? [`${P}tf`] : [])
    })
  })
}
