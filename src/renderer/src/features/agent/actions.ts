import type { AgentCall, AgentResult } from '@shared/agent'
import { splitStatements } from '@shared/split'
import type { TableInfo, TableRef } from '@shared/types'
import { selectedText } from '@renderer/features/query/editors'
import { runQuery } from '@renderer/features/query/run'
import { useAgent } from '@renderer/store/agent'
import { useSession, type Session } from '@renderer/store/session'
import { useTabs } from '@renderer/store/tabs'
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
  const tables = await window.api.db.listTables(session.connectionId)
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
      const tables = await window.api.db.listTables((await allowed()).connectionId)
      return { value: { tables }, outcome: plural(tables.length, 'table') }
    }
  },
  describe_table: {
    title: (args) => `Read the structure of ${named(args)}`,
    run: async (args) => {
      const session = await allowed()
      const table = await findTable(session, args)
      const same = (a: TableRef): boolean => a.name === table.name && a.schema === table.schema
      const [columns, keys] = await Promise.all([
        window.api.db.listColumns(session.connectionId, table),
        window.api.db.listForeignKeys(session.connectionId)
      ])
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
