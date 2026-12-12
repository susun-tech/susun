import type {
  ColumnInfo,
  DbType,
  ForeignKeyInfo,
  QueryResult,
  TableInfo,
  TableRef
} from '@shared/types'
import type { DbClient } from './client'
import { FIRST_WORD } from './limit'

// What a read-only session may start a statement with. This is the first of two checks; the
// second is the database, which refuses a write itself (below), whatever the statement looks
// like. MariaDB needs both: in a read-only transaction it still runs CREATE and DROP (tried on
// 13.0), and its BEGIN NOT ATOMIC block could commit and then write.
const READS = new Set(['select', 'with', 'values', 'table', 'show', 'explain', 'describe', 'desc'])
// A MySQL executable comment, which runs whatever is in it.
const EXECUTABLE_COMMENT = /\/\*M?!/
// MySQL's SELECT ... INTO OUTFILE and INTO DUMPFILE write a file on the server, which a read-only
// transaction allows. Either word anywhere refuses the statement, rather than a pattern for the
// clause, which a comment between its words (`into/**/outfile`) would slip past. A query that only
// mentions one, in a string or a name, is refused too: the cost of not parsing SQL here.
const WRITES_FILE = /\b(?:outfile|dumpfile)\b/i
// Functions that act outside their transaction, so a read-only one doesn't stop them: another
// connection that could write (dblink), other sessions, the server's files and settings, and
// locks that outlast the transaction. Named anywhere, quoted or not, they refuse the statement.
// So do the ways to hide a name from this check: a Unicode-escaped identifier, and Postgres
// functions that run SQL given as text. This list can't be complete (an extension or a function
// of the database's own may do the same), which is why the account's own rights are the limit
// that counts: see the README.
const ACTS_OUTSIDE = new RegExp(
  '\\b(?:' +
    [
      'dblink\\w*',
      'pg_terminate_backend',
      'pg_cancel_backend',
      'pg_reload_conf',
      'pg_rotate_logfile',
      'pg_read_file',
      'pg_read_binary_file',
      'pg_file_\\w+',
      'lo_import',
      'lo_export',
      'pg_(?:try_)?advisory_lock(?:_shared)?',
      'query_to_xml\\w*',
      'cursor_to_xml\\w*',
      'ts_stat',
      'ts_rewrite',
      'crosstab\\w*',
      'load_file',
      'get_lock',
      'sys_exec',
      'sys_eval'
    ].join('|') +
    ')\\b|U&["\']',
  'i'
)

// SQL Server has no read-only transaction, and a batch can hold several statements, so a SELECT
// could carry a COMMIT and then a write. Its statements may name none of these words, anywhere:
// what writes, ends or leaves the transaction, runs other SQL, or reaches outside the database.
// The rolled-back transaction around each statement is then a second check, and the account
// (aiAccount.ts) the one that counts.
const MSSQL_REFUSED = new Set([
  'insert',
  'update',
  'delete',
  'merge',
  'drop',
  'create',
  'alter',
  'truncate',
  'exec',
  'execute',
  'grant',
  'revoke',
  'deny',
  'commit',
  'rollback',
  'save',
  'begin',
  'kill',
  'backup',
  'restore',
  'dbcc',
  'bulk',
  'openrowset',
  'opendatasource',
  'openquery',
  'openxml',
  'waitfor',
  'shutdown',
  'reconfigure',
  'use',
  'set',
  'declare',
  'into',
  'go',
  'writetext',
  'updatetext',
  'receive',
  'send',
  'checkpoint',
  'setuser',
  'revert',
  'open',
  'fetch',
  'close',
  'deallocate'
])

// The words of a T-SQL statement as its lexer splits them: a number (`0x` and its hex digits, or
// digits with a point and an exponent) ends where its characters end, and what follows starts a
// word of its own, so `1commit` is 1 and COMMIT and `0xrollback` is 0x and ROLLBACK; a name runs
// on through letters and digits. Strings, quoted names and comments are read like the rest, so a
// word in them is refused too: the cost of not parsing T-SQL here.
const TSQL_TOKEN = /0x[0-9a-f]*|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d*)?|[a-z_@#][a-z0-9_@#$]*/gi

function mssqlRefuses(sql: string): boolean {
  const words = (sql.match(TSQL_TOKEN) ?? []).map((w) => w.toLowerCase())
  return words.some(
    (word, i) =>
      MSSQL_REFUSED.has(word) ||
      word.startsWith('xp_') ||
      word.startsWith('sp_') ||
      (word === 'next' && words[i + 1] === 'value' && words[i + 2] === 'for')
  )
}

export const READ_ONLY_REFUSAL =
  'This session is read-only: it runs only statements that read (SELECT, WITH, VALUES, TABLE, ' +
  'SHOW, EXPLAIN, DESCRIBE).'

// Throws unless the statement is one a read-only session runs.
export function assertReads(sql: string, type?: DbType): void {
  const first = FIRST_WORD.exec(sql)?.[1].toLowerCase()
  if (
    !first ||
    !READS.has(first) ||
    (type === 'mssql' && mssqlRefuses(sql)) ||
    EXECUTABLE_COMMENT.test(sql) ||
    WRITES_FILE.test(sql) ||
    ACTS_OUTSIDE.test(sql)
  ) {
    throw new Error(READ_ONLY_REFUSAL)
  }
}

// How each database is told a transaction may only read. Postgres then takes its snapshot with a
// first query: before one, a statement could still turn the transaction read-write. SQLite has
// no such transaction: its connection is opened read-only instead (sqlite.process.ts).
const BEGIN: Record<DbType, string[]> = {
  postgres: ['begin read only', 'select 1'],
  mysql: ['start transaction read only'],
  // Not read-only (SQL Server has no such transaction), but rolled back all the same.
  mssql: ['begin transaction'],
  sqlite: []
}

// A session that can't change the database, for what isn't the user's own doing (the AI's
// queries). Each statement runs alone in a read-only transaction that is then rolled back, so the
// database itself refuses a write, even one inside a function, a subquery or EXPLAIN ANALYZE, and
// nothing a statement sets lasts to the next. Each driver sends one statement at a time, so a
// statement can't end the transaction and carry on outside it.
export class ReadOnlyClient implements DbClient {
  private inner: DbClient
  private begin: string[]
  private type: DbType

  constructor(inner: DbClient, type: DbType) {
    this.inner = inner
    this.begin = BEGIN[type]
    this.type = type
  }

  async query(sql: string, params?: unknown[]): Promise<QueryResult> {
    assertReads(sql, this.type)
    if (this.begin.length === 0) return this.inner.query(sql, params)
    for (const statement of this.begin) await this.inner.query(statement)
    try {
      const result = await this.inner.query(sql, params)
      // SQL Server: had the statement ended its transaction, what it did after would have stayed.
      // Its result isn't given, and the session says so, though the checks above should make this
      // impossible.
      if (this.type === 'mssql') {
        const { rows } = await this.inner.query('select @@trancount')
        if (Number(rows[0]?.[0]) !== 1) {
          throw new Error(
            'The statement ended its read-only transaction, so its result is refused.'
          )
        }
      }
      return result
    } finally {
      // Also leaves a transaction the statement's error aborted. A lost connection has none.
      await this.inner.query('rollback').catch(() => undefined)
    }
  }

  connect(): Promise<void> {
    return this.inner.connect()
  }
  disconnect(): Promise<void> {
    return this.inner.disconnect()
  }
  listTables(): Promise<TableInfo[]> {
    return this.inner.listTables()
  }
  listColumns(table: TableRef): Promise<ColumnInfo[]> {
    return this.inner.listColumns(table)
  }
  listColumnsOf(tables: TableRef[]): Promise<ColumnInfo[][]> {
    return this.inner.listColumnsOf(tables)
  }
  listForeignKeys(): Promise<ForeignKeyInfo[]> {
    return this.inner.listForeignKeys()
  }
  cancel(): Promise<void> {
    return this.inner.cancel()
  }
  onLost(listener: (reason: string) => void): void {
    this.inner.onLost(listener)
  }
}
