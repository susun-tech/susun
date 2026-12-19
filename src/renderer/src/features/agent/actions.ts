import type { AgentCall, AgentResult } from '@shared/agent'
import { OBJECT_KINDS, objectLabel, type DbObject } from '@shared/objects'
import { hidePasswords, holdsPassword, PASSWORD_ERROR } from '@shared/secrets'
import {
  countChanges,
  describeCounts,
  diffSchema,
  refKey,
  type Status,
  type TableDiff
} from '@shared/schemaDiff'
import { splitStatements } from '@shared/split'
import type { TableInfo, TableRef } from '@shared/types'
import { selectedText } from '@renderer/features/query/editors'
import { previewStatements } from '@renderer/features/query/preview'
import { runQuery } from '@renderer/features/query/run'
import { useAgent } from '@renderer/store/agent'
import { useSession, type Session } from '@renderer/store/session'
import { fileName, useTabs } from '@renderer/store/tabs'
import { listTabs, pickTab, tabContents } from './tabs'

// Carries out an AI app's tool calls in this window (the tools are in @shared/agent), where the
// user sees them: SQL runs in a tab, tables open in tabs, and each call is listed in the AI
// activity view. Nothing here can change the database: queries run in a read-only session.

// The most of a result that goes back to the model. The tab shows the rest.
export const MAX_ROWS = 200
const MAX_CELL_CHARS = 2000

// What went wrong, worded for the model to act on.
class ToolError extends Error {}

function connected(): Session {
  const session = useSession.getState().session
  if (!session) {
    throw new ToolError(
      'No database is connected in Susun’s front window. Ask the user to connect to one in Susun.'
    )
  }
  return session
}

// The connection, once it allows AI apps to read its database. Every tool that reads anything of
// the database, the open tabs included, starts here.
async function allowed(): Promise<Session> {
  const session = connected()
  const { mode } = await window.api.db.aiAccess(session.connectionId)
  if (mode === 'unsaved') throw new ToolError(NOT_SAVED)
  if (mode === 'off') throw new ToolError(NOT_ALLOWED)
  return session
}

// The connection, once it allows AI apps the user's own SQL: the history and saved queries. They
// are Susun's, not the database's, so no account of the database can limit what they show, and
// they were run and written as the user. So only when the AI's queries log in as the user too
// (“The account you’re connected as”, or SQLite, which has no accounts): with an account of its
// own, the AI would see through them what that account can't.
async function allowedOwnSql(): Promise<Session> {
  const session = connected()
  const { mode } = await window.api.db.aiAccess(session.connectionId)
  if (mode === 'unsaved') throw new ToolError(NOT_SAVED)
  if (mode === 'off') throw new ToolError(NOT_ALLOWED)
  if (mode !== 'own') throw new ToolError(NOT_OWN_ACCOUNT)
  return session
}

const NOT_OWN_ACCOUNT =
  'The user’s saved queries and history are shared with AI apps only when AI access uses the account the user is connected as, and here it uses an account of its own, which may see less. The user can change that in Susun: Edit connection, then “AI access uses”.'

// The session the AI's reads of the schema go through: read-only, and logged in as the account
// AI access uses, so the database decides what the AI sees there as it does for run_query. One
// per connection, opened when first needed; disconnecting closes it.
const schemaSessions = new Map<string, Promise<string>>()

async function asAi<T>(session: Session, read: (sessionId: string) => Promise<T>): Promise<T> {
  const open = (): Promise<string> => {
    const id = window.api.db.openSession(session.connectionId, true)
    schemaSessions.set(session.connectionId, id)
    id.catch(() => schemaSessions.delete(session.connectionId))
    return id
  }
  try {
    return await read(await (schemaSessions.get(session.connectionId) ?? open()))
  } catch (err) {
    // A session closed under it (its connection replaced): once more, on a new one.
    if ((err as Error).message !== 'Connection is closed') throw err
    return read(await open())
  }
}

const NOT_ALLOWED =
  'AI access is not allowed on this connection, so nothing of its database can be read. The user can allow it in Susun: Edit connection, then choose an account under “AI access uses”.'
const NOT_SAVED =
  'AI access needs a saved connection, so nothing of this database can be read. Ask the user to save the connection in Susun and choose an account under “AI access uses”.'

function text(args: Record<string, unknown>, name: string): string {
  const value = args[name]
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`“${name}” is required.`)
  return value
}

// The table a call names, for the activity view.
const named = (args: Record<string, unknown>): string =>
  typeof args['name'] === 'string' ? args['name'] : 'a table'

const label = (table: TableRef): string =>
  table.schema ? `${table.schema}.${table.name}` : table.name

// The table the arguments name, as the database has it.
async function findTable(session: Session, args: Record<string, unknown>): Promise<TableInfo> {
  const name = text(args, 'name')
  const schema = typeof args['schema'] === 'string' ? args['schema'] : undefined
  const tables = await asAi(session, (id) => window.api.db.listTables(id))
  const matches = tables.filter((t) => t.name === name && (!schema || t.schema === schema))
  if (matches.length === 1) return matches[0]
  if (matches.length === 0) {
    throw new ToolError(`There is no table or view named ${label({ schema, name })}.`)
  }
  const schemas = matches.map((t) => t.schema).join(', ')
  throw new ToolError(`More than one schema has a table named ${name}: ${schemas}. Say which.`)
}

// A value as JSON can carry it: bytes as hex, and long text cut short.
function cell(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    const hex = Array.from(value.subarray(0, 64), (b) => b.toString(16).padStart(2, '0')).join('')
    return `\\x${hex}${value.length > 64 ? `… (${value.length} bytes)` : ''}`
  }
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string' && value.length > MAX_CELL_CHARS) {
    return `${value.slice(0, MAX_CELL_CHARS)}… (${value.length} characters)`
  }
  if (typeof value === 'object' && value !== null) {
    const json = JSON.stringify(value)
    return json.length > MAX_CELL_CHARS ? `${json.slice(0, MAX_CELL_CHARS)}…` : value
  }
  return value
}

// The tab a call means, by its number, or the one the user is on.
function picked(args: Record<string, unknown>): ReturnType<typeof pickTab> {
  try {
    return pickTab(useTabs.getState(), args['tab'])
  } catch (err) {
    throw new ToolError((err as Error).message)
  }
}

const plural = (n: number, noun: string): string =>
  `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`

// A tool's value for the model, and a line on how it went for the activity view.
interface Done {
  value: unknown
  outcome?: string
}

async function runSql(session: Session, sql: string): Promise<Done> {
  const statements = splitStatements(sql, session.type)
  if (statements.length === 0) throw new ToolError('There is no SQL statement to run.')
  const tabId = useTabs.getState().openAiQuery(sql)
  await runQuery(session.connectionId, tabId, statements)
  const tab = useTabs.getState().tabs.find((t) => t.id === tabId)
  const run = tab?.type === 'query' ? tab.run : undefined
  if (!run) throw new ToolError('The query’s tab was closed before it finished.')
  if (run.connectError) throw new ToolError(run.connectError)

  const results = run.statements.map((s) => {
    if ('error' in s) return { sql: s.sql, error: s.error }
    const { columns, rows, rowCount, truncated } = s.result
    if (columns.length === 0) return { sql: s.sql, rowsChanged: rowCount ?? 0 }
    const more = rows.length > MAX_ROWS || truncated
    return {
      sql: s.sql,
      columns,
      rows: rows.slice(0, MAX_ROWS).map((row) => row.map(cell)),
      rowCount: rowCount ?? `more than ${rows.length}`,
      ...(more && {
        note: `Only the first ${Math.min(rows.length, MAX_ROWS)} rows are here. Aggregate, filter or add a LIMIT to see what you need.`
      })
    }
  })
  const last = results.at(-1)
  const error = last && typeof last.error === 'string' ? last.error : undefined
  const notRun = run.total - results.length
  const outcome =
    error !== undefined
      ? error.split('\n')[0]
      : last && 'rows' in last
        ? typeof last.rowCount === 'number'
          ? plural(last.rowCount, 'row')
          : `${last.rowCount} rows`
        : plural(results.length, 'statement')
  const value = {
    ...(results.length === 1 && run.total === 1 ? results[0] : { statements: results }),
    ...(notRun > 0 && { notRun: `${plural(notRun, 'statement')} after the error did not run.` })
  }
  if (error !== undefined)
    throw Object.assign(new ToolError(JSON.stringify(value, null, 2)), { outcome })
  return { value, outcome }
}

// The object the arguments name, as list_objects gives it.
async function findObject(session: Session, args: Record<string, unknown>): Promise<DbObject> {
  const kind = text(args, 'kind')
  if (!(OBJECT_KINDS as readonly string[]).includes(kind)) {
    throw new ToolError(`“kind” must be one of: ${OBJECT_KINDS.join(', ')}.`)
  }
  const name = text(args, 'name')
  const schema = typeof args['schema'] === 'string' ? args['schema'] : undefined
  const argTypes = typeof args['args'] === 'string' ? args['args'] : undefined
  const objects = await asAi(session, (id) => window.api.db.listObjects(id))
  const matches = objects.filter(
    (o) =>
      o.kind === kind &&
      o.name === name &&
      (!schema || o.schema === schema) &&
      (argTypes === undefined || o.args === argTypes)
  )
  if (matches.length === 1) return matches[0]
  if (matches.length === 0) throw new ToolError(`There is no ${kind} named ${name}.`)
  const which = matches.map((o) => (o.schema ? `${o.schema}.` : '') + objectLabel(o)).join(', ')
  throw new ToolError(`More than one ${kind} is named ${name}: ${which}. Say which.`)
}

// The saved queries, newest first, as list_saved_queries numbers them (from 1): files no longer
// there are left out.
async function savedQueries(session: Session): Promise<{ number: number; path: string }[]> {
  // Only with the user's own account (allowedOwnSql).
  const files = await window.api.files.list(session.connectionId)
  return files.filter((f) => !f.missing).map((f, i) => ({ number: i + 1, path: f.path }))
}

// What a preview found, for the model: the counts in words, and each table that changes with
// what changes in it.
function changesOf(diffs: TableDiff[]): unknown {
  const changed = <T extends { status: Status }>(items: T[]): T[] =>
    items.filter((i) => i.status !== 'same')
  return {
    summary: describeCounts(countChanges(diffs)).join(', ') || 'No table would change.',
    tables: changed(diffs).map((d) => ({
      table: label(d.table),
      status: d.status,
      ...(d.was && { was: label(d.was) }),
      columns: changed(d.columns).map((c) => ({
        name: c.name,
        status: c.status,
        ...(c.was && { was: c.was }),
        ...(c.notes.length && { notes: c.notes })
      })),
      indexes: changed(d.indexes).map((i) => ({
        name: i.name,
        status: i.status,
        ...(i.notes.length && { notes: i.notes })
      })),
      foreignKeys: changed(d.foreignKeys).map((k) => {
        const key = k.after ?? k.before
        return {
          status: k.status,
          ...(key && {
            columns: key.columns,
            references: `${label(key.references)} (${key.referencedColumns.join(', ')})`
          }),
          ...(k.notes.length && { notes: k.notes })
        }
      })
    }))
  }
}

// What each tool does. `title` and `detail` are what the activity view lists it as.
const TOOLS: Record<
  string,
  {
    title: (args: Record<string, unknown>) => string
    detail?: (args: Record<string, unknown>) => string | undefined
    run: (args: Record<string, unknown>) => Promise<Done>
  }
> = {
  get_state: {
    title: () => 'Looked at what is open',
    run: async () => {
      const session = useSession.getState().session
      if (!session) return { value: { connected: false }, outcome: 'Not connected' }
      // The account its queries log in as: the one kept for AI access, or else the user's.
      const access = await window.api.db.aiAccess(session.connectionId)
      if (access.mode === 'off' || access.mode === 'unsaved') {
        return {
          value: {
            connected: true,
            connection: { name: session.name, database: session.type },
            aiAccess: access.mode === 'off' ? NOT_ALLOWED : NOT_SAVED
          },
          outcome: `${session.name}: AI access not allowed`
        }
      }
      return {
        value: {
          connected: true,
          connection: {
            name: session.name,
            database: session.type,
            address: session.detail,
            ...(session.config.type !== 'sqlite' && {
              account: access.user ?? session.config.user
            })
          },
          tabs: listTabs(useTabs.getState()).map((t) => t.listed)
        },
        outcome: session.name
      }
    }
  },
  read_tab: {
    title: () => 'Read a tab',
    run: async (args) => {
      await allowed()
      const { tab, listed } = picked(args)
      const selection = tab.type === 'query' ? selectedText(tab.id) : undefined
      return {
        value: tabContents(tab, listed, selection),
        outcome: tab.type === 'query' ? `${tab.title}: its SQL, not its rows` : tab.title
      }
    }
  },
  show_tab: {
    title: () => 'Showed a tab',
    run: async (args) => {
      await allowed()
      if (args['tab'] === undefined) throw new ToolError('“tab” is required.')
      const { tab } = picked(args)
      useTabs.getState().activate(tab.id)
      return { value: { showing: tab.title }, outcome: tab.title }
    }
  },
  list_tables: {
    title: () => 'Listed the tables',
    run: async () => {
      const tables = await asAi(await allowed(), (id) => window.api.db.listTables(id))
      return { value: { tables }, outcome: plural(tables.length, 'table') }
    }
  },
  describe_table: {
    title: (args) => `Read the structure of ${named(args)}`,
    run: async (args) => {
      const session = await allowed()
      const table = await findTable(session, args)
      const same = (a: TableRef): boolean => a.name === table.name && a.schema === table.schema
      const [columns, keys] = await asAi(session, (id) =>
        Promise.all([window.api.db.listColumns(id, table), window.api.db.listForeignKeys(id)])
      )
      return {
        value: {
          table,
          columns,
          foreignKeys: keys.filter((k) => same(k.table)),
          referencedBy: keys.filter((k) => same(k.references))
        },
        outcome: plural(columns.length, 'column')
      }
    }
  },
  run_query: {
    title: () => 'Ran a query',
    detail: (args) => (typeof args['sql'] === 'string' ? args['sql'] : undefined),
    run: async (args) => runSql(await allowed(), text(args, 'sql'))
  },
  open_table: {
    title: (args) => `Opened ${named(args)}`,
    run: async (args) => {
      const table = await findTable(await allowed(), args)
      const view = args['view'] === 'structure' ? 'structure' : 'data'
      useTabs.getState().openTable({ schema: table.schema, name: table.name }, view)
      return { value: { opened: label(table), showing: view } }
    }
  },
  open_diagram: {
    title: (args) => `Opened a diagram of ${named(args)}`,
    run: async (args) => {
      const table = await findTable(await allowed(), args)
      useTabs.getState().openDiagram({ schema: table.schema, name: table.name })
      return { value: { opened: `ER diagram of ${label(table)}` } }
    }
  },
  open_query: {
    title: () => 'Wrote a query for you to run',
    detail: (args) => (typeof args['sql'] === 'string' ? args['sql'] : undefined),
    run: async (args) => {
      await allowed()
      useTabs.getState().openQuery(undefined, text(args, 'sql'))
      return {
        value: {
          opened: 'A query tab with the SQL. It has not run: the user runs it if they agree.'
        },
        outcome: 'Waiting for you to run it'
      }
    }
  },
  list_objects: {
    title: () => 'Listed the views and routines',
    run: async () => {
      const objects = await asAi(await allowed(), (id) => window.api.db.listObjects(id))
      return { value: { objects }, outcome: plural(objects.length, 'object') }
    }
  },
  read_object: {
    title: (args) => `Read the SQL of ${named(args).replace('a table', 'an object')}`,
    run: async (args) => {
      const session = await allowed()
      const object = await findObject(session, args)
      const sql = hidePasswords(await asAi(session, (id) => window.api.db.objectSql(id, object)))
      return { value: { object, sql }, outcome: objectLabel(object) }
    }
  },
  list_saved_queries: {
    title: () => 'Listed your saved queries',
    run: async () => {
      const saved = await savedQueries(await allowedOwnSql())
      return {
        value: { queries: saved.map((q) => ({ number: q.number, name: fileName(q.path) })) },
        outcome: plural(saved.length, 'query')
      }
    }
  },
  read_saved_query: {
    title: () => 'Read a saved query',
    run: async (args) => {
      const session = await allowedOwnSql()
      const saved = await savedQueries(session)
      const query = saved.find((q) => q.number === args['number'])
      if (!query) {
        throw new ToolError(
          `There is no saved query numbered ${String(args['number'])}: list_saved_queries numbers them 1 to ${saved.length}.`
        )
      }
      const file = await window.api.files.readSql(session.connectionId, query.path)
      if (!file) throw new ToolError(`${fileName(query.path)} couldn’t be read.`)
      return {
        value: { name: fileName(query.path), sql: hidePasswords(file.sql) },
        outcome: fileName(query.path)
      }
    }
  },
  list_history: {
    title: () => 'Read your query history',
    run: async (args) => {
      const session = await allowedOwnSql()
      const asked = typeof args['limit'] === 'number' ? Math.floor(args['limit']) : 20
      const limit = Math.min(Math.max(asked, 1), 100)
      const entries = (await window.api.history.list(session.connectionId)).slice(0, limit)
      return {
        value: {
          runs: entries.map((e) => {
            const sql = hidePasswords(e.sql)
            return {
              sql: sql.length > MAX_CELL_CHARS ? `${sql.slice(0, MAX_CELL_CHARS)}…` : sql,
              ranAt: new Date(e.ranAt).toISOString(),
              durationMs: e.durationMs,
              status: e.status,
              // An error's first line only, as read_tab gives: what follows may quote a row. None
              // of a statement that holds a password, which its error may quote.
              outcome:
                e.status !== 'failed'
                  ? e.summary
                  : holdsPassword(e.sql)
                    ? PASSWORD_ERROR
                    : hidePasswords(e.summary.split('\n')[0])
            }
          })
        },
        outcome: plural(entries.length, 'run')
      }
    }
  },
  preview_script: {
    title: () => 'Asked to preview a script',
    detail: (args) => (typeof args['sql'] === 'string' ? args['sql'] : undefined),
    run: async (args) => {
      const session = await allowed()
      const sql = text(args, 'sql')
      const statements = splitStatements(sql, session.type)
      if (statements.length === 0) throw new ToolError('There is no SQL statement to preview.')
      // The script goes in a tab first, so the user can read what they're asked about.
      useTabs.getState().openQuery(undefined, sql)
      const tab = useTabs.getState().tabs.at(-1)
      if (!tab) throw new ToolError('The script’s tab didn’t open.')
      const tabId = tab.id
      // Every time, not once per connection as the Preview button asks: the script is the AI
      // app's, and runs as the user's own account, not the one AI access uses.
      const yes = await window.api.dialog.confirm(
        `An AI app asks to preview a script on ${session.name}`,
        'The script is in a new query tab. To draw what it would do to the tables, Susun runs it ' +
          'as your own account, in a transaction on a connection of its own, and rolls all of it ' +
          'back. While it runs it holds the locks the script takes.\n\n' +
          'A rollback doesn’t undo what a script does outside the database, so allow it only for ' +
          'a script you would be willing to run.',
        'Preview'
      )
      if (!yes) {
        throw Object.assign(
          new ToolError(
            'The user didn’t allow the preview. The script is in a query tab for them to read.'
          ),
          { outcome: 'You didn’t allow it' }
        )
      }
      const note = await previewStatements(
        session.connectionId,
        session.type,
        tabId,
        tab.title,
        statements,
        true
      )
      if (note) {
        // The database's error ran as the user's account and may quote a row or the script's
        // password: as read_tab gives an error, only its first line, and none at all when the
        // script holds a password. The activity view, which only the user sees, has it whole.
        const line = note.text.split('\n')[0]
        const told = holdsPassword(sql) ? PASSWORD_ERROR : hidePasswords(line)
        if (note.failed) throw Object.assign(new ToolError(told), { outcome: line })
        return { value: { summary: told }, outcome: line }
      }
      const preview = useTabs
        .getState()
        .tabs.find((t) => t.type === 'diagram' && t.preview?.sourceId === tabId)
      if (!preview || preview.type !== 'diagram' || !preview.preview) {
        throw new ToolError('The preview didn’t open.')
      }
      const { before, after, renames } = preview.preview.data
      // The preview read the tables as the user; the AI is told only of those its own account
      // can see and those the script makes, and of no foreign key to any other.
      const seen = new Set(
        (await asAi(session, (id) => window.api.db.listTables(id))).map((t) => refKey(t))
      )
      const diffs = diffSchema(before, after, renames)
      for (const d of diffs) if (d.status === 'added') seen.add(refKey(d.table))
      const told = diffs
        .filter((d) => seen.has(refKey(d.table)))
        .map((d) => ({
          ...d,
          foreignKeys: d.foreignKeys.filter((k) => {
            const key = k.after ?? k.before
            return !key || seen.has(refKey(key.references))
          })
        }))
      const left =
        diffs.filter((d) => d.status !== 'same').length -
        told.filter((d) => d.status !== 'same').length
      // With an account of its own, which may see less than the user, the names of the tables
      // only: a table the script makes could copy a hidden one's columns (CREATE TABLE ... AS,
      // LIKE). The user sees all of it in the diagram.
      const own = (await window.api.db.aiAccess(session.connectionId)).mode === 'own'
      const full = changesOf(told) as {
        summary: string
        tables: { table: string; status: string }[]
      }
      const value = own
        ? full
        : {
            summary: full.summary,
            tables: full.tables.map(({ table, status }) => ({ table, status })),
            detail:
              'Columns, indexes and keys are left out, since AI access uses an account of its own.'
          }
      return {
        value: {
          ...value,
          shown: 'The user sees it as a diagram in a preview tab. Nothing was kept.',
          ...(left > 0 && {
            notShown: 'It changes other tables too, which AI access can’t see.'
          })
        },
        outcome: value.summary
      }
    }
  }
}

// What a call does, in a few words, as the activity view and the chat panel put it.
export function toolTitle(tool: string, args: Record<string, unknown>): string {
  return TOOLS[tool]?.title(args) ?? tool
}

// Carries out one call, listing it in the activity view from start to finish.
export async function carryOut({ tool, args }: AgentCall): Promise<AgentResult> {
  const known = TOOLS[tool]
  if (!known) return { ok: false, error: `Unknown tool: ${tool}` }
  const id = crypto.randomUUID()
  const { add, finish } = useAgent.getState()
  add({
    id,
    at: Date.now(),
    tool,
    title: known.title(args),
    detail: known.detail?.(args),
    status: 'running'
  })
  try {
    const { value, outcome } = await known.run(args)
    finish(id, 'done', outcome)
    return { ok: true, value }
  } catch (err) {
    const { message, outcome } = err as Error & { outcome?: string }
    finish(id, 'failed', outcome ?? message.split('\n')[0])
    return { ok: false, error: message }
  }
}

// Starts answering the tool calls the main process sends this window.
export function listenForAgent(): void {
  window.api.app.onAgentCall((call) => {
    void carryOut(call).then((result) => window.api.agent.reply(call.id, result))
  })
}
