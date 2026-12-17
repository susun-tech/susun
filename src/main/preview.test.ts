import { describe, expect, it } from 'vitest'
import type { DbType, QueryResult } from '@shared/types'
import type { DbClient } from './db/client'
import { previewScript, type PreviewJob } from './preview'

// The order of what a preview sends, and how it ends, with a client that only records. What it
// reads of real tables is tried by preview.conformance.test.ts and e2e/preview.spec.ts.

const result = (rows: unknown[][] = []): QueryResult => ({
  columns: [],
  rows,
  rowCount: rows.length,
  durationMs: 0
})

// A client with one table, `widgets`, that answers `query` through `answer` (nothing by default).
function fake(answer: (sql: string) => QueryResult | Error | undefined = () => undefined): {
  client: DbClient
  sent: string[]
} {
  const sent: string[] = []
  let begun = false
  const client: DbClient = {
    connect: async () => {},
    disconnect: async () => {},
    listTables: async () => [{ name: 'widgets', type: 'table' }],
    listColumns: async () => [],
    listColumnsOf: async (tables) => tables.map(() => []),
    listForeignKeys: async () => [],
    query: async (statement, params = []) => {
      // A parameter (SQL Server's batch, run through INSERT ... EXEC) is shown after the SQL.
      const sql = params.length ? `${statement} <- ${String(params[0])}` : statement
      sent.push(sql)
      const answered = answer(sql)
      if (answered instanceof Error) throw answered
      // As SQLite, which the preview asks this way whether its transaction is still open.
      if (sql === 'begin' && !answered) {
        if (begun) throw new Error('cannot start a transaction within a transaction')
        begun = true
      }
      // Postgres's mark of the preview's transaction, there unless a test says otherwise.
      return answered ?? result(sql.startsWith('select current_setting') ? [['1']] : [])
    },
    cancel: async () => {},
    onLost: () => {}
  }
  return { client, sent }
}

const job = (): PreviewJob => ({ cancelled: false })

// A statement as a preview sends it to Postgres: the EXECUTE of a DO block.
const pg = (sql: string): string =>
  `do $susun_do$ begin execute $susun_sql$${sql}$susun_sql$; end $susun_do$`

const run = (
  type: DbType,
  statements: string[],
  answer?: (sql: string) => QueryResult | Error | undefined,
  state = job()
): Promise<{ result: Awaited<ReturnType<typeof previewScript>>; sent: string[] }> => {
  const { client, sent } = fake(answer)
  return previewScript(client, type, statements, state).then((result) => ({ result, sent }))
}

describe('previewScript', () => {
  it('runs the statements in a transaction with a lock timeout, then rolls back', async () => {
    const { result, sent } = await run('postgres', ['BEGIN', 'select 1', 'select 2', 'COMMIT'])
    const mark = "select current_setting('susun.preview', true)"
    expect(sent).toEqual([
      'begin',
      'set local lock_timeout = 3000',
      "set local susun.preview = '1'",
      pg('select 1'),
      mark,
      pg('select 2'),
      mark,
      'rollback'
    ])
    expect(result).toMatchObject({ ran: 2, left: 2, preview: { before: [], after: [] } })
  })

  it('sends Postgres a statement untouched, between tags it doesn’t hold', async () => {
    const body = "create function f() returns text as $susun_sql$ select 'it''s' $susun_sql$"
    const { sent } = await run('postgres', [body, 'select $susun_do1$ x $susun_do1$'])
    expect(sent).toContain(
      `do $susun_do$ begin execute $susun_sql1$${body}$susun_sql1$; end $susun_do$`
    )
    expect(sent).toContain(
      'do $susun_do2$ begin execute $susun_sql$select $susun_do1$ x $susun_do1$$susun_sql$; end $susun_do2$'
    )
  })

  it('sends Postgres its own wording of a plain savepoint, not the script’s', async () => {
    const { sent } = await run('postgres', [
      'SAVEPOINT a -- before the risky part',
      'alter table t add c int',
      'Rollback Transaction To a;',
      'release a'
    ])
    expect(sent.filter((sql) => !sql.startsWith('select current_setting')).slice(3)).toEqual([
      'savepoint a',
      pg('alter table t add c int'),
      'rollback to savepoint a',
      'release savepoint a',
      'rollback'
    ])
  })

  it('says what Postgres’s refusal means for a preview', async () => {
    const refused = Object.assign(new Error('invalid transaction termination'), { code: '2D000' })
    const { result } = await run('postgres', ['call p()'], (sql) =>
      sql === pg('call p()') ? refused : undefined
    )
    expect(result).toEqual({
      failed: {
        statement: 0,
        message:
          'invalid transaction termination. A preview can’t run a COMMIT or ROLLBACK, which would end its transaction.'
      }
    })
    // Another unsupported feature is left as the database put it.
    const other = Object.assign(new Error('cannot do that'), { code: '0A000' })
    const { result: plain } = await run('postgres', ['select 1'], (sql) =>
      sql === pg('select 1') ? other : undefined
    )
    expect(plain).toEqual({ failed: { statement: 0, message: 'cannot do that' } })
  })

  it('stops if Postgres’s transaction is found to have ended', async () => {
    await expect(
      run('postgres', ['select 1', 'select 2'], (sql) =>
        sql.startsWith('select current_setting') ? result([['']]) : undefined
      )
    ).rejects.toThrow(/may now be permanent/)
  })

  it('stops at a statement the database refuses, says which, and rolls back', async () => {
    const { result, sent } = await run(
      'postgres',
      ['begin', 'select 1', 'boom', 'select 3'],
      (sql) => (sql === pg('boom') ? new Error('syntax error at or near "boom"') : undefined)
    )
    expect(result).toEqual({
      failed: { statement: 2, message: 'syntax error at or near "boom"' }
    })
    expect(sent.slice(-2)).toEqual([pg('boom'), 'rollback'])
  })

  it('stops when cancelled, and rolls back', async () => {
    const state = job()
    const { result, sent } = await run(
      'postgres',
      ['select 1', 'select 2'],
      (sql) => {
        if (sql === pg('select 1')) {
          state.cancelled = true
          return new Error('canceling statement due to user request')
        }
        return undefined
      },
      state
    )
    expect(result).toEqual({ cancelled: true })
    expect(sent).not.toContain(pg('select 2'))
    expect(sent.at(-1)).toBe('rollback')
  })

  it('turns SQLite’s foreign keys off before the transaction when the script does', async () => {
    const { sent } = await run('sqlite', ['PRAGMA foreign_keys=OFF', 'begin', 'select 1', 'commit'])
    // Each statement is followed by the question whether the transaction is still open.
    expect(sent).toEqual([
      'pragma foreign_keys = off',
      'begin',
      'PRAGMA foreign_keys=OFF',
      'begin',
      'select 1',
      'begin',
      'rollback'
    ])
  })

  it('stops if SQLite lets it begin again, since its transaction must have ended', async () => {
    const state = fake((sql) => (sql === 'begin' ? result() : undefined))
    await expect(
      previewScript(state.client, 'sqlite', ['select 1', 'select 2'], job())
    ).rejects.toThrow(/may now be permanent/)
    expect(state.sent).not.toContain('select 2')
    expect(state.sent.at(-1)).toBe('rollback')
  })

  it('refuses MySQL before sending anything', async () => {
    const { client, sent } = fake()
    await expect(previewScript(client, 'mysql', ['select 1'], job())).rejects.toThrow(
      /MySQL commits/
    )
    expect(sent).toEqual([])
  })

  describe('on SQL Server', () => {
    const RUN = 'insert #susun_preview exec(@p1) <- '
    const trancount = (open: number, marker: number | null) => (sql: string) =>
      sql === 'select @@trancount'
        ? result([[open]])
        : sql.startsWith('select object_id')
          ? result([[marker]])
          : undefined

    it('runs each batch through INSERT ... EXEC, as a parameter, and checks after it', async () => {
      const batch = "select 'it''s'\\\nfrom t"
      const { result: preview, sent } = await run('mssql', [batch], trancount(1, 5))
      expect(sent).toEqual([
        'set lock_timeout 3000',
        'begin transaction',
        'create table #susun_preview (x int)',
        RUN + batch,
        'select @@trancount',
        'rollback'
      ])
      expect(preview).toMatchObject({ ran: 1 })
    })

    it('sends its own BEGIN and COMMIT for the script’s, never the script’s text', async () => {
      let open = 1
      const { sent } = await run(
        'mssql',
        ['BEGIN TRAN -- start', 'alter table t add c int', 'Commit Transaction;'],
        (sql) => {
          if (sql === 'begin transaction' && open > 0) open++
          if (sql === 'commit') open--
          return trancount(open, 5)(sql)
        }
      )
      expect(sent.slice(3)).toEqual([
        'begin transaction',
        'select @@trancount',
        RUN + 'alter table t add c int',
        'select @@trancount',
        // Asked before the COMMIT: only a transaction the script began is committed.
        'select @@trancount',
        'commit',
        'select @@trancount',
        'rollback'
      ])
    })

    it('doesn’t commit when the script has no transaction of its own open', async () => {
      // The text says it has one; the database says not.
      const { result: preview, sent } = await run(
        'mssql',
        ['begin transaction', 'commit'],
        trancount(1, 5)
      )
      expect(preview).toMatchObject({ failed: { statement: 1 } })
      expect(sent).not.toContain('commit')
      expect(sent.at(-1)).toBe('rollback')
    })

    it('says what SQL Server’s refusal means for a preview', async () => {
      const refused = Object.assign(new Error('Cannot use the ROLLBACK statement.'), {
        number: 3915
      })
      let open = 1
      const { result: preview } = await run('mssql', ["exec('rollback')", 'select 2'], (sql) => {
        if (sql.startsWith(RUN)) {
          open = 0
          return refused
        }
        return trancount(open, null)(sql)
      })
      expect(preview).toEqual({
        failed: {
          statement: 0,
          message: expect.stringMatching(/^Cannot use the ROLLBACK statement\. A preview can’t run/)
        }
      })
    })

    it('says so if the transaction is found ended all the same', async () => {
      await expect(run('mssql', ['exec p', 'select 2'], trancount(0, null))).rejects.toThrow(
        /may now be permanent/
      )
      await expect(run('mssql', ['exec p'], trancount(0, 5))).rejects.toThrow(
        /may now be permanent/
      )
    })

    it('reports a batch that failed and rolled everything back as a failure', async () => {
      // As under XACT_ABORT: once the batch fails, no transaction is open and the marker is gone.
      let open = 1
      const { result: preview } = await run('mssql', ['set xact_abort on', 'boom'], (sql) => {
        if (sql === RUN + 'boom') {
          open = 0
          return new Error('Invalid object name')
        }
        return trancount(open, null)(sql)
      })
      expect(preview).toEqual({ failed: { statement: 1, message: 'Invalid object name' } })
    })
  })
})
