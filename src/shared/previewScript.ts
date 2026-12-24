import type { SchemaPreview } from './schemaDiff'
import type { DbType } from './types'

// Previewing a script: it is run in a transaction that is rolled back, and the tables are read
// before the rollback and after (src/main/preview.ts). This is what can be decided from the
// script's text alone: whether it can be tried that way, and which statements to send. Pure,
// with unit tests in previewScript.test.ts.

// What `api.db.previewScript` answers: what the script would change, or the statement the
// database refused (its place among those given), or that it was cancelled.
export type ScriptPreview =
  | {
      preview: SchemaPreview
      // How many statements ran, and how many of the script's own BEGINs and COMMITs were left
      // out.
      ran: number
      left: number
    }
  | { failed: { statement: number; message: string } }
  | { cancelled: true }

export interface PreviewPlan {
  // The statements to run, each with its place among those given. SQL Server: a batch that is
  // only BEGIN TRANSACTION or only COMMIT is marked, and run as that (see `tsqlKind`). Postgres:
  // a plain SAVEPOINT, RELEASE or ROLLBACK TO has `own`, the preview's own wording of it, sent
  // in the script's place (see `savepointSql`).
  run: { sql: string; statement: number; kind?: 'begin' | 'commit'; own?: string }[]
  // How many were left out: the script's own BEGIN and COMMIT, which the preview's transaction
  // stands in for.
  left: number
  // SQLite: the script turns foreign key checks off before its transaction, as a table rebuild
  // does. Inside the preview's transaction that statement would do nothing, so it is done first.
  foreignKeysOff: boolean
}

export const MYSQL_REFUSAL =
  'MySQL commits a change to a table as it runs, so a script can’t be tried and then undone. ' +
  'A table’s Structure view can preview its changes without running them.'

const ROLLBACK_REFUSAL =
  'The script has a ROLLBACK, which would end the preview’s transaction part way and let what ' +
  'follows run for real. Take it out to preview the rest.'

// Also the answer when the check is made again as the script runs (src/main/preview.ts).
export const COMMIT_REFUSAL =
  'The script commits a transaction it didn’t begin, which would make what ran before it ' +
  'permanent. Take the COMMIT out to preview the rest.'

const PREPARED_REFUSAL =
  'The script uses a prepared (two-phase) transaction, which a preview can’t undo.'

const NUL_REFUSAL =
  'The script has a NUL character in it, where a database stops reading a statement, so what ' +
  'follows it there can’t be checked. Take it out to preview the script.'

const PRAGMA_REFUSAL =
  'The script has a PRAGMA that a rollback doesn’t undo, or that changes how SQLite keeps a ' +
  'transaction safe. A preview runs only those a change to a table uses, such as foreign_keys ' +
  'and user_version. Take it out to preview the rest.'

// SQLite: the PRAGMAs a preview runs. Each reads, or sets what lasts only for the preview's own
// connection or is rolled back with its transaction. Any other is refused: `journal_mode =
// memory` takes effect even after the preview's BEGIN (which is deferred) and leaves nothing on
// disk to undo the changes with if the preview is cancelled, since a cancel kills the process.
const PRAGMAS = new Set([
  'FOREIGN_KEYS',
  'FOREIGN_KEY_CHECK',
  'FOREIGN_KEY_LIST',
  'DEFER_FOREIGN_KEYS',
  'LEGACY_ALTER_TABLE',
  'USER_VERSION',
  'APPLICATION_ID',
  'TABLE_INFO',
  'TABLE_XINFO',
  'TABLE_LIST',
  'INDEX_LIST',
  'INDEX_INFO',
  'INDEX_XINFO',
  'INTEGRITY_CHECK',
  'QUICK_CHECK'
])

const USE_REFUSAL =
  'The script changes database with USE, and a preview shows only the database this connection ' +
  'is on. Take the USE out to preview the rest there.'

// The statement's first words, in capitals, without the comments before or between them, read
// as the database reads them, since a comment read otherwise can hide a COMMIT. Postgres nests
// block comments and ends a `--` comment at a carriage return as well as a line feed; SQLite does
// neither. So `/* /* */ */ commit` and `-- note\rcommit` are each a COMMIT to Postgres and
// nothing to SQLite. SQL Server nests block comments too, and MySQL also has `#` comments.
// Anything that isn't a word, a comment or a space ends the reading.
export function firstWords(sql: string, count: number, type: DbType): string[] {
  const lineEnd = type === 'postgres' ? /[\r\n]/g : /\n/g
  const words: string[] = []
  let i = 0
  while (words.length < count && i < sql.length) {
    if (sql.startsWith('--', i) || (type === 'mysql' && sql[i] === '#')) {
      lineEnd.lastIndex = i
      const end = lineEnd.exec(sql)
      i = end ? end.index + 1 : sql.length
    } else if (sql.startsWith('/*', i)) {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        const nests = type === 'postgres' || type === 'mssql'
        const opens = nests && sql.startsWith('/*', i)
        const closes = sql.startsWith('*/', i)
        if (opens) depth++
        if (closes) depth--
        i += opens || closes ? 2 : 1
      }
    } else if (/\s/.test(sql[i])) {
      i++
    } else {
      const word = /^[A-Za-z_]+/.exec(sql.slice(i))
      if (!word) break
      words.push(word[0].toUpperCase())
      i += word[0].length
    }
  }
  return words
}

// Postgres: src/main/preview.ts runs each statement through EXECUTE in a DO block, where
// Postgres refuses every command that begins, ends or marks a transaction, so that no misreading
// here can let a COMMIT through. That refuses savepoints too, which are harmless, so a statement
// that is plainly one of those is sent as it is instead. Plainly: taking out `--` comments (to
// the first line break of either kind, so none can hide more) leaves only the keywords and an
// unquoted name. What is sent is then written here from that name, never the script's own text,
// so nothing depends on Postgres reading that text the same way.
const NAME = '([a-z_][a-z0-9_$]*)'
const END = '\\s*;?\\s*$'
const SAVEPOINTS: [RegExp, string][] = [
  [new RegExp(`^\\s*savepoint\\s+${NAME}${END}`, 'i'), 'savepoint'],
  [new RegExp(`^\\s*release(?:\\s+savepoint)?\\s+${NAME}${END}`, 'i'), 'release savepoint'],
  [
    new RegExp(
      `^\\s*rollback(?:\\s+(?:work|transaction))?\\s+to(?:\\s+savepoint)?\\s+${NAME}${END}`,
      'i'
    ),
    'rollback to savepoint'
  ]
]

function savepointSql(sql: string): string | undefined {
  const bare = sql.replace(/--[^\r\n]*/g, ' ')
  for (const [pattern, command] of SAVEPOINTS) {
    const name = pattern.exec(bare)?.[1]
    if (name && name.toLowerCase() !== 'savepoint') return `${command} ${name}`
  }
  return undefined
}

// SQL Server takes a batch whole, with its IFs, loops, procedures and dynamic SQL, so no reading
// of its text can say whether it commits or rolls back: `while @@trancount > 0 commit` would end
// a transaction however deep. The database refuses it instead: src/main/preview.ts runs each
// batch through INSERT ... EXEC, inside which SQL Server allows no ROLLBACK, and no COMMIT but of
// a transaction the batch began itself.
//
// That leaves a script whose BEGIN TRANSACTION and COMMIT are batches of their own (Susun's own
// scripts, EF Core's). A batch is one of those only if nothing else is in it: taking out `--`
// comments (to the first line break of either kind, so none can hide more) must leave the
// keywords and nothing more. No block comment, string or name: those are run as any batch, and
// the database refuses them. The preview then sends its own BEGIN TRANSACTION or COMMIT, not the
// script's text.
const BEGIN_ONLY = /^\s*begin\s+tran(?:saction)?\s*;?\s*$/i
const COMMIT_ONLY = /^\s*commit(?:\s+(?:tran|transaction|work))?\s*;?\s*$/i

function tsqlKind(sql: string): 'begin' | 'commit' | undefined {
  const bare = sql.replace(/--[^\r\n]*/g, ' ')
  if (BEGIN_ONLY.test(bare)) return 'begin'
  if (COMMIT_ONLY.test(bare)) return 'commit'
  return undefined
}

// T-SQL without what isn't code: comments (which nest), strings and quoted names become a space.
function tsqlCode(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? sql.length : end
    } else if (sql.startsWith('/*', i)) {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        const opens = sql.startsWith('/*', i)
        const closes = sql.startsWith('*/', i)
        if (opens) depth++
        if (closes) depth--
        i += opens || closes ? 2 : 1
      }
      out += ' '
    } else if (c === "'" || c === '"' || c === '[') {
      const close = c === '[' ? ']' : c
      i++
      while (i < sql.length) {
        if (sql[i] === close) {
          // Doubled, it is the character itself.
          if (sql[i + 1] === close) i += 2
          else break
        } else i++
      }
      i++
      out += ' '
    } else {
      out += c
      i++
    }
  }
  return out
}

// Whether a batch has a USE statement. Inside INSERT ... EXEC a USE lasts only to the end of its
// batch, and the preview reads the connection's own database either way, so the picture would be
// of the wrong one. This is for the picture's sake, not safety, so a rough reading will do: the
// word, other than in a hint (`option (use hint (...))`, `use plan`).
function changesDatabase(sql: string): boolean {
  const code = tsqlCode(sql)
  for (const word of code.matchAll(/[a-z_@#$][a-z0-9_@#$]*/gi)) {
    if (word[0].toLowerCase() !== 'use') continue
    const before = code.slice(0, word.index).trimEnd().at(-1)
    if (before !== '(' && before !== ',') return true
  }
  return false
}

// Which of a script's statements a preview runs, or an Error saying why it can't be previewed.
export function planPreview(type: DbType, statements: string[]): PreviewPlan {
  if (type === 'mysql') throw new Error(MYSQL_REFUSAL)
  // SQLite and Postgres read a statement only up to a NUL, so `rollback --`, a NUL, a line break
  // and `to a` is a plain ROLLBACK to them and a ROLLBACK TO here.
  if (statements.some((sql) => sql.includes('\0'))) throw new Error(NUL_REFUSAL)
  if (type === 'mssql') {
    const run: PreviewPlan['run'] = []
    let depth = 0
    for (const [statement, sql] of statements.entries()) {
      const kind = tsqlKind(sql)
      if (kind === 'begin') depth++
      else if (kind === 'commit') {
        if (depth === 0) throw new Error(COMMIT_REFUSAL)
        depth--
      } else if (changesDatabase(sql)) throw new Error(USE_REFUSAL)
      run.push(kind ? { sql, statement, kind } : { sql, statement })
    }
    return { run, left: 0, foreignKeysOff: false }
  }
  const run: PreviewPlan['run'] = []
  let left = 0
  let depth = 0
  let foreignKeysOff = false
  for (const [statement, sql] of statements.entries()) {
    const [first, second, third] = firstWords(sql, 3, type)
    if (first === 'BEGIN' || (first === 'START' && second === 'TRANSACTION')) {
      depth++
      left++
      continue
    }
    if ((first === 'COMMIT' && second !== 'PREPARED') || first === 'END') {
      if (depth === 0) throw new Error(COMMIT_REFUSAL)
      depth--
      left++
      continue
    }
    // ROLLBACK [WORK | TRANSACTION] TO a savepoint stays inside the transaction.
    const toSavepoint =
      second === 'TO' || ((second === 'WORK' || second === 'TRANSACTION') && third === 'TO')
    if (first === 'ABORT' || (first === 'ROLLBACK' && !toSavepoint)) {
      throw new Error(ROLLBACK_REFUSAL)
    }
    if ((first === 'PREPARE' && second === 'TRANSACTION') || second === 'PREPARED') {
      throw new Error(PREPARED_REFUSAL)
    }
    if (type === 'sqlite' && first === 'PRAGMA' && !PRAGMAS.has(second ?? '')) {
      throw new Error(PRAGMA_REFUSAL)
    }
    if (
      type === 'sqlite' &&
      depth === 0 &&
      /^\s*pragma\s+foreign_keys\s*=\s*(off|0|false|no)\b/i.test(sql)
    ) {
      foreignKeysOff = true
    }
    const own = type === 'postgres' ? savepointSql(sql) : undefined
    run.push(own ? { sql, statement, own } : { sql, statement })
  }
  return { run, left, foreignKeysOff }
}

// The names a script uses, in lower case: every word, and what is inside quotes of any kind.
// A table whose name is among them may be one the script changes.
export function namesIn(sql: string): Set<string> {
  const names = new Set<string>()
  for (const [word] of sql.matchAll(/[\p{L}_][\p{L}\p{N}_$#@]*/gu)) names.add(word.toLowerCase())
  for (const [, , name] of sql.matchAll(/(["`])((?:(?!\1).)+)\1/g)) names.add(name.toLowerCase())
  for (const [, name] of sql.matchAll(/\[([^\]]+)\]/g)) names.add(name.toLowerCase())
  return names
}
