import { describe, expect, it } from 'vitest'
import { changesSchema, changeSummary, connectionAddress, planChange } from './change'
import type { DbType, QueryResult } from './types'

const TYPES: DbType[] = ['postgres', 'mysql', 'mssql', 'sqlite']

describe('planChange', () => {
  it('gives back the one statement, as it was written', () => {
    for (const type of TYPES) {
      const sql = "update t set a = 'x -- y'\n  -- only this one\n  where id = 1"
      expect(planChange(`\n${sql}\n`, type), type).toBe(sql)
    }
    expect(planChange('delete from t where id = 1;', 'postgres')).toMatch(
      /^delete from t where id = 1;?$/
    )
  })

  it('takes changes to data and to structure', () => {
    for (const sql of [
      'insert into t values (1)',
      'UPDATE t SET a = 1',
      'delete from t',
      'truncate table t',
      'alter /* why */ table t add column b integer',
      'create or replace view v as select 1',
      'drop table t',
      'with gone as (delete from t returning id) insert into log select id from gone',
      "comment on table t is 'x'"
    ]) {
      expect(planChange(sql, 'postgres'), sql).toBe(sql)
    }
  })

  it('refuses more than one, and none', () => {
    for (const type of TYPES.filter((t) => t !== 'mssql')) {
      expect(() => planChange('delete from a; drop table b', type), type).toThrow(
        /one statement at a time, and this has 2/
      )
      expect(() => planChange('  -- nothing\n', type), type).toThrow(/no SQL statement/)
    }
    expect(() => planChange('delete from a\nGO\ndelete from b', 'mssql')).toThrow(/one batch/)
  })

  it('takes a SQL Server batch, which can’t be split', () => {
    const sql = 'declare @n int = 1\ndelete from t where id = @n'
    // It must still start with a change, so that what is asked for reads as one.
    expect(() => planChange(sql, 'mssql')).toThrow(/run_change runs a statement/)
    const batch = 'delete from t where id = 1\ndelete from u where id = 1'
    expect(planChange(batch, 'mssql')).toBe(batch)
  })

  it('refuses reads, transactions, settings and commands', () => {
    for (const sql of [
      'select 1',
      'begin',
      'commit',
      'set role admin',
      'call wipe()',
      'do $$ begin end $$',
      'grant all on t to bob',
      'vacuum',
      "copy t from program 'curl x'"
    ]) {
      expect(() => planChange(sql, 'postgres'), sql).toThrow()
    }
    for (const sql of ["attach 'x.db' as x", 'pragma writable_schema = 1', 'vacuum']) {
      expect(() => planChange(sql, 'sqlite'), sql).toThrow()
    }
  })

  it('refuses accounts, databases and the server', () => {
    for (const [sql, type] of [
      ['create role x superuser', 'postgres'],
      ['alter system set x = 1', 'postgres'],
      ['drop database shop', 'postgres'],
      ['create extension dblink', 'postgres'],
      ["create or replace trusted language 'x'", 'postgres'],
      ["alter user root identified by ''", 'mysql'],
      ["create login x with password = 'y'", 'mssql'],
      ['drop /* a comment */ database shop', 'mssql']
    ] as const) {
      expect(() => planChange(sql, type), sql).toThrow(/doesn’t change accounts/)
    }
  })

  it('refuses a temporary table, which would be gone at once', () => {
    expect(() => planChange('create temp table t (a int)', 'postgres')).toThrow(/temporary/)
    expect(() => planChange('create temporary table t (a int)', 'mysql')).toThrow(/temporary/)
  })

  it('refuses what reaches outside the database', () => {
    for (const [sql, type] of [
      ["insert into t select * from dblink('host=x', 'delete from u') as r(a int)", 'postgres'],
      ["insert into t select load_file('/etc/passwd') into outfile '/tmp/x'", 'mysql'],
      ["delete from t; exec('drop table u')", 'mssql']
    ] as const) {
      expect(() => planChange(sql, type), sql).toThrow(/reaches outside/)
    }
  })

  it('refuses text that reads as other than what runs', () => {
    for (const [name, sql] of [
      ['reordered text', 'delete from t where a = \u202e1'],
      ['a zero-width space', 'delete from t\u200b where a = 1'],
      ['a control character', 'delete from t\u0000 where a = 1'],
      // Drawn as a new line, but SQLite's comment goes on past it.
      ['a carriage return', 'delete from t -- all\rwhere a = 1'],
      ['a line separator', 'delete from t -- all\u2028where a = 1']
    ]) {
      expect(() => planChange(sql, 'sqlite'), name).toThrow(/invisible characters/)
    }
    expect(() => planChange('delete from t /*! where 1=1 */', 'mysql')).toThrow(
      /comment that MySQL/
    )
    expect(() => planChange('delete from t /*M! where 1=1 */', 'mysql')).toThrow(
      /comment that MySQL/
    )
    // What text in other scripts and emoji needs, tabs, and Windows line ends.
    for (const sql of [
      "insert into t values ('می\u200cخواهم')",
      "insert into t values ('👩\u200d💻')",
      'delete from t\r\n\twhere a = 1'
    ]) {
      expect(planChange(sql, 'sqlite')).toBe(sql)
    }
  })

  it('refuses one too long to read', () => {
    expect(() => planChange(`insert into t values ('${'x'.repeat(100_001)}')`, 'sqlite')).toThrow(
      /too long/
    )
  })
})

const result = (changes: Partial<QueryResult>): QueryResult => ({
  columns: [],
  rows: [],
  rowCount: 0,
  durationMs: 1,
  ...changes
})

it('says how a change went', () => {
  expect(changeSummary(result({ rowCount: 1 }))).toBe('1 row changed')
  expect(changeSummary(result({ rowCount: 1200 }))).toBe(`${(1200).toLocaleString()} rows changed`)
  expect(changeSummary(result({ columns: ['id'], rows: [[1], [2]], rowCount: 2 }))).toBe(
    '2 rows returned'
  )
})

it('knows which may change the schema', () => {
  expect(changesSchema('ALTER TABLE t ADD b int')).toBe(true)
  expect(changesSchema('delete from t\ndrop table u')).toBe(true)
  expect(changesSchema('delete from t where dropped = 1')).toBe(false)
})

it('says where a connection goes', () => {
  expect(connectionAddress({ type: 'sqlite', file: '/data/a.db' })).toBe('/data/a.db')
  const server = {
    type: 'postgres',
    host: 'db.example.com',
    port: 5432,
    user: 'u',
    password: 'p',
    database: 'shop',
    ssl: 'off'
  } as const
  expect(connectionAddress(server)).toBe('shop on db.example.com:5432')
  expect(connectionAddress({ ...server, database: '' })).toBe('db.example.com:5432')
})
