import { describe, expect, it } from 'vitest'
import { outcome, rowsDone } from './rowsDone'
import type { DbType, QueryResult } from './types'

const result = (changes: Partial<QueryResult> = {}): QueryResult => ({
  columns: [],
  rows: [],
  rowCount: 0,
  durationMs: 1,
  ...changes
})
const rows = (n: number, changes: Partial<QueryResult> = {}): QueryResult =>
  result({
    columns: ['id'],
    rows: Array.from({ length: n }, (_, i) => [i]),
    rowCount: n,
    ...changes
  })

describe('rowsDone', () => {
  const done = (sql: string, type: DbType = 'postgres', given = rows(1)): string | undefined =>
    rowsDone(sql, type, given)

  it('goes by the statement’s first word', () => {
    expect(done('DELETE FROM t WHERE id = 1 RETURNING id')).toBe('deleted')
    expect(done('insert into t values (1) returning id')).toBe('added')
    expect(done('/* why */ -- and\n update t set a = 1 returning id')).toBe('updated')
    expect(done('delete from t', 'sqlite', result({ rowCount: 1 }))).toBe('deleted')
    expect(done('# why\nupdate t set a = 1', 'mysql', result({ rowCount: 1 }))).toBe('updated')
  })

  it('says nothing of a query, or of a statement that isn’t about rows', () => {
    expect(done('select * from t')).toBeUndefined()
    expect(done('explain delete from t')).toBeUndefined()
    expect(done('create table t (id int)', 'postgres', result())).toBeUndefined()
  })

  it('doesn’t choose when rows may have been added or updated', () => {
    expect(done('insert into t values (1) on conflict (id) do update set a = 1')).toBe('changed')
    expect(done('insert into t values (1) on conflict do nothing')).toBe('added')
    expect(done('insert into t values (1) on duplicate key update a = 1', 'mysql')).toBe('changed')
    expect(done('insert or replace into t values (1)', 'sqlite')).toBe('changed')
    expect(done('insert or ignore into t values (1)', 'sqlite')).toBe('added')
    expect(done('replace into t values (1)', 'mysql')).toBe('changed')
    expect(done('merge into t using s on true when matched then delete')).toBe('changed')
  })

  it('reads past a WITH’s subqueries', () => {
    expect(done('with old as (select id from a) delete from t using old')).toBe('deleted')
    expect(done('with gone as (delete from t returning *) select * from gone')).toBeUndefined()
    expect(
      done("with a as (select ')' as x), b as (select 1 -- delete (\n) update t set a = 1")
    ).toBe('updated')
    expect(done('with delete as (select 1) select * from delete')).toBeUndefined()
    expect(
      done(
        'with s as (select 1) insert into t select * from s on conflict (id) do update set a = 1'
      )
    ).toBe('changed')
    expect(done("with s as (select 'a\\') delete (') select 1", 'mysql')).toBeUndefined()
  })

  it('says it of a SQL Server batch only when it can be nothing else', () => {
    expect(done('delete from t output deleted.id where id = 1', 'mssql')).toBe('deleted')
    expect(done('insert into t (a) output inserted.id values (1)', 'mssql')).toBe('added')
    expect(done('update t set [select] = 1 output inserted.id', 'mssql')).toBe('updated')
    expect(done('delete from t select * from u', 'mssql')).toBeUndefined()
    expect(done('delete from t output deleted.id select * from u', 'mssql')).toBeUndefined()
    // A trigger's rows are in the count.
    expect(done('delete from t', 'mssql', result({ rowCount: 2 }))).toBeUndefined()
  })
})

describe('outcome', () => {
  it('says how many rows, and what was done to them', () => {
    expect(outcome(rows(1))).toBe('1 row')
    expect(outcome(rows(1), 'deleted')).toBe('1 row deleted')
    expect(outcome(rows(0), 'updated')).toBe('0 rows updated')
    expect(outcome(result({ rowCount: 3 }), 'added')).toBe('3 rows added')
    expect(outcome(result({ rowCount: 1 }))).toBe('1 row changed')
  })

  it('doesn’t make a result cut short sound like all of it', () => {
    const cut = { truncated: true, rowCount: null }
    expect(outcome(rows(3, { ...cut, stopped: true }))).toBe('Stopped after 3 rows')
    expect(outcome(rows(3, cut))).toBe('First 3 rows')
    expect(outcome(rows(3, cut), 'deleted')).toBe('First 3 of the rows deleted')
    expect(outcome(rows(3, { truncated: true, rowCount: 9 }), 'deleted')).toBe(
      'First 3 of 9 rows deleted'
    )
  })
})
