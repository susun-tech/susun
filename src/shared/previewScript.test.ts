import { describe, expect, it } from 'vitest'
import { MYSQL_REFUSAL, namesIn, planPreview } from './previewScript'

const sent = (type: 'postgres' | 'sqlite' | 'mssql', statements: string[]): string[] =>
  planPreview(type, statements).run.map((s) => s.sql)

describe('planPreview', () => {
  it('refuses MySQL, where a change to a table can’t be undone', () => {
    expect(() => planPreview('mysql', ['alter table t add c int'])).toThrow(MYSQL_REFUSAL)
  })

  it('leaves out the script’s own BEGIN and COMMIT, keeping each statement’s place', () => {
    const plan = planPreview('postgres', [
      '-- a migration\nBEGIN',
      'alter table t add c int',
      'start transaction',
      'create table u (id int)',
      'commit',
      'COMMIT'
    ])
    expect(plan.run).toEqual([
      { sql: 'alter table t add c int', statement: 1 },
      { sql: 'create table u (id int)', statement: 3 }
    ])
    expect(plan.left).toBe(4)
  })

  it('refuses a COMMIT the script has no BEGIN for', () => {
    expect(() => planPreview('postgres', ['alter table t add c int', 'commit'])).toThrow(/commits/)
    expect(() => planPreview('sqlite', ['begin', 'end', 'end'])).toThrow(/commits/)
  })

  it('refuses a ROLLBACK, but not one to a savepoint', () => {
    expect(() => planPreview('postgres', ['begin', 'rollback'])).toThrow(/ROLLBACK/)
    expect(() => planPreview('postgres', ['abort'])).toThrow(/ROLLBACK/)
    expect(
      sent('postgres', ['savepoint a', 'rollback to savepoint a', 'ROLLBACK TO a'])
    ).toHaveLength(3)
  })

  it('reads comments as the database does, so none can hide what ends the transaction', () => {
    // A comment that only looks like TO SAVEPOINT.
    expect(() => planPreview('postgres', ['rollback /* to */'])).toThrow(/ROLLBACK/)
    expect(() => planPreview('sqlite', ['rollback -- to a\n'])).toThrow(/ROLLBACK/)
    expect(
      sent('postgres', ['ROLLBACK /* x */ WORK TO SAVEPOINT a', 'rollback transaction to a'])
    ).toHaveLength(2)
    // Postgres nests block comments, so this is a COMMIT there; to SQLite it is no statement.
    expect(() => planPreview('postgres', ['/* /* */ */ commit'])).toThrow(/commits/)
    expect(() => planPreview('postgres', ['/* /* */ */ rollback'])).toThrow(/ROLLBACK/)
    expect(sent('sqlite', ['/* /* */ select 1'])).toHaveLength(1)
    expect(() => planPreview('sqlite', ['/* /* */ rollback'])).toThrow(/ROLLBACK/)
    // Postgres ends a line comment at a carriage return too; SQLite only at a line feed.
    expect(() => planPreview('postgres', ['-- note\rcommit'])).toThrow(/commits/)
    expect(() => planPreview('postgres', ['-- note\r\nrollback'])).toThrow(/ROLLBACK/)
    expect(() => planPreview('postgres', ['/* a */ -- b\rabort'])).toThrow(/ROLLBACK/)
    expect(sent('sqlite', ['-- note\rcommit'])).toHaveLength(1)
    expect(() => planPreview('sqlite', ['-- note\ncommit'])).toThrow(/commits/)
  })

  it('marks a plain Postgres savepoint, to be sent in the preview’s own words', () => {
    const own = (sql: string): string | undefined => planPreview('postgres', [sql]).run[0].own
    expect(own('savepoint a')).toBe('savepoint a')
    expect(own('  SAVEPOINT My_Point$1 ; -- here')).toBe('savepoint My_Point$1')
    expect(own('-- undo\r\nRollback Work To Savepoint a')).toBe('rollback to savepoint a')
    expect(own('rollback to a')).toBe('rollback to savepoint a')
    expect(own('release a')).toBe('release savepoint a')
    expect(own('RELEASE SAVEPOINT a;')).toBe('release savepoint a')
    // Anything more is left for the database to run guarded, and refuse.
    for (const sql of [
      'savepoint "a"',
      'savepoint a /* */',
      'savepoint a; commit',
      'savepoint a b',
      'release savepoint',
      'rollback to savepoint',
      'rollback /* x */ to a',
      'savepoint -- a\rb\ncommit',
      'alter table t add c int'
    ]) {
      expect(own(sql)).toBeUndefined()
    }
    // Only Postgres: SQLite runs a savepoint as written.
    expect(planPreview('sqlite', ['savepoint a']).run[0].own).toBeUndefined()
  })

  it('refuses a NUL, where the database would stop reading', () => {
    // To SQLite and Postgres this is a plain ROLLBACK; read to its end, a ROLLBACK TO.
    for (const type of ['sqlite', 'postgres', 'mssql'] as const) {
      expect(() => planPreview(type, ['select 1', 'ROLLBACK --\0\n TO sp'])).toThrow(/NUL/)
    }
  })

  it('runs only the SQLite PRAGMAs a change to a table uses', () => {
    expect(
      sent('sqlite', [
        'pragma foreign_keys = on',
        'PRAGMA foreign_key_check',
        'pragma legacy_alter_table = on',
        'pragma user_version = 7',
        "pragma table_info('t')"
      ])
    ).toHaveLength(5)
    // With no journal on disk, a preview that is cancelled would keep what it had written.
    expect(() => planPreview('sqlite', ['PRAGMA journal_mode = memory'])).toThrow(/PRAGMA/)
    expect(() => planPreview('sqlite', ['/* quiet */ pragma main.journal_mode=off'])).toThrow(
      /PRAGMA/
    )
    expect(() => planPreview('sqlite', ['pragma synchronous = off'])).toThrow(/PRAGMA/)
    expect(() => planPreview('sqlite', ['pragma'])).toThrow(/PRAGMA/)
  })

  it('refuses two-phase transactions', () => {
    expect(() => planPreview('postgres', ["prepare transaction 'x'"])).toThrow(/two-phase/)
    expect(() => planPreview('postgres', ["commit prepared 'x'"])).toThrow(/two-phase/)
    expect(sent('postgres', ['prepare q as select 1'])).toHaveLength(1)
  })

  it('notes SQLite’s foreign keys turned off before the script’s transaction', () => {
    const rebuild = ['PRAGMA foreign_keys = OFF', 'begin', 'drop table t', 'commit']
    expect(planPreview('sqlite', rebuild)).toMatchObject({ foreignKeysOff: true, left: 2 })
    expect(
      planPreview('sqlite', ['begin', 'pragma foreign_keys=off', 'commit']).foreignKeysOff
    ).toBe(false)
    expect(planPreview('postgres', ['pragma foreign_keys = off']).foreignKeysOff).toBe(false)
  })

  describe('on SQL Server', () => {
    const kinds = (batches: string[]): (string | undefined)[] =>
      planPreview('mssql', batches).run.map((s) => s.kind)

    it('sends every batch, marking those that are only BEGIN TRANSACTION or COMMIT', () => {
      const batches = [
        'set xact_abort on;',
        'begin transaction;',
        'alter table t add c int;',
        'commit;',
        'set xact_abort off;'
      ]
      expect(sent('mssql', batches)).toEqual(batches)
      expect(kinds(batches)).toEqual([undefined, 'begin', undefined, 'commit', undefined])
      expect(kinds(['-- start\nBEGIN TRAN', '  Commit Work ; -- done'])).toEqual([
        'begin',
        'commit'
      ])
      expect(kinds(['begin transaction', 'COMMIT TRANSACTION\r\n'])).toEqual(['begin', 'commit'])
    })

    it('marks nothing that has more in it: the database decides those', () => {
      for (const batch of [
        'begin tran\nalter table t add c int\ncommit tran',
        'if 1 = 1 begin select 1 end',
        'begin',
        'begin transaction rollback',
        'begin tran t1',
        'begin try begin tran commit end try begin catch rollback end catch',
        // A comment can't make a batch look like only a COMMIT, however the server reads it.
        'commit -- then\rrollback create table kept (i int)',
        'commit /* */',
        'commit /*/ rollback /*/',
        "commit 'x'",
        'commit [x]',
        'commit commit',
        'while @@trancount > 0 commit',
        "exec('commit')"
      ]) {
        expect(kinds(['begin transaction', batch])).toEqual(['begin', undefined])
      }
    })

    it('refuses a batch that is only a COMMIT the script has no BEGIN for', () => {
      expect(() => planPreview('mssql', ['alter table t add c int', 'commit'])).toThrow(/commits/)
      expect(() => planPreview('mssql', ['begin tran', 'commit', 'COMMIT;'])).toThrow(/commits/)
      // A BEGIN inside another batch isn't counted: that batch must commit it itself.
      expect(() => planPreview('mssql', ['select 1 begin tran', 'commit'])).toThrow(/commits/)
    })

    it('refuses USE, but not a hint or a name that says use', () => {
      expect(() => planPreview('mssql', ['use other'])).toThrow(/USE/)
      expect(() => planPreview('mssql', ['select 1\nUSE [other]\ncreate table t (i int)'])).toThrow(
        /USE/
      )
      expect(
        sent('mssql', [
          "select * from t option (use hint ('FORCE_ORDER'))",
          "select * from t option (recompile, use plan N'<x/>')",
          "declare @use int = 1 select [use], 'use it' from t -- use later\n/* use */"
        ])
      ).toHaveLength(3)
    })
  })
})

describe('namesIn', () => {
  it('finds words and quoted names, in lower case', () => {
    const names = namesIn(
      'ALTER TABLE Orders ADD x int; drop table "Order Items", `my tbl`, [dbo].[Line Items]'
    )
    for (const name of ['orders', 'order items', 'my tbl', 'dbo', 'line items']) {
      expect(names.has(name)).toBe(true)
    }
    expect(names.has('customers')).toBe(false)
  })
})
