import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  alterTablePlan,
  createTablePlan,
  planScript,
  renameColumn,
  startEditing,
  tableSql,
  type DdlPlan,
  type EditedTable,
  type TableDef
} from '@shared/ddl'
import { splitStatements } from '@shared/split'
import { beginSql } from '@shared/sql'
import type { ConnectionConfig, DbType, QueryResult, TableInfo } from '@shared/types'
import { describeTable } from './describe'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'

// Reading a table's definition and changing it, on real databases: what describe reads, a plan
// changes, and reading it again shows the change. Postgres and MySQL run when their variables name
// a server (as in readonly.conformance.test.ts); SQLite always, on Node's own SQLite (the app's
// better-sqlite3 is built for Electron), which reads and runs the same SQL.
type Queries = {
  query(sql: string, params?: unknown[]): Promise<QueryResult>
  // A server's list of tables; SQLite's is its own process's.
  tables?(): Promise<TableInfo[]>
}

interface Target {
  name: string
  type: DbType
  connect: () => Promise<Queries & { close(): Promise<void> }>
}

function serverConfig(url: string, type: 'postgres' | 'mysql' | 'mssql'): ConnectionConfig {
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

function server(name: string, env: string, type: 'postgres' | 'mysql' | 'mssql'): Target | null {
  const url = process.env[env]
  if (!url) return null
  return {
    name,
    type,
    connect: async () => {
      const config = serverConfig(url, type)
      const client =
        config.type === 'postgres'
          ? new PostgresClient(config)
          : config.type === 'mssql'
            ? new MssqlClient(config)
            : new MysqlClient(config as never)
      await client.connect()
      return {
        query: (sql, params) => client.query(sql, params),
        tables: () => client.listTables(),
        close: () => client.disconnect()
      }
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
  server('SQL Server', 'SUSUN_TEST_MSSQL', 'mssql'),
  sqlite
].filter((t): t is Target => t !== null)

// What applyDdl in ipc.ts does with a plan.
async function apply(db: Queries, plan: DdlPlan, type: DbType): Promise<void> {
  if (plan.foreignKeysOff) await db.query('pragma foreign_keys = off')
  if (plan.transaction) await db.query(beginSql(type))
  try {
    for (const sql of plan.statements) {
      await db.query(sql).catch((err: Error) => {
        throw new Error(`${err.message}\n${sql}`)
      })
    }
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
    const int = type === 'mysql' ? 'int(11)' : type === 'mssql' ? 'int' : 'integer'
    const text = type === 'mysql' ? 'varchar(100)' : type === 'mssql' ? 'nvarchar(100)' : 'text'
    // How each database writes a literal default back: Postgres with its type, SQL Server in
    // brackets.
    const literal = (value: string): string =>
      type === 'postgres' ? `'${value}'::text` : type === 'mssql' ? `('${value}')` : `'${value}'`
    // SQLite and SQL Server keep no column comments.
    const comments = type === 'postgres' || type === 'mysql'

    async function drop(): Promise<void> {
      await db.query(`drop view if exists ${t('titles')}`).catch(() => {})
      // A security policy holds on to its tables and function.
      if (type === 'mssql') {
        await db.query(`drop security policy if exists ${t('policy')}`)
        await db.query(`drop security policy if exists ${t('view_policy')}`)
        await db.query(`drop view if exists ${t('seen')}`)
        await db.query(`drop function if exists dbo.${t('rule')}`)
      }
      for (const name of [
        'books',
        'books_copy',
        'library',
        'authors',
        'gen',
        'gen_copy',
        'keyed',
        'batches',
        'indexed',
        'secured',
        'open'
      ]) {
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
            comment: comments ? 'free text' : ''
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
      await apply(db, plan, type)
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
      expect(def.columns[3].default).toBe(literal('none'))
      if (comments) expect(def.columns[3].comment).toBe('free text')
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
      await apply(db, createTablePlan(type, copy), type)
      const again = await read('books_copy')
      // SQL Server names a default's constraint itself, differently each time.
      const unnamed = (columns: TableDef['columns']): unknown[] =>
        columns.map((c) => ({ ...c, defaultName: undefined }))
      expect(unnamed(again.columns)).toEqual(unnamed(def.columns))
      expect(again.primaryKey).toEqual(def.primaryKey)
      expect(again.foreignKeys.map((k) => k.columns)).toEqual(def.foreignKeys.map((k) => k.columns))
    })

    it('changes columns, keeps the rows, and reads back the change', async () => {
      const before = await read()
      const start = startEditing(before)
      let after = renameColumn(
        start,
        start.columns.findIndex((c) => c.name === 'title'),
        'name'
      )
      after = {
        ...after,
        columns: [
          ...after.columns.map((c) =>
            c.name === 'note'
              ? { ...c, default: "'n/a'", comment: comments ? 'remarks' : '' }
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
        await expect(apply(db, alterTablePlan(type, before, after), type)).rejects.toThrow()
        if (type === 'postgres' || type === 'mssql') expect(await read()).toEqual(before)
        await db.query(`update ${t('books')} set author_id = 1`)
      }
      await apply(db, alterTablePlan(type, await read(), after), type)
      const now = await read()
      expect(now.columns.map((c) => c.name)).toEqual(['id', 'name', 'author_id', 'note', 'pages'])
      expect(now.columns[3].default).toBe(literal('n/a'))
      if (comments) expect(now.columns[3].comment).toBe('remarks')
      if (type !== 'sqlite') expect(now.columns[2].nullable).toBe(false)
      expect(now.indexes.map((i) => i.name)).toEqual(
        expect.arrayContaining([t('books_title'), t('books_pages')])
      )
      expect(now.indexes.find((i) => i.name === t('books_title'))?.columns).toEqual(['name'])
      const { rows } = await db.query(`select name from ${t('books')} order by id`)
      expect(rows).toEqual([['The Dispossessed'], ['Kindred']])
    })

    it.runIf(type === 'mssql')(
      'leaves nothing done or open when a batch of the script fails in a query tab',
      async () => {
        await db.query(`create table ${t('batches')} (id int primary key)`)
        const before = await read('batches')
        const after = startEditing(before)
        after.columns = [...after.columns, { ...after.columns[0], name: 'n', was: undefined }]
        const plan = alterTablePlan(type, before, after)
        // A statement that fails after the column is added.
        plan.statements.push(`alter table ${t('batches')} add constraint x check (missing > 0)`)
        for (const batch of splitStatements(planScript(plan, type), type)) {
          const failed = await db.query(batch.sql).then(
            () => false,
            () => true
          )
          if (failed) break
        }
        expect((await db.query('select @@trancount')).rows).toEqual([[0]])
        expect((await read('batches')).columns.map((c) => c.name)).toEqual(['id'])
      }
    )

    it('retypes a primary key column', async () => {
      // On SQL Server, with a foreign key of the table's own that refers to it.
      await db.query(
        `create table ${t('keyed')} (id ${int} primary key, n ${int}${
          type === 'mssql' ? `, parent ${int} references ${t('keyed')} (id)` : ''
        })`
      )
      await db.query(`insert into ${t('keyed')} (id, n) values (1, 2)`)
      const before = await read('keyed')
      const after = startEditing(before)
      // SQL Server's foreign key column must have the type of the column it refers to, so the two
      // change together.
      const retyped = new Set(type === 'mssql' ? ['id', 'parent'] : ['id'])
      after.columns = after.columns.map((c) =>
        retyped.has(c.name) ? { ...c, type: type === 'mysql' ? 'bigint(20)' : 'bigint' } : c
      )
      await apply(db, alterTablePlan(type, before, after), type)
      const now = await read('keyed')
      expect(now.columns[0].type.toLowerCase()).toMatch(/^bigint/)
      expect(now.primaryKey).toEqual(['id'])
      expect((await db.query(`select n from ${t('keyed')} where id = 1`)).rows).toEqual([[2]])
    })

    // SQLite's generated columns block a rebuild, and describe can't read their expression.
    it.skipIf(type === 'sqlite')(
      'keeps a stored generated column stored, through SQL: Create and a rename',
      async () => {
        const expression = type === 'mssql' ? '[id]*(2)' : 'id * 2'
        await apply(
          db,
          createTablePlan(type, {
            table: ref('gen'),
            columns: [
              {
                name: 'id',
                type: int,
                nullable: false,
                default: null,
                autoIncrement: false,
                comment: ''
              },
              {
                name: 'twice',
                type: int,
                // NOT NULL, which a generated column written again must keep too (MariaDB allows
                // none on a generated column).
                nullable: target.name === 'MariaDB',
                default: null,
                autoIncrement: false,
                comment: '',
                generated: expression,
                stored: true
              }
            ],
            primaryKey: ['id'],
            indexes: [],
            foreignKeys: []
          }),
          type
        )
        const def = await read('gen')
        expect(def.columns[1]).toMatchObject({ generated: expect.any(String), stored: true })
        // SQL: Create table, under another name.
        await apply(
          db,
          createTablePlan(type, {
            ...startEditing(def),
            table: { ...def.table, name: t('gen_copy') },
            primaryKeyName: undefined
          }),
          type
        )
        expect((await read('gen_copy')).columns[1]).toMatchObject({
          generated: def.columns[1].generated,
          stored: true,
          nullable: target.name === 'MariaDB'
        })
        // A rename keeps it as it was. SQL Server can't rename a computed column at all.
        const rename = renameColumn(startEditing(def), 1, 'double')
        if (type === 'mssql') {
          expect(() => alterTablePlan(type, def, rename)).toThrow(/can’t rename a computed column/)
          return
        }
        await apply(db, alterTablePlan(type, def, rename), type)
        const renamed = await read('gen')
        expect(renamed.columns[1]).toMatchObject({ name: 'double', stored: true })
        await db.query(`insert into ${t('gen')} (id) values (21)`)
        const { rows } = await db.query(
          `select ${type === 'mysql' ? '`double`' : '"double"'} from ${t('gen')}`
        )
        expect(Number(rows[0][0])).toBe(42)
      }
    )

    const listed = async (name: string): Promise<TableInfo | undefined> =>
      (await db.tables?.())?.find((table) => table.name === t(name))

    it.skipIf(type !== 'postgres')('reads and makes again a table’s policies', async () => {
      const secured = t('secured')
      await db.query(`create table ${secured} (id int primary key, owner text, "In Print" bool)`)
      expect((await read('secured')).rowSecurity).toEqual({ enabled: false, policies: [] })
      expect(await listed('secured')).toMatchObject({ type: 'table' })
      expect(await listed('secured')).not.toHaveProperty('rowSecurity')

      for (const sql of [
        `alter table ${secured} enable row level security`,
        `alter table ${secured} force row level security`,
        `create policy "Own rows" on ${secured} using (owner = current_user)`,
        `create policy adds on ${secured} as restrictive for insert to pg_monitor, pg_read_all_data
           with check (id > 0 and "In Print")`,
        `create policy edits on ${secured} for update using (true) with check (owner is not null)`,
        `create policy listed on ${secured} for select
           using (exists (select 1 from ${t('authors')} a where a.id = ${secured}.id))`,
        `create policy removes on ${secured} for delete using (false)`
      ]) {
        await db.query(sql)
      }
      const def = await read('secured')
      expect(def.rowSecurity).toMatchObject({ enabled: true, forced: true })
      const policies = new Map(def.rowSecurity?.policies.map((p) => [p.name, p]))
      expect([...policies.keys()].sort()).toEqual([
        'Own rows',
        'adds',
        'edits',
        'listed',
        'removes'
      ])
      expect(policies.get('Own rows')).toEqual({
        name: 'Own rows',
        applies: 'all',
        enabled: true,
        roles: ['public'],
        using: '(owner = CURRENT_USER)',
        check: null
      })
      expect(policies.get('adds')).toEqual({
        name: 'adds',
        applies: 'insert',
        enabled: true,
        roles: ['pg_monitor', 'pg_read_all_data'],
        restrictive: true,
        using: null,
        check: '((id > 0) AND "In Print")'
      })
      expect(policies.get('edits')).toMatchObject({
        applies: 'update',
        using: 'true',
        check: '(owner IS NOT NULL)'
      })
      expect(policies.get('listed')).toMatchObject({
        applies: 'select',
        using: expect.stringContaining('EXISTS')
      })
      expect(policies.get('removes')).toMatchObject({ applies: 'delete', using: 'false' })
      expect(await listed('secured')).toMatchObject({ type: 'table', rowSecurity: true })

      // SQL: Create table, as the query tab runs it, once the table is gone.
      const script = `${tableSql(type, def).join(';\n\n')};\n`
      await db.query(`drop table ${secured}`)
      for (const { sql } of splitStatements(script, type)) await db.query(sql)
      expect(await read('secured')).toEqual(def)
      // A view has none to show.
      expect(await read('titles')).not.toHaveProperty('rowSecurity')
    })

    it.skipIf(type !== 'mssql')('reads every kind of index, its columns in order', async () => {
      const [name, on] = [t('indexed'), `[dbo].[${t('indexed')}]`]
      await db.query(
        `create table ${name} (z int not null, a int not null, m int, n int, [o]]dd, name] int,
         constraint ${name}_pk primary key (z, a), constraint ${name}_uq unique (n, m))`
      )
      for (const sql of [
        `create index ${name}_plain on ${name} (n, a, m)`,
        `create unique index ${name}_desc on ${name} (m desc, [o]]dd, name], a desc)`,
        `create index ${name}_incl on ${name} (m) include (n, a)`,
        `create index ${name}_part on ${name} (n) where n > 5`,
        `create nonclustered columnstore index ${name}_store on ${name} (a, m)`
      ]) {
        await db.query(sql)
      }
      const def = await read('indexed')
      expect(def.primaryKey).toEqual(['z', 'a'])
      expect(def.primaryKeyName).toBe(`${name}_pk`)
      const custom = { columns: [], unique: false }
      expect(def.indexes).toEqual([
        {
          ...custom,
          name: `${name}_desc`,
          unique: true,
          definition: `create unique nonclustered index [${name}_desc] on ${on} ([m] desc, [o]]dd, name], [a] desc)`
        },
        {
          ...custom,
          name: `${name}_incl`,
          definition: `create nonclustered index [${name}_incl] on ${on} ([m]) include ([n], [a])`
        },
        {
          ...custom,
          name: `${name}_part`,
          definition: `create nonclustered index [${name}_part] on ${on} ([n]) where ([n]>(5))`
        },
        { name: `${name}_plain`, columns: ['n', 'a', 'm'], unique: false },
        expect.objectContaining({ ...custom, name: `${name}_store` }),
        { name: `${name}_uq`, columns: ['n', 'm'], unique: true, constraint: true }
      ])
    })

    it.skipIf(type !== 'mssql')('reads the security policies on a table', async () => {
      const [secured, open, rule] = [t('secured'), t('open'), `dbo.${t('rule')}`]
      await db.query(`create table ${secured} (id int primary key, owner sysname not null)`)
      await db.query(`create table ${open} (id int primary key, owner sysname not null)`)
      expect((await read('secured')).rowSecurity).toEqual({ enabled: false, policies: [] })
      await db.query(
        `create function ${rule}(@owner sysname) returns table with schemabinding
         as return select 1 as ok where @owner = user_name()`
      )
      await db.query(
        `create security policy ${t('policy')}
         add filter predicate ${rule}(owner) on dbo.${secured},
         add block predicate ${rule}(owner) on dbo.${secured} after insert
         with (state = on)`
      )
      const policy = {
        schema: 'dbo',
        name: t('policy'),
        using: `([dbo].[${t('rule')}]([owner]))`,
        check: null
      }
      const def = await read('secured')
      expect(def.rowSecurity).toEqual({
        enabled: true,
        policies: [
          { ...policy, applies: 'filter', enabled: true },
          { ...policy, applies: 'block after insert', enabled: true }
        ]
      })
      expect(await listed('secured')).toMatchObject({ rowSecurity: true })
      // Only the table it names.
      expect((await read('open')).rowSecurity).toEqual({ enabled: false, policies: [] })
      expect(await listed('open')).not.toHaveProperty('rowSecurity')

      await db.query(`alter security policy ${t('policy')} with (state = off)`)
      expect((await read('secured')).rowSecurity).toMatchObject({
        enabled: false,
        policies: [{ enabled: false }, { enabled: false }]
      })
      expect(await listed('secured')).not.toHaveProperty('rowSecurity')

      // A view can have a policy too; one without says nothing of it.
      expect(await read('titles')).not.toHaveProperty('rowSecurity')
      await db.query(
        `create view ${t('seen')} with schemabinding as select id, owner from dbo.${open}`
      )
      await db.query(
        `create security policy ${t('view_policy')}
         add filter predicate ${rule}(owner) on dbo.${t('seen')} with (state = on)`
      )
      expect((await read('seen')).rowSecurity).toMatchObject({
        enabled: true,
        policies: [{ name: t('view_policy'), applies: 'filter' }]
      })
      expect(await listed('seen')).toMatchObject({ type: 'view', rowSecurity: true })
      await db.query(`drop security policy ${t('view_policy')}`)

      // SQL: Create table runs with its comment, and makes the table without them.
      const script = `${tableSql(type, def).join(';\n\n')};\n`
      expect(script).toContain('-- Not in this script: ')
      await db.query(`drop security policy ${t('policy')}`)
      await db.query(`drop table ${secured}`)
      for (const { sql } of splitStatements(script, type)) await db.query(sql)
      expect(await read('secured')).toMatchObject({
        columns: def.columns,
        rowSecurity: { enabled: false, policies: [] }
      })
    })

    it('changes a column’s type and a foreign key, and renames the table', async () => {
      const before = await read()
      const after = startEditing(before)
      after.columns = after.columns.map((c) =>
        c.name === 'pages' ? { ...c, type: type === 'mysql' ? 'bigint(20)' : 'bigint' } : c
      )
      after.foreignKeys = after.foreignKeys.map((k) => ({ ...k, onDelete: 'no action' }))
      after.table = { ...after.table, name: t('library') }
      const plan = alterTablePlan(type, before, after)
      if (type === 'sqlite') expect(plan.foreignKeysOff).toBe(true)
      await apply(db, plan, type)
      const now = await read('library')
      expect(now.columns.find((c) => c.name === 'pages')?.type.toLowerCase()).toMatch(/^bigint/)
      // A key without ON DELETE: MariaDB reads it as RESTRICT, which it treats NO ACTION as, and
      // MySQL 8 as NO ACTION.
      expect(type === 'mysql' ? ['restrict', 'no action'] : ['no action']).toContain(
        now.foreignKeys[0].onDelete
      )
      const { rows } = await db.query(`select count(*) from ${t('library')}`)
      expect(Number(rows[0][0])).toBe(2)
    })
  })
}
