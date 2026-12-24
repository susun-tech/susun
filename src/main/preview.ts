import type { TableDef } from '@shared/ddl'
import {
  COMMIT_REFUSAL,
  namesIn,
  planPreview,
  type PreviewPlan,
  type ScriptPreview
} from '@shared/previewScript'
import { refKey } from '@shared/schemaDiff'
import { beginSql } from '@shared/sql'
import type { ColumnInfo, DbType, ForeignKeyInfo, TableRef } from '@shared/types'
import type { DbClient } from './db/client'
import { describeTable } from './db/describe'
import { errorMessage } from './db/errors'

// Previewing a script (`api.db.previewScript`): what it would do to the tables, found by running
// it in a transaction, reading the tables, and rolling back. No Electron here, so it is
// unit-tested with a fake client, and tried on real databases by preview.conformance.test.ts.

// How long a statement waits for a lock another session holds before the preview gives up, so
// that it doesn't queue behind a busy table (and hold up what queues behind it in turn).
const LOCK_WAIT_MS = 3000

// Never expected: each database is kept from ending the preview's transaction (below), and
// this is what is said if one did all the same.
const ENDED =
  'The preview’s transaction ended before the script did, so some of what it ran may now be ' +
  'permanent and can’t be undone here. Check the database.'

// Postgres: a setting that lasts as long as the preview's transaction, asked for after each
// statement. With `guarded` below it should never be found gone.
const PG_MARK = 'susun.preview'

// A tag for a dollar-quoted string that can hold `sql`: no `$tag` anywhere in it.
function freeTag(sql: string, base: string): string {
  let tag = base
  for (let n = 1; sql.includes(`$${tag}`); n++) tag = `${base}${n}`
  return tag
}

// Postgres: a statement of the script's, as the EXECUTE of a DO block. Run that way, inside the
// preview's transaction, Postgres refuses a COMMIT or ROLLBACK however it is reached: written
// out, in a procedure the statement calls, in a DO block of its own. So the check of the
// script's text (planPreview) only has to be right for the sake of a clear refusal up front; if
// it misreads a statement, the database still refuses. Dollar quotes have no escapes, so the
// statement goes in untouched, between tags it doesn't contain.
function guarded(sql: string): string {
  const outer = freeTag(sql, 'susun_do')
  const inner = freeTag(sql, 'susun_sql')
  return `do $${outer}$ begin execute $${inner}$${sql}$${inner}$; end $${outer}$`
}

// What Postgres's refusals inside that DO block mean for the script, by SQLSTATE.
const PG_WHY: Record<string, string> = {
  '2D000': 'A preview can’t run a COMMIT or ROLLBACK, which would end its transaction.',
  '0A000':
    'A preview can’t run a COMMIT or ROLLBACK, and runs a SAVEPOINT, RELEASE or ROLLBACK TO ' +
    'only as a statement of its own with a plain name.',
  '25001':
    'A preview’s transaction is already under way when the script starts, so the script can’t ' +
    'set how it is isolated. Take that statement out to preview the rest.'
}

// SQLite has nothing to ask whether a transaction is open, but refuses to begin one inside
// another. So after each statement the preview tries to: refused, its transaction is still open.
const SQLITE_PROBE = 'begin'

// SQL Server: a temporary table made first in the preview's transaction, with two uses. Each
// batch is run as the EXEC of an INSERT into it, because inside INSERT ... EXEC SQL Server
// refuses every ROLLBACK, and any COMMIT but of a transaction begun in the same EXEC, wherever
// it is: behind an IF, in a loop, a procedure or dynamic SQL. A refusal aborts the batch and
// rolls the whole transaction back. So a batch can't end the preview's transaction and go on
// for real, which no reading of its text could promise. (A batch that returns no rows inserts
// none; one that does is refused for not matching the table, which is the price.) And if the
// transaction is ever found gone with this still there, it was committed.
const MARKER = '#susun_preview'

// What SQL Server's refusals inside INSERT ... EXEC mean for the script, by error number.
const MSSQL_WHY: Record<number, string> = {
  3915: 'A preview can’t run a ROLLBACK, which would end its transaction. Nothing was kept.',
  3916:
    'In a preview a COMMIT needs its BEGIN TRANSACTION in the same batch, or each in a batch ' +
    'of its own. Nothing was kept.',
  266:
    'In a preview a BEGIN TRANSACTION needs its COMMIT in the same batch, or each in a batch ' +
    'of its own.',
  8164: 'A preview runs each batch inside an INSERT ... EXEC, which can’t hold another.',
  213: 'If this batch returns rows, that is why: on SQL Server a preview can’t run one that does.'
}

// A failure's message, with what it means for a preview when SQL Server's error is one of those.
function failureMessage(err: unknown, type: DbType): string {
  const message = errorMessage(err)
  if (type === 'postgres') {
    const code = String((err as { code?: unknown } | null)?.code)
    // 0A000 is any unsupported feature: only the one about transaction commands is meant.
    const meant = code !== '0A000' || /transaction commands/.test(message)
    return meant && PG_WHY[code] ? `${message}. ${PG_WHY[code]}` : message
  }
  if (type !== 'mssql') return message
  const errors = err instanceof AggregateError ? (err.errors as unknown[]) : [err]
  for (const one of errors) {
    const why = MSSQL_WHY[Number((one as { number?: unknown } | null)?.number)]
    if (why) return `${message} ${why}`
  }
  return message
}

// A preview under way. `cancelled` is set by `api.db.cancelPreview`, which also cancels the
// client's running statement.
export interface PreviewJob {
  cancelled: boolean
}

interface Snapshot {
  tables: TableRef[]
  columns: ColumnInfo[][]
  // Each table's foreign keys, as text to compare.
  keys: Map<string, string>
  allKeys: ForeignKeyInfo[]
}

// The tables with their columns and foreign keys: three queries, whatever the number of tables,
// to find which tables a script touched without describing every one.
async function snapshot(client: DbClient): Promise<Snapshot> {
  const tables = (await client.listTables())
    .filter((t) => t.type === 'table')
    .map((t) => ({ schema: t.schema, name: t.name }))
  const columns = await client.listColumnsOf(tables)
  const allKeys = await client.listForeignKeys()
  const byTable = new Map<string, ForeignKeyInfo[]>()
  for (const key of allKeys) {
    const id = refKey(key.table)
    byTable.set(id, [...(byTable.get(id) ?? []), key])
  }
  const keys = new Map([...byTable].map(([id, list]) => [id, JSON.stringify(list)]))
  return { tables, columns, keys, allKeys }
}

// The tables that are in only one of the snapshots, or whose columns or foreign keys differ.
function differing(was: Snapshot, now: Snapshot): Set<string> {
  const text = (s: Snapshot): Map<string, string> =>
    new Map(
      s.tables.map((t, i) => {
        const id = refKey(t)
        return [id, JSON.stringify([s.columns[i], s.keys.get(id) ?? ''])]
      })
    )
  const before = text(was)
  const after = text(now)
  const ids = new Set<string>()
  for (const [id, value] of before) if (after.get(id) !== value) ids.add(id)
  for (const id of after.keys()) if (!before.has(id)) ids.add(id)
  return ids
}

// SQL Server: runs one batch of the script inside the preview's transaction. The script's text
// goes as a parameter, so nothing in it is read as part of this statement.
async function runBatch(
  client: DbClient,
  { sql, kind }: PreviewPlan['run'][number]
): Promise<void> {
  if (kind === 'begin') {
    await client.query('begin transaction')
  } else if (kind === 'commit') {
    // Only a transaction the script began: the preview's own is the first.
    const open = Number((await client.query('select @@trancount')).rows[0]?.[0])
    if (!(open > 1)) throw new Error(COMMIT_REFUSAL)
    await client.query('commit')
  } else {
    await client.query(`insert ${MARKER} exec(@p1)`, [sql])
  }
}

// SQL Server: throws if the preview's transaction is gone and something was or may have been
// kept: it was committed (the marker is still there), or tables differ from how they were, or
// it ended with no batch having failed. A batch that fails can end it by rolling all of it back
// (XACT_ABORT, or a refused COMMIT or ROLLBACK), which keeps nothing and is left to be reported
// as that failure.
async function checkOpen(client: DbClient, was: Snapshot, failed: boolean): Promise<void> {
  const open = Number((await client.query('select @@trancount')).rows[0]?.[0])
  if (open >= 1) return
  const marker = (await client.query(`select object_id('tempdb..${MARKER}')`)).rows[0]?.[0]
  const kept = marker !== null && marker !== undefined
  if (kept || differing(was, await snapshot(client)).size > 0 || !failed) throw new Error(ENDED)
}

// Runs the script's statements on `client` (connected, and the preview's own) in a transaction,
// reads the tables it touched, and rolls back. The tables it may have touched are those whose
// columns or foreign keys differ afterwards and those the script names (a change to an index or
// a default shows in neither of the first two); those are described in full, as they are in the
// transaction and, once it is rolled back, as they were.
export async function previewScript(
  client: DbClient,
  type: DbType,
  statements: string[],
  job: PreviewJob
): Promise<ScriptPreview> {
  const plan = planPreview(type, statements)
  // SQL Server's catalog waits for a table another session is changing, so even reading the
  // tables needs the limit. It lasts for the session, which is the preview's own.
  if (type === 'mssql') await client.query(`set lock_timeout ${LOCK_WAIT_MS}`)
  const was = await snapshot(client)
  if (plan.foreignKeysOff) await client.query('pragma foreign_keys = off')
  const named = namesIn(statements.join('\n'))
  const mayTouch = (table: TableRef, changed: Set<string>): boolean =>
    changed.has(refKey(table)) || named.has(table.name.toLowerCase())

  let after: TableDef[]
  let touched: Set<string>
  await client.query(beginSql(type))
  try {
    if (type === 'postgres') {
      await client.query(`set local lock_timeout = ${LOCK_WAIT_MS}`)
      await client.query(`set local ${PG_MARK} = '1'`)
    }
    if (type === 'mssql') await client.query(`create table ${MARKER} (x int)`)
    for (const step of plan.run) {
      const { sql, statement } = step
      if (job.cancelled) return { cancelled: true }
      let failure: string | null = null
      try {
        if (type === 'mssql') await runBatch(client, step)
        else if (type === 'postgres') await client.query(step.own ?? guarded(sql))
        else await client.query(sql)
      } catch (err) {
        if (job.cancelled) return { cancelled: true }
        failure = failureMessage(err, type)
      }
      if (type === 'mssql') await checkOpen(client, was, failure !== null)
      if (failure !== null) return { failed: { statement, message: failure } }
      if (type === 'postgres') {
        const { rows } = await client.query(`select current_setting('${PG_MARK}', true)`)
        if (rows[0]?.[0] !== '1') throw new Error(ENDED)
      }
      if (type === 'sqlite') {
        const began = await client.query(SQLITE_PROBE).then(
          () => true,
          () => false
        )
        if (began) throw new Error(ENDED)
      }
    }
    if (job.cancelled) return { cancelled: true }
    const now = await snapshot(client)
    const changed = differing(was, now)
    touched = new Set(
      [...was.tables, ...now.tables].filter((t) => mayTouch(t, changed)).map(refKey)
    )
    after = []
    for (const table of now.tables) {
      if (touched.has(refKey(table))) after.push(await describeTable(client, type, table))
    }
  } finally {
    await client.query('rollback').catch(() => {})
  }
  const before: TableDef[] = []
  for (const table of was.tables) {
    if (touched.has(refKey(table))) before.push(await describeTable(client, type, table))
  }
  // A table the script only names is the same on both sides: left to the rest of the database.
  const same = new Set<string>()
  // Row-level security isn't drawn, so a table that differs only in that would look unchanged.
  const drawn = (table: TableDef): string => JSON.stringify({ ...table, rowSecurity: undefined })
  const afterText = new Map(after.map((t) => [refKey(t.table), drawn(t)]))
  for (const table of before) {
    const id = refKey(table.table)
    if (afterText.get(id) === drawn(table)) same.add(id)
  }
  return {
    preview: {
      before: before.filter((t) => !same.has(refKey(t.table))),
      after: after.filter((t) => !same.has(refKey(t.table))),
      renames: [],
      tables: was.tables.map((table, i) => ({ table, columns: was.columns[i] })),
      keys: was.allKeys
    },
    ran: plan.run.length,
    left: plan.left
  }
}
