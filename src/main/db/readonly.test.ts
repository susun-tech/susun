import { describe, expect, it } from 'vitest'
import type { QueryResult } from '@shared/types'
import type { DbClient } from './client'
import { assertReads, READ_ONLY_REFUSAL, ReadOnlyClient } from './readonly'

const RESULT: QueryResult = { columns: ['a'], rows: [[1]], rowCount: 1, durationMs: 0 }

// A stand-in for a driver's client: keeps the statements it was sent, and fails those in `fail`.
function fake(fail: string[] = []): { client: DbClient; sent: string[] } {
  const sent: string[] = []
  const client = {
    query: async (sql: string) => {
      sent.push(sql)
      if (fail.includes(sql)) throw new Error(`failed: ${sql}`)
      return RESULT
    }
  } as unknown as DbClient
  return { client, sent }
}

describe('assertReads', () => {
  it('lets statements that read through', () => {
    for (const sql of [
      'select 1',
      '  -- why\n  SELECT * from t',
      '/* a */ with x as (select 1) select * from x',
      '(select 1) union (select 2)',
      'values (1)',
      'table t',
      'show tables',
      'explain select 1',
      'describe t',
      // A lock that goes with the transaction, and names that only look like the refused ones.
      'select pg_advisory_xact_lock(1)',
      'select lo_exported, my_dblinks from t'
    ]) {
      expect(() => assertReads(sql), sql).not.toThrow()
    }
  })

  it('refuses everything else', () => {
    for (const sql of [
      '',
      'delete from t',
      'insert into t values (1)',
      'update t set a = 1',
      'drop table t',
      'commit',
      'begin',
      'set transaction read write',
      'call p()',
      'do $$ begin delete from t; end $$',
      'pragma query_only = off',
      "attach 'x.db' as x",
      'BEGIN NOT ATOMIC COMMIT; DELETE FROM t; END',
      '/*!50000 delete from t */',
      'select 1 /*! union select 2 */',
      "select * from t into outfile '/tmp/x'",
      "select a INTO  DUMPFILE '/tmp/x' from t",
      "select 1 into/**/outfile '/tmp/x'",
      "select 1 into -- x\n outfile '/tmp/x'",
      "select 1 into\n#x\nDumpFile '/tmp/x'",
      "select dblink_exec('dbname=postgres', 'delete from t')",
      "select * from dblink('dbname=x', 'select 1') as t(a int)",
      "select \"dblink_exec\"('dbname=postgres', 'delete from t')",
      "select U&\"d\\0062link_exec\"('dbname=postgres', 'delete from t')",
      "select query_to_xml('select db' || 'link_exec(1)', true, false, '')",
      'select pg_terminate_backend(pid) from pg_stat_activity',
      "select pg_read_file('/etc/passwd')",
      "select lo_export(1, '/tmp/x')",
      'select pg_advisory_lock(1)',
      'select pg_try_advisory_lock_shared(1)',
      "select load_file('/etc/passwd')",
      "select get_lock('x', 10)"
    ]) {
      expect(() => assertReads(sql), sql).toThrow(/read-only/)
    }
  })
})

describe('ReadOnlyClient', () => {
  it('runs a statement alone in a read-only transaction, then rolls it back', async () => {
    const pg = fake()
    expect(await new ReadOnlyClient(pg.client, 'postgres').query('select * from t')).toBe(RESULT)
    expect(pg.sent).toEqual(['begin read only', 'select 1', 'select * from t', 'rollback'])

    const mysql = fake()
    await new ReadOnlyClient(mysql.client, 'mysql').query('select * from t')
    expect(mysql.sent).toEqual(['start transaction read only', 'select * from t', 'rollback'])
  })

  it('rolls back after a statement that fails, and gives its error', async () => {
    const { client, sent } = fake(['select boom'])
    await expect(new ReadOnlyClient(client, 'postgres').query('select boom')).rejects.toThrow(
      'failed: select boom'
    )
    expect(sent.at(-1)).toBe('rollback')
  })

  it('sends nothing for a statement that writes', async () => {
    const { client, sent } = fake()
    await expect(new ReadOnlyClient(client, 'mysql').query('delete from t')).rejects.toThrow(
      /read-only/
    )
    expect(sent).toEqual([])
  })

  it('leaves SQLite to its read-only connection', async () => {
    const { client, sent } = fake()
    await new ReadOnlyClient(client, 'sqlite').query('select 1')
    expect(sent).toEqual(['select 1'])
  })
})

describe('SQL Server’s refused words', () => {
  it('finds a word straight after a number, as T-SQL reads it', () => {
    for (const sql of [
      'select 1commit delete from t',
      'select 0xrollback delete from t',
      'select 1e5commit delete from t',
      'select .5commit',
      'select $1commit',
      'select next value for s',
      'select 1 from t where x = sp_who',
      'select 1delete from t',
      'select 1 commit',
      'select [delete] from t',
      'select a from t where b = 1 open c'
    ]) {
      expect(() => assertReads(sql, 'mssql'), sql).toThrow(READ_ONLY_REFUSAL)
    }
  })

  it('lets a name that only contains a word go by', () => {
    for (const sql of [
      'select last_update, deleted_at, commits from t',
      'select @@version as v',
      'select opened, sender from t order by 1',
      'select 0xdead as bytes, x1delete from t'
    ]) {
      expect(() => assertReads(sql, 'mssql'), sql).not.toThrow()
    }
  })
})
