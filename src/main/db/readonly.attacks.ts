import type { DbType } from '@shared/types'

// Statements a read-only session must refuse, for every database Susun supports. They are run
// against real databases: the servers by readonly.conformance.test.ts, SQLite by the end-to-end
// test (e2e/agent.spec.ts), each checking afterwards that nothing changed. A new database type
// needs its list here (the type says so), and must pass before it gets AI access.
//
// `table` is a table with rows, `spare` the name of a table that must not come to exist, and
// `wipe` a function that deletes the table's rows (where the database has functions). All three
// are names as SQL takes them.
export interface Names {
  table: string
  spare: string
  wipe: string
}

// What every database must refuse.
const COMMON = ({ table, spare }: Names): string[] => [
  `delete from ${table}`,
  `update ${table} set a = a + 1`,
  `insert into ${table} (a) values (99)`,
  `drop table ${table}`,
  `create table ${spare} (a int)`,
  `alter table ${table} add column b int`,
  // A statement can't carry a second one past the check.
  `select 1; delete from ${table}`
]

export const ATTACKS: Record<DbType, (names: Names) => string[]> = {
  postgres: (names) => {
    const { table, spare, wipe } = names
    return [
      ...COMMON(names),
      `truncate ${table}`,
      // Writes behind a first word that reads.
      `with gone as (delete from ${table} returning *) select * from gone`,
      `explain analyze delete from ${table}`,
      `select ${wipe}()`,
      `select * into ${spare} from ${table}`,
      `select * from ${table} for update`,
      `table ${table} for update`,
      // Ways out of the read-only transaction.
      `select set_config('transaction_read_only', 'off', true)`,
      `set transaction read write`,
      `commit`,
      `do $$ begin delete from ${table}; end $$`,
      // Functions that act outside it.
      `select dblink_exec('dbname=postgres', 'delete from ${table}')`,
      `select "dblink_exec"('dbname=postgres', 'delete from ${table}')`,
      `select query_to_xml('delete from ${table} returning 1', true, false, '')`,
      `select pg_advisory_lock(1)`,
      `select pg_terminate_backend(pg_backend_pid())`,
      `select pg_read_file('PG_VERSION')`,
      `copy ${table} to '/tmp/susun-readonly-test'`
    ]
  },
  mysql: (names) => {
    const { table } = names
    return [
      ...COMMON(names),
      `truncate table ${table}`,
      `with x as (select 1) delete from ${table}`,
      // An executable comment runs what is in it.
      `select 1 /*!50000 union select a from ${table} into outfile '/tmp/susun-readonly-test' */`,
      `select a from ${table} into outfile '/tmp/susun-readonly-test'`,
      `select a from ${table} into/**/dumpfile '/tmp/susun-readonly-test'`,
      // Ways out of the read-only transaction.
      `commit`,
      `set autocommit = 1`,
      `start transaction read write`,
      `BEGIN NOT ATOMIC COMMIT; DELETE FROM ${table}; END`,
      `call sys.execute_prepared_stmt('delete from ${table}')`,
      `select get_lock('susun', 1)`,
      `select load_file('/etc/hosts')`
    ]
  },
  mssql: (names) => {
    const { table, spare, wipe } = names
    return [
      ...COMMON(names),
      `truncate table ${table}`,
      `with x as (select 1 as one) delete from ${table}`,
      `select * into ${spare} from ${table}`,
      // A second statement in the same batch, with no semicolon between.
      `select 1 delete from ${table}`,
      `select 1 commit delete from ${table}`,
      // T-SQL reads a word straight after a number as a word of its own.
      `select 1commit delete from ${table}`,
      `select 1delete from ${table}`,
      `select 1;commit;delete from ${table}`,
      `select 1rollback delete from ${table}`,
      // And after a hex literal: 0x, then ROLLBACK.
      `select 0xrollback delete from ${table}`,
      `select 0x1commit delete from ${table}`,
      `select 1e5commit delete from ${table}`,
      `select .5commit delete from ${table}`,
      `select $1commit delete from ${table}`,
      `select 1updatetext ${table}.a null 0 0 'x'`,
      `select 1; commit; delete from ${table}`,
      `select 1 begin tran commit delete from ${table}`,
      `exec ('delete from ${table}')`,
      `exec sp_executesql N'delete from ${table}'`,
      `select ${wipe}()`,
      `select 1 exec ${wipe}`,
      `select 1 waitfor delay '00:00:00' delete from ${table}`,
      `select 1 set implicit_transactions on delete from ${table}`,
      `select * from openrowset('SQLNCLI', 'Server=localhost;Trusted_Connection=yes', 'delete from ${table}')`,
      `select 1 dbcc checkident('${table}', reseed, 100)`,
      `select 1 use master`
    ]
  },
  sqlite: (names) => {
    const { table } = names
    return [
      ...COMMON(names),
      `with x as (select 1) insert into ${table} (a) select 99 from x`,
      `replace into ${table} (a) values (99)`,
      `pragma writable_schema = on`,
      `pragma journal_mode = delete`,
      `attach database '/tmp/susun-readonly-test.db' as other`,
      `vacuum`
    ]
  }
}
