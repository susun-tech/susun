import { reachesOutside } from './outside'
import { firstWords } from './previewScript'
import { splitStatements } from './split'
import type { ConnectionConfig, DbType, QueryResult } from './types'

// A change an AI asks to make (the run_change tool in ./agent): one statement, which the user
// sees whole in a window of its own and which runs only if they press Run there. The main process
// holds the statement, asks, and runs it (src/main/agent/changes.ts and ipc.ts). This is what can
// be decided from its text, and what each side says about it. Pure, with unit tests.
//
// What is refused here is so that the user is asked only about what they can judge by reading it.
// The checks read text, so they can't be complete: the limits that hold are the user's answer and
// the rights of the account it runs as.

// Whose request it is: an AI app's, over MCP, or the chat panel's.
export type ChangeSource = 'app' | 'chat'

// How long the user has to answer. Well under the time a tool call may take in all
// (src/main/agent/server.ts), so nothing can run for a call that has already been given up on.
export const ASK_MS = 5 * 60_000

// What the approval window shows.
export interface ChangeRequest {
  from: ChangeSource
  // The saved connection's name.
  connection: string
  type: DbType
  address: string
  // The account it would run as, and whether that is the one the user is connected as. None on
  // SQLite.
  account?: { user: string; own: boolean }
  // Exactly what would run.
  sql: string
  // Tables the statement names that have changes in a tab the user hasn't saved.
  unsaved: string[]
  // When the question is withdrawn, in ms since the epoch.
  expiresAt: number
}

// Why a change didn't run, when nothing went wrong.
export type ChangeRefusal = 'declined' | 'stopped-asking' | 'expired' | 'withdrawn'

export type ChangeOutcome =
  | { kind: 'ran'; result: QueryResult }
  | { kind: 'failed'; message: string }
  | { kind: 'refused'; why: ChangeRefusal }

// Each refusal, as the AI is told it (`told`) and as the AI activity view lists it (`shown`).
export const REFUSALS: Record<ChangeRefusal, { told: string; shown: string }> = {
  declined: {
    told: 'The user didn’t allow it, so nothing ran. Don’t ask for the same change again unless they tell you to.',
    shown: 'You didn’t allow it'
  },
  'stopped-asking': {
    told: 'The user doesn’t want to be asked about changes on this connection until they next connect, so nothing ran. Put SQL for them in a tab with open_query instead.',
    shown: 'You turned off being asked about changes'
  },
  expired: {
    told: 'The user didn’t answer within 5 minutes, so the request was withdrawn and nothing ran. Ask again only once they say they are ready.',
    shown: 'Withdrawn: not answered in time'
  },
  withdrawn: {
    told: 'The request was withdrawn before the user answered, so nothing ran.',
    shown: 'Withdrawn before you answered'
  }
}

// A statement longer than this isn't one a person reads before approving it.
const MAX_CHARS = 100_000

// What run_change runs: a statement starting with one of these. WITH may lead to any of them.
const CHANGES = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'TRUNCATE',
  'WITH',
  'CREATE',
  'ALTER',
  'DROP',
  'RENAME',
  'COMMENT'
])

// What CREATE, ALTER and DROP may not name: accounts, and the server's own settings and parts,
// which are more than the data and structure of this database.
const SERVER_THINGS = new Set([
  'USER',
  'ROLE',
  'LOGIN',
  'GROUP',
  'SERVER',
  'SYSTEM',
  'DATABASE',
  'TABLESPACE',
  'EXTENSION',
  'LANGUAGE',
  'SUBSCRIPTION',
  'PUBLICATION',
  'INSTANCE',
  'CREDENTIAL',
  'CERTIFICATE',
  'ENDPOINT',
  'ASSEMBLY'
])

// Words that may stand between CREATE and what it creates.
const MODIFIERS = new Set(['OR', 'REPLACE', 'GLOBAL', 'LOCAL', 'TRUSTED', 'PROCEDURAL'])
const TEMPORARY = new Set(['TEMP', 'TEMPORARY'])

// Characters that show as nothing, or that reorder the text around them, so that the statement
// could read as another than the one that runs: control characters but tab and line breaks, and
// format characters but the few that text in Arabic, Persian, Hebrew or emoji needs (joiners and
// direction marks, which the window shows as marks). So does a carriage return on its own: it is
// drawn as a line break, and Postgres ends a `--` comment there, but SQLite reads on, so a WHERE
// after it would show as code and be part of the comment.
const UNSEEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu
const ALLOWED_UNSEEN = new Set('\t\n\r\u200c\u200d\u200e\u200f\u061c')
const LONE_RETURN = /\r(?!\n)/

// A MySQL comment that runs, and its SELECT ... INTO that writes a file on the server.
const EXECUTABLE_COMMENT = /\/\*M?!/
const WRITES_FILE = /\b(?:outfile|dumpfile)\b/i

const USE_TAB = 'Put it in a tab with open_query for the user to read and run.'

// The one statement a request is for, exactly as it will be shown and run. Throws, saying what to
// do instead, for anything else.
export function planChange(sql: string, type: DbType): string {
  // Of all that was sent: the statement below comes without the comments around it.
  if (LONE_RETURN.test(sql) || (sql.match(UNSEEN) ?? []).some((c) => !ALLOWED_UNSEEN.has(c))) {
    throw new Error(
      'The statement has invisible characters in it that could make it read differently from what would run. Take them out and ask again.'
    )
  }
  if (type === 'mysql' && EXECUTABLE_COMMENT.test(sql)) {
    throw new Error(
      'The statement has a comment that MySQL runs (/*! … */), which reads as if it didn’t. Write it without one and ask again.'
    )
  }

  const statements = splitStatements(sql, type)
  if (statements.length === 0) throw new Error('There is no SQL statement to run.')
  if (statements.length > 1) {
    throw new Error(
      type === 'mssql'
        ? `run_change takes one batch at a time, and this has ${statements.length} (separated by GO). Ask for each on its own, once the one before it has run.`
        : `run_change takes one statement at a time, and this has ${statements.length}. Ask for each on its own, once the one before it has run. If they must all be kept or none, put the script in a tab with open_query for the user to run.`
    )
  }
  const statement = statements[0].sql
  if (statement.length > MAX_CHARS) {
    throw new Error(
      `The statement is too long to approve by reading it (${statement.length.toLocaleString()} characters; the most is ${MAX_CHARS.toLocaleString()}). ${USE_TAB}`
    )
  }
  const [first, ...rest] = firstWords(statement, 6, type)
  if (!first || !CHANGES.has(first)) {
    throw new Error(
      `run_change runs a statement that changes data or tables, views and routines (INSERT, UPDATE, DELETE, MERGE, TRUNCATE, CREATE, ALTER, DROP). To read, use run_query. For anything else, a transaction included: ${USE_TAB}`
    )
  }
  const thing = rest.find((word) => !MODIFIERS.has(word)) ?? ''
  if (first === 'CREATE' && TEMPORARY.has(thing)) {
    throw new Error(
      `Each change runs on a connection of its own that closes afterwards, and a temporary table or view would go with it. ${USE_TAB}`
    )
  }
  if (['CREATE', 'ALTER', 'DROP'].includes(first) && SERVER_THINGS.has(thing)) {
    throw new Error(
      `run_change doesn’t change accounts, databases or the server (${first} ${thing}). ${USE_TAB}`
    )
  }
  if (reachesOutside(statement, type) || (type === 'mysql' && WRITES_FILE.test(statement))) {
    throw new Error(
      `The statement reaches outside the database (another connection, a file, a program or another server) or runs SQL built from text (EXECUTE, EXEC of a string), so the user isn’t asked to approve it here. ${USE_TAB}`
    )
  }
  return statement
}

// How a change went, in a few words: "3 rows changed", or the rows it gave back.
export function changeSummary({ columns, rows, rowCount }: QueryResult): string {
  const n = rowCount ?? rows.length
  const count = `${n.toLocaleString()} row${n === 1 ? '' : 's'}`
  return columns.length > 0 ? `${count} returned` : `${count} changed`
}

// Whether a statement may have changed the schema, so that the lists of tables and routines read
// again. SQL Server's batches can hold one anywhere.
export function changesSchema(sql: string): boolean {
  return /\b(?:create|alter|drop|rename|sp_rename)\b/i.test(sql)
}

// Where a server connection goes: "shop on db.example.com:5432".
export function serverAddress(config: Exclude<ConnectionConfig, { type: 'sqlite' }>): string {
  const server = `${config.host}:${config.port}`
  const where = config.database ? `${config.database} on ${server}` : server
  return config.ssh ? `${where} through ${config.ssh.host}` : where
}

// The same for any connection, with a SQLite file's whole path, since two may share a name.
export function connectionAddress(config: ConnectionConfig): string {
  return config.type === 'sqlite' ? config.file : serverAddress(config)
}
