import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  alterTablePlan,
  createTablePlan,
  renameColumn,
  startEditing,
  type DdlPlan,
  type EditedTable,
  type TableDef
} from '@shared/ddl'
import type { ConnectionConfig, DbType, QueryResult } from '@shared/types'
import { describeTable } from './describe'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'

// Reading a table's definition and changing it, on real databases: what describe reads, a plan
// changes, and reading it again shows the change. Postgres and MySQL run when their variables name
// a server (as in readonly.conformance.test.ts); SQLite always, on Node's own SQLite (the app's
// better-sqlite3 is built for Electron), which reads and runs the same SQL.
type Queries = { query(sql: string, params?: unknown[]): Promise<QueryResult> }

interface Target {
  name: string
  type: DbType
  connect: () => Promise<Queries & { close(): Promise<void> }>
}

function serverConfig(url: string, type: 'postgres' | 'mysql'): ConnectionConfig {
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

function server(name: string, env: string, type: 'postgres' | 'mysql'): Target | null {
  const url = process.env[env]
  if (!url) return null
  return {
    name,
    type,
    connect: async () => {
      const config = serverConfig(url, type)
      const client =
        config.type === 'postgres' ? new PostgresClient(config) : new MysqlClient(config as never)
      await client.connect()
      return { query: (sql, params) => client.query(sql, params), close: () => client.disconnect() }
    }
  }
}

const sqlite: Target = {
  name: 'SQLite',
  type: 'sqlite',
  connect: async () => {
    const db = new DatabaseSync(':memory:')
    db.exec('pragma foreign_keys = on')
    return {
      query: async (sql, params = []) => {
        const stmt = db.prepare(sql)
        const columns = stmt.columns().map((c) => c.name)
        if (columns.length === 0) {
          const { changes } = stmt.run(...(params as never[]))
          return { columns: [], rows: [], rowCount: Number(changes), durationMs: 0 }
        }
        stmt.setReturnArrays(true)
        const rows = stmt.all(...(params as never[])) as unknown as unknown[][]
        return { columns, rows, rowCount: rows.length, durationMs: 0 }
      },
      close: async () => db.close()
    }
  }
}

const TARGETS = [
  server('PostgreSQL', 'SUSUN_TEST_POSTGRES', 'postgres'),
  server('MySQL', 'SUSUN_TEST_MYSQL', 'mysql'),
  server('MariaDB', 'SUSUN_TEST_MARIADB', 'mysql'),
  sqlite
].filter((t): t is Target => t !== null)

// What applyDdl in ipc.ts does with a plan.
async function apply(db: Queries, plan: DdlPlan): Promise<void> {
  if (plan.foreignKeysOff) await db.query('pragma foreign_keys = off')
  if (plan.transaction) await db.query('begin')
  try {
    for (const sql of plan.statements) await db.query(sql)
    if (plan.checkForeignKeys) {
      const { rows } = await db.query('select * from pragma_foreign_key_check(?)', [
        plan.checkForeignKeys.name
      ])
      if (rows.length) throw new Error('foreign key check failed')
    }
    if (plan.transaction) await db.query('commit')
  } catch (err) {
    if (plan.transaction) await db.query('rollback').catch(() => {})
    throw err
  } finally {
    if (plan.foreignKeysOff) await db.query('pragma foreign_keys = on')
  }
}

const PREFIX = 'susun_ddl_'

for (const target of TARGETS) {
  describe(`table definitions on ${target.name}`, () => {
    const { type } = target
    let db: Queries & { close(): Promise<void> }
    const t = (name: string): string => `${PREFIX}${name}`
    const ref = (name: string): { name: string } => ({ name: t(name) })
    const int = type === 'mysql' ? 'int(11)' : 'integer'
    const text = type === 'mysql' ? 'varchar(100)' : 'text'

    async function drop(): Promise<void> {
      await db.query(`drop view if exists ${t('titles')}`).catch(() => {})
      for (const name of ['books', 'books_copy', 'library', 'authors']) {
        await db.query(`drop table if exists ${t(name)}`).catch(() => {})
      }
    }

    beforeAll(async () => {
      db = await target.connect()
      await drop()
      await db.query(`create table ${t('authors')} (id ${int} primary key, name ${text})`)
      const plan = createTablePlan(type, {
        table: ref('books'),
        columns: [
          {
            name: 'id',
            type: int,
            nullable: false,
            default: null,
            autoIncrement: true,
            comment: ''
          },
          {
            name: 'title',
            type: text,
            nullable: false,
            default: null,
            autoIncrement: false,
            comment: ''
          },
          {
            name: 'author_id',
            type: int,
            nullable: true,
            default: null,
            autoIncrement: false,
            comment: ''
          },
          {
            name: 'note',
            type: text,
            nullable: true,
            default: "'none'",
            autoIncrement: false,
            comment: type === 'sqlite' ? '' : 'free text'
          }
        ],
        primaryKey: ['id'],
        indexes: [{ name: t('books_title'), columns: ['title'], unique: true }],
        foreignKeys: [
          {
            name: type === 'sqlite' ? '' : t('books_author'),
            columns: ['author_id'],
            references: ref('authors'),
            referencedColumns: ['id'],
            onUpdate: 'no action',
            onDelete: 'cascade'
          }
        ],
        sqlite: type === 'sqlite' ? { triggers: [], withoutRowid: false, strict: false } : undefined
      })
      await apply(db, plan)
      // A view on the table, which a rebuild must not break.
      await db.query(`create view ${t('titles')} as select title from ${t('books')}`)
      await db.query(`insert into ${t('authors')} (id, name) values (1, 'Le Guin')`)
      await db.query(
        `insert into ${t('books')} (title, author_id) values ('The Dispossessed', 1), ('Kindred', null)`
      )
    })
    afterAll(async () => {
      await drop()
      await db.close()
    })

    async function read(name = 'books'): Promise<TableDef> {
      return describeTable(db, type, ref(name))
    }

    it('reads what was created', async () => {
      const def = await read()
      expect(def.columns.map((c) => [c.name, c.nullable, c.autoIncrement])).toEqual([
        ['id', false, true],
        ['title', false, false],
        ['author_id', true, false],
        ['note', true, false]
      ])
      // Postgres says what type a literal is.
      expect(def.columns[3].default).toBe(type === 'postgres' ? "'none'::text" : "'none'")
      if (type !== 'sqlite') expect(def.columns[3].comment).toBe('free text')
      expect(def.primaryKey).toEqual(['id'])
      expect(def.indexes.find((i) => i.name === t('books_title'))).toMatchObject({
        columns: ['title'],
        unique: true
      })
      expect(def.foreignKeys).toEqual([
        expect.objectContaining({
          columns: ['author_id'],
          references: expect.objectContaining({ name: t('authors') }),
          referencedColumns: ['id'],
          onDelete: 'cascade'
        })
      ])
    })

    it('makes the same table again from what it read', async () => {
      const def = await read()
      const copy: EditedTable = {
        ...startEditing(def),
        table: { ...def.table, name: t('books_copy') },
        primaryKeyName: undefined,
        indexes: def.indexes
          .filter((i) => !i.definition)
          .map((i) => ({ ...i, name: `${i.name}_copy` })),
        foreignKeys: def.foreignKeys.map((k) => ({ ...k, name: k.name && `${k.name}_copy` }))
      }
      await apply(db, createTablePlan(type, copy))
      const again = await read('books_copy')
      expect(again.columns).toEqual(def.columns)
      expect(again.primaryKey).toEqual(def.primaryKey)
      expect(again.foreignKeys.map((k) => k.columns)).toEqual(def.foreignKeys.map((k) => k.columns))
    })

    it('changes columns, keeps the rows, and reads back the change', async () => {
      const before = await read()
      let after = renameColumn(startEditing(before), 'title', 'name')
      after = {
        ...after,
        columns: [
          ...after.columns.map((c) =>
            c.name === 'note'
              ? { ...c, default: "'n/a'", comment: type === 'sqlite' ? '' : 'remarks' }
              : c.name === 'author_id'
                ? { ...c, nullable: type === 'sqlite' }
                : c
          ),
          {
            name: 'pages',
            type: int,
            nullable: true,
            default: null,
            autoIncrement: false,
            comment: ''
          }
        ],
        indexes: [...after.indexes, { name: t('books_pages'), columns: ['pages'], unique: false }]
      }
      // Kindred has no author, which NOT NULL refuses: the change fails, and changes nothing.
      if (type !== 'sqlite') {
        await expect(apply(db, alterTablePlan(type, before, after))).rejects.toThrow()
        if (type === 'postgres') expect(await read()).toEqual(before)
        await db.query(`update ${t('books')} set author_id = 1`)
      }
      await apply(db, alterTablePlan(type, await read(), after))
      const now = await read()
      expect(now.columns.map((c) => c.name)).toEqual(['id', 'name', 'author_id', 'note', 'pages'])
      expect(now.columns[3].default).toBe(type === 'postgres' ? "'n/a'::text" : "'n/a'")
      if (type !== 'sqlite') {
        expect(now.columns[3].comment).toBe('remarks')
        expect(now.columns[2].nullable).toBe(false)
      }
      expect(now.indexes.map((i) => i.name)).toEqual(
        expect.arrayContaining([t('books_title'), t('books_pages')])
      )
      expect(now.indexes.find((i) => i.name === t('books_title'))?.columns).toEqual(['name'])
      const { rows } = await db.query(`select name from ${t('books')} order by id`)
      expect(rows).toEqual([['The Dispossessed'], ['Kindred']])
    })

    it('changes a column’s type and a foreign key, and renames the table', async () => {
      const before = await read()
      const after = startEditing(before)
      after.columns = after.columns.map((c) =>
        c.name === 'pages' ? { ...c, type: type === 'mysql' ? 'bigint(20)' : 'bigint' } : c
      )
      after.foreignKeys = after.foreignKeys.map((k) => ({ ...k, onDelete: 'restrict' }))
      after.table = { ...after.table, name: t('library') }
      const plan = alterTablePlan(type, before, after)
      if (type === 'sqlite') expect(plan.foreignKeysOff).toBe(true)
      await apply(db, plan)
      const now = await read('library')
      expect(now.columns.find((c) => c.name === 'pages')?.type.toLowerCase()).toMatch(/^bigint/)
      expect(now.foreignKeys[0].onDelete).toBe('restrict')
      const { rows } = await db.query(`select count(*) from ${t('library')}`)
      expect(Number(rows[0][0])).toBe(2)
    })
  })
}
