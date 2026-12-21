import type { DbType } from './types'

// Functions that act outside their transaction, so a read-only one doesn't stop them: another
// connection that could write (dblink), other sessions, the server's files and settings, and
// locks that outlast the transaction. Named anywhere, quoted or not, they refuse the statement.
// So do the ways to hide a name from this check: a Unicode-escaped identifier, and Postgres
// functions that run SQL given as text. This list can't be complete (an extension or a function
// of the database's own may do the same), which is why the account's own rights are the limit
// that counts: see the README.
export const ACTS_OUTSIDE = new RegExp(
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

// T-SQL's ways out of the database and its transaction: extended and system procedures (but
// sp_rename, which a change script uses), the rowset functions that reach other servers, and
// EXEC ... AT a linked server. Read as T-SQL's lexer reads words, as readonly.ts does.
const TSQL_WORD = /0x[0-9a-f]*|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d*)?|[a-z_@#][a-z0-9_@#$]*/gi
const TSQL_OUTSIDE = new Set(['openrowset', 'opendatasource', 'openquery', 'bulk'])

function tsqlReachesOutside(sql: string): boolean {
  const words = (sql.match(TSQL_WORD) ?? []).map((w) => w.toLowerCase())
  return words.some(
    (word, i) =>
      TSQL_OUTSIDE.has(word) ||
      word.startsWith('xp_') ||
      (word.startsWith('sp_') && word !== 'sp_rename') ||
      (word === 'at' && !(words[i + 1] === 'time' && words[i + 2] === 'zone'))
  )
}

// Postgres's COPY: to or from a program it runs a command on the server, to a file it writes
// one, and from STDIN, the one harmless form, can't run in a preview. So any COPY counts. So does
// a logical decoding message, which a flag can send outside the transaction.
const PG_OUTSIDE = /\b(?:copy|pg_logical_emit_message)\b/i

// Dynamic SQL builds its statement from text at run time ('dbl' || 'ink_exec'), past any list of
// names: Postgres's EXECUTE in PL/pgSQL, and T-SQL's EXEC of a string, an expression in brackets
// or a variable, with comments between or not. So are functions in an untrusted language, which
// run code on the server. A comment is read to the last `*/`, which can only refuse more.
const GAP = String.raw`(?:\s|--[^\n\r]*|/\*[\s\S]*\*/)*`
const UNTRUSTED_LANGUAGE = new RegExp(
  String.raw`\b(?:plpython\w*|plperlu|pltclu|plsh)\b|` +
    String.raw`\blanguage\b${GAP}(?:e?'|"|\$\w*\$)?(?:c|internal)\b`,
  'i'
)
const TSQL_DYNAMIC = new RegExp(String.raw`\bexec(?:ute)?\b${GAP}(?:\(|@|N?'|")`, 'i')

// The EXECUTEs that aren't dynamic SQL: GRANT EXECUTE ON (ON is reserved, so PL/pgSQL can't read
// it as an expression), and a trigger's EXECUTE FUNCTION or PROCEDURE, only in a CREATE TRIGGER:
// in PL/pgSQL either word could be a variable holding the SQL.
const TRIGGER = /^\s*create\s+(?:or\s+replace\s+)?(?:constraint\s+|event\s+)?trigger\b/i
const PG_EXECUTE = /\bexecute\b(?!\s+on\b)/i
const PG_TRIGGER_EXECUTE = /\bexecute\b(?!\s+(?:function|procedure)\b)/i

// A DO block's or a routine's body is a string, which can be written so that its words don't show:
// with escapes ('\x65xecute', after an E or with standard_conforming_strings off), or in pieces on
// lines of their own, which Postgres joins. So neither may be in a statement that says DO, FUNCTION,
// PROCEDURE or ROUTINE anywhere, inside another's body or past a comment too. That refuses some
// harmless ones (a regular expression in a function), which the user can still preview.
const PG_BODY = /\b(?:do|function|procedure|routine)\b/i
const PIECES = /'[^\S\n\r]*(?:--[^\n\r]*)?[\n\r](?:\s|--[^\n\r]*[\n\r])*'/

// A CREATE TRIGGER is one statement with no body, so a `;` in it (but at its end) means more
// statements came along with it, where FUNCTION could again be a variable: it isn't given the
// trigger's exemption then. That refuses a trigger with a `;` in an argument, which the user can
// still preview.
const LAST = /;\s*$/
const isTrigger = (sql: string): boolean =>
  TRIGGER.test(sql) && !sql.replace(LAST, '').includes(';')

function pgDynamic(sql: string): boolean {
  return (
    (isTrigger(sql) ? PG_TRIGGER_EXECUTE : PG_EXECUTE).test(sql) ||
    (PG_BODY.test(sql) && (sql.includes('\\') || PIECES.test(sql)))
  )
}

// Whether a script an AI app asks to preview may do what a rollback can't undo: reach another
// connection, a file, a program or another server, or run SQL built from text, which could do any
// of those under a name this can't see. Named anywhere, quoted or not, it counts, the
// cost of not parsing SQL here. The user is still asked about the rest, and the account's own
// rights are the limit that counts.
export function reachesOutside(sql: string, type: DbType): boolean {
  return (
    ACTS_OUTSIDE.test(sql) ||
    (type === 'postgres' &&
      (PG_OUTSIDE.test(sql) || pgDynamic(sql) || UNTRUSTED_LANGUAGE.test(sql))) ||
    (type === 'mssql' && (tsqlReachesOutside(sql) || TSQL_DYNAMIC.test(sql)))
  )
}

export const OUTSIDE_REFUSAL =
  'This script reaches outside the database (another connection, a file, a program or another ' +
  'server) or runs SQL built from text (EXECUTE, EXEC of a string), which a rollback may not ' +
  'undo, so it isn’t previewed for an AI app. The user can ' +
  'preview it themselves.'

// What an AI app that uses an account of its own is told when it asks to preview a script.
export const AI_PREVIEW_REFUSAL =
  'An AI app can ask for a preview only when AI access uses the account the user is connected ' +
  'as, and here it uses an account of its own: a preview runs as the user, and could show what ' +
  'that account can’t read. Put the script in a tab with open_query instead, and tell the user ' +
  'they can press Preview there to see what it would change.'
