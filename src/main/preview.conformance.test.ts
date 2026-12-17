import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { diffSchema } from '@shared/schemaDiff'
import type { TableDef } from '@shared/ddl'
import type { ScriptPreview } from '@shared/previewScript'
import { splitStatements } from '@shared/split'
import type { ServerConnectionConfig } from '@shared/types'
import type { DbClient } from './db/client'
import { describeTable } from './db/describe'
import { MssqlClient } from './db/mssql'
import { PostgresClient } from './db/postgres'
import { previewScript, type PreviewJob } from './preview'

// A script's preview on real servers: what it reports is what the script does, and afterwards
// the database is as it was. Each runs when its variable names a server (as in
// readonly.conformance.test.ts). SQLite's is tried through the app, by e2e/preview.spec.ts.

type Server = 'postgres' | 'mssql'

function config(url: string, type: Server): ServerConnectionConfig {
  const { hostname, port, username, password, pathname } = new URL(url)
  return {
    type,
    host: hostname,
    port: Number(port) || (type === 'postgres' ? 5432 : 1433),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    ssl: type === 'mssql' ? 'require' : 'off'
  }
}

const TARGETS = (
  [
    ['PostgreSQL', 'SUSUN_TEST_POSTGRES', 'postgres'],
    ['SQL Server', 'SUSUN_TEST_MSSQL', 'mssql']
  ] as const
).flatMap(([name, env, type]) => {
  const url = process.env[env]
  return url ? [{ name, type, config: config(url, type) }] : []
})

const SETUP: Record<Server, string[]> = {
  postgres: [
    'create table pv_authors (id integer primary key, name text not null)',
    'create table pv_books (id integer primary key, title text, author_id integer references pv_authors (id))',
    'create index pv_books_by_title on pv_books (title)',
    "insert into pv_authors values (1, 'Ann')"
  ],
  mssql: [
    'create table pv_authors (id int primary key, name nvarchar(100) not null)',
    'create table pv_books (id int primary key, title nvarchar(100), author_id int references pv_authors (id))',
    'create index pv_books_by_title on pv_books (title)',
    "insert into pv_authors values (1, 'Ann')"
  ]
}

// Adds a column, changes one's type, drops an index, and makes a table that refers to another.
const SCRIPT: Record<Server, string> = {
  postgres: `
    alter table pv_books add column pages integer;
    alter table pv_authors alter column name type varchar(200);
    drop index pv_books_by_title;
    create table pv_reviews (id integer primary key, book_id integer references pv_books (id));
    insert into pv_authors values (2, 'Bo');`,
  mssql: `
    alter table pv_books add pages int
    GO
    alter table pv_authors alter column name nvarchar(200) not null
    GO
    drop index pv_books_by_title on pv_books
    GO
    create table pv_reviews (id int primary key, book_id int references pv_books (id))
    GO
    insert into pv_authors values (2, 'Bo')`
}

const SLEEP: Record<Server, string> = {
  postgres: 'select pg_sleep(20)',
  mssql: "waitfor delay '00:00:20'"
}

const DROP = ['pv_reviews', 'pv_books', 'pv_authors', 'pv_other'].map(
  (t) => `drop table if exists ${t}`
)

for (const target of TARGETS) {
  describe(`a script’s preview on ${target.name}`, () => {
    const { type } = target
    const connect = async (): Promise<DbClient> => {
      const client =
        type === 'postgres' ? new PostgresClient(target.config) : new MssqlClient(target.config)
      await client.connect()
      return client
    }
    const statements = (sql: string): string[] => splitStatements(sql, type).map((s) => s.sql)
    let admin: DbClient
    // The whole of the three tables, to compare before and after.
    const state = async (): Promise<string> => {
      const tables = (await admin.listTables()).filter((t) => t.name.startsWith('pv_'))
      const defs: TableDef[] = []
      for (const t of tables) defs.push(await describeTable(admin, type, t))
      const { rows } = await admin.query('select id, name from pv_authors order by id')
      return JSON.stringify([defs, rows])
    }
    const preview = async (
      sql: string | string[],
      job: PreviewJob = { cancelled: false }
    ): Promise<ScriptPreview> => {
      const client = await connect()
      try {
        return await previewScript(client, type, Array.isArray(sql) ? sql : statements(sql), job)
      } finally {
        await client.disconnect()
      }
    }

    beforeAll(async () => {
      admin = await connect()
      for (const sql of [...DROP, ...SETUP[type]]) await admin.query(sql)
    })
    afterAll(async () => {
      for (const sql of DROP) await admin.query(sql)
      await admin.disconnect()
    })

    it('reports what the script changes, and keeps none of it', async () => {
      const was = await state()
      const result = await preview(SCRIPT[type])
      if (!('preview' in result)) throw new Error(JSON.stringify(result))
      expect(result.ran).toBe(5)
      const diffs = diffSchema(result.preview.before, result.preview.after)
      const byName = new Map(diffs.map((d) => [d.table.name, d]))
      expect([...byName.keys()].sort()).toEqual(['pv_authors', 'pv_books', 'pv_reviews'])
      expect(byName.get('pv_reviews')?.status).toBe('added')
      const books = byName.get('pv_books')
      expect(books?.columns.find((c) => c.name === 'pages')?.status).toBe('added')
      expect(books?.indexes.map((i) => [i.before?.name, i.status])).toContainEqual([
        'pv_books_by_title',
        'removed'
      ])
      const name = byName.get('pv_authors')?.columns.find((c) => c.name === 'name')
      expect(name?.status).toBe('changed')
      expect(name?.notes.join()).toMatch(/200/)
      // The database as it is, for the diagram to draw around the changes.
      expect(result.preview.tables.map((t) => t.table.name)).not.toContain('pv_reviews')
      expect(await state()).toBe(was)
    })

    it('stops at a statement that fails and keeps nothing of those before it', async () => {
      const was = await state()
      const result = await preview([
        'alter table pv_books add extra int',
        'alter table pv_missing add x int',
        'create table pv_other (id int)'
      ])
      expect(result).toMatchObject({ failed: { statement: 1 } })
      expect(await state()).toBe(was)
    })

    it('reports a script that changes rows only as changing no table', async () => {
      const was = await state()
      const result = await preview("insert into pv_authors values (3, 'Cy')")
      expect(result).toMatchObject({ ran: 1, preview: { before: [], after: [] } })
      expect(await state()).toBe(was)
    })

    it('gives up waiting for a lock another session holds', async () => {
      const other = await connect()
      try {
        await other.query(type === 'postgres' ? 'begin' : 'begin transaction')
        await other.query('alter table pv_books add held int')
        const started = Date.now()
        // On SQL Server even reading the catalog waits for that table, so the preview fails
        // before its first statement; on Postgres the statement is what waits.
        const result = await preview('alter table pv_books add wanted int').catch((err: Error) => ({
          failed: { statement: 0, message: err.message }
        }))
        expect(result).toMatchObject({ failed: { statement: 0 } })
        expect('failed' in result && result.failed.message).toMatch(/lock/i)
        expect(Date.now() - started).toBeLessThan(10_000)
      } finally {
        await other.query('rollback')
        await other.disconnect()
      }
    }, 20_000)

    it('stops when cancelled, and keeps nothing', async () => {
      const was = await state()
      const client = await connect()
      const job: PreviewJob = { cancelled: false }
      const timer = setTimeout(() => {
        job.cancelled = true
        void client.cancel()
      }, 500)
      try {
        const started = Date.now()
        const result = await previewScript(
          client,
          type,
          ['alter table pv_books add extra int', SLEEP[type], 'create table pv_other (id int)'],
          job
        )
        expect(result).toEqual({ cancelled: true })
        expect(Date.now() - started).toBeLessThan(10_000)
      } finally {
        clearTimeout(timer)
        await client.disconnect()
      }
      expect(await state()).toBe(was)
    }, 30_000)

    if (type === 'postgres') {
      it('leaves out the script’s own BEGIN and COMMIT', async () => {
        const was = await state()
        const result = await preview(
          'BEGIN; alter table pv_books add column pages integer; COMMIT;'
        )
        expect(result).toMatchObject({ ran: 1, left: 2 })
        expect(await state()).toBe(was)
      })

      it('refuses a COMMIT behind a comment that ends at a carriage return', async () => {
        const was = await state()
        // To Postgres the comment ends at the carriage return, and COMMIT is a statement.
        await expect(
          preview(['alter table pv_books add column kept integer', '-- note\rcommit'])
        ).rejects.toThrow(/commits/)
        expect(await state()).toBe(was)
      })

      it('keeps nothing when a block or a procedure commits', async () => {
        const was = await state()
        const hidden = async (sql: string): Promise<void> => {
          const result = await preview([
            'alter table pv_books add column kept integer',
            sql,
            'create table pv_other (id int)'
          ])
          expect(result).toMatchObject({ failed: { statement: 1 } })
          expect('failed' in result && result.failed.message).toMatch(/can’t run a COMMIT/)
          expect(await state()).toBe(was)
          expect((await admin.listTables()).map((t) => t.name)).not.toContain('pv_other')
        }
        // Each starts with a word the check of the text lets through.
        await hidden('do $$ begin commit; end $$')
        await hidden("do $$ begin execute 'rollback'; end $$")
        await admin.query(
          'create or replace procedure pv_commits() language plpgsql as $$ begin commit; end $$'
        )
        try {
          await hidden('call pv_commits()')
        } finally {
          await admin.query('drop procedure pv_commits')
        }
      })

      it('runs a script’s savepoints, and a body quoted with the preview’s own tags', async () => {
        const was = await state()
        const result = await preview([
          'alter table pv_books add column pages integer',
          'SAVEPOINT a -- before the risky part',
          'alter table pv_books add column gone integer',
          'rollback to a',
          'release savepoint a',
          "create function pv_note() returns text language sql as $susun_sql$ select 'it''s' $susun_sql$",
          'alter table pv_books add column note text default pv_note()'
        ])
        if (!('preview' in result)) throw new Error(JSON.stringify(result))
        expect(result.ran).toBe(7)
        const books = diffSchema(result.preview.before, result.preview.after)[0]
        expect(books.columns.filter((c) => c.status === 'added').map((c) => c.name)).toEqual([
          'pages',
          'note'
        ])
        expect(await state()).toBe(was)
        const { rows } = await admin.query("select to_regproc('pv_note')")
        expect(rows[0][0]).toBeNull()
      })
    } else {
      const keepsNothing = async (
        batches: string[],
        failed: number,
        why: RegExp
      ): Promise<void> => {
        const was = await state()
        const result = await preview(batches)
        expect(result).toMatchObject({ failed: { statement: failed } })
        expect('failed' in result && result.failed.message).toMatch(why)
        expect(await state()).toBe(was)
        expect((await admin.listTables()).map((t) => t.name)).not.toContain('pv_other')
      }

      it('runs the script’s own transaction, begun and committed in batches of their own', async () => {
        const was = await state()
        const result = await preview(
          'set xact_abort on;\nGO\nbegin transaction;\nGO\nalter table pv_books add pages int;\nGO\ncommit;\nGO\nset xact_abort off;'
        )
        expect(result).toMatchObject({ ran: 5 })
        expect('preview' in result && result.preview.after.map((t) => t.table.name)).toEqual([
          'pv_books'
        ])
        expect(await state()).toBe(was)
      })

      it('runs a batch that begins, commits and handles its own errors', async () => {
        const was = await state()
        const result = await preview(
          'begin try begin transaction alter table pv_books add pages int commit end try\n' +
            'begin catch if @@trancount > 0 rollback; throw end catch'
        )
        expect(result).toMatchObject({ ran: 1 })
        expect('preview' in result && result.preview.after.map((t) => t.table.name)).toEqual([
          'pv_books'
        ])
        expect(await state()).toBe(was)
      })

      it('sends a batch as it is, whatever its quotes, backslashes and length', async () => {
        const was = await state()
        // In a string constant a backslash before a line break would join the lines, and the
        // second statement would become part of the comment.
        const result = await preview(
          `alter table pv_books add pages int -- 'C:\\temp\\\nalter table pv_books add [it's] int /* ${'x'.repeat(9000)} */`
        )
        if (!('preview' in result)) throw new Error(JSON.stringify(result))
        const added = diffSchema(result.preview.before, result.preview.after)[0].columns
        expect(added.filter((c) => c.status === 'added').map((c) => c.name)).toEqual([
          'pages',
          "it's"
        ])
        expect(await state()).toBe(was)
      })

      it('reports a batch that fails under XACT_ABORT as a failure', async () => {
        const was = await state()
        const result = await preview(
          'alter table pv_books add pages int\nGO\nset xact_abort on\nalter table pv_missing add x int'
        )
        expect(result).toMatchObject({ failed: { statement: 1 } })
        expect(await state()).toBe(was)
      })

      it('keeps nothing when dynamic SQL commits what the script didn’t begin', async () => {
        await keepsNothing(
          ['alter table pv_books add kept int', "exec('commit')", 'create table pv_other (id int)'],
          1,
          /COMMIT needs its BEGIN/
        )
      })

      it('keeps nothing when a loop commits every transaction there is', async () => {
        // By the text, one BEGIN and one COMMIT. Run for real, the loop would commit the
        // preview's transaction however deep it was, and the last batch would run outside it.
        await keepsNothing(
          [
            'begin transaction',
            'alter table pv_books add kept int',
            'while @@trancount > 0 commit\ncreate table pv_other (id int)',
            'create table pv_other (id int)'
          ],
          2,
          /Nothing was kept/
        )
        await keepsNothing(
          [
            'alter table pv_books add kept int',
            "exec sp_executesql N'while @@trancount > 0 commit'; create table pv_other (id int)"
          ],
          1,
          /Nothing was kept/
        )
      })

      it('keeps nothing when a branch not taken hides a COMMIT', async () => {
        await keepsNothing(
          [
            'alter table pv_books add kept int',
            'begin transaction\nif 1 = 0 begin transaction\ncommit\ncommit',
            'create table pv_other (id int)'
          ],
          1,
          /Nothing was kept/
        )
      })

      it('keeps nothing when dynamic SQL or a procedure rolls back', async () => {
        await keepsNothing(
          ['alter table pv_books add gone int', "exec('rollback'); create table pv_other (id int)"],
          1,
          /can’t run a ROLLBACK/
        )
        await admin.query(
          'create or alter procedure pv_undo as begin try select 1 / 0 end try begin catch rollback end catch'
        )
        try {
          await keepsNothing(
            ['alter table pv_books add gone int', 'exec pv_undo\ncreate table pv_other (id int)'],
            1,
            /can’t run a ROLLBACK/
          )
        } finally {
          await admin.query('drop procedure pv_undo')
        }
      })

      it('keeps nothing of a batch that leaves a transaction open, or returns rows', async () => {
        await keepsNothing(
          [
            'begin transaction\nalter table pv_books add kept int',
            'create table pv_other (id int)'
          ],
          0,
          /BEGIN TRANSACTION needs its COMMIT/
        )
        await keepsNothing(
          ['alter table pv_books add kept int\nselect id, name from pv_authors'],
          0,
          /returns rows/
        )
      })

      it('previews a script that makes a procedure whose body rolls back', async () => {
        const was = await state()
        const result = await preview(
          'alter table pv_books add pages int\nGO\ncreate procedure pv_proc as begin try select 1 end try begin catch rollback; throw end catch'
        )
        expect(result).toMatchObject({ ran: 2 })
        expect(await state()).toBe(was)
        const { rows } = await admin.query("select object_id('pv_proc')")
        expect(rows[0][0]).toBeNull()
      })
    }
  })
}

describe.skipIf(TARGETS.length > 0)('a script’s preview on real servers', () => {
  it.skip('needs SUSUN_TEST_POSTGRES or SUSUN_TEST_MSSQL', () => {})
})
