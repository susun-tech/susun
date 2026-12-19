import type { DbType } from './types'
import { splitStatements } from './split'

// Passwords in SQL, hidden before the SQL goes to an AI app (src/renderer/src/features/agent):
// the history, a saved query or a tab may hold a statement that sets one. The literal after
// PASSWORD (Postgres's roles, SQL Server's logins, MySQL's SET PASSWORD [FOR user] and
// PASSWORD()), or a column named password set or compared to one, or IDENTIFIED [WITH plugin]
// BY (MySQL) becomes '•••'.
//
// A literal is any way the databases write one: a string in single or double quotes with E, N,
// X, B or U& before it, a Postgres dollar-quoted string, or a 0x number. Inside a quoted string
// a backslash is taken as an escape and a doubled quote as a quote, whichever the database: where
// the database reads a backslash as itself, that can only make the hidden part longer.

// A tag's letters, as Postgres allows: a letter, an underscore or any character past ASCII first.
const TAG = String.raw`[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*`

const LITERAL = [
  String.raw`(?:[EeNnXxBb]|[Uu]&)?'(?:[^'\\]|\\[\s\S]|'')*'`,
  String.raw`(?:[EeNnXxBb]|[Uu]&)?"(?:[^"\\]|\\[\s\S]|"")*"`,
  // Case-sensitive, as Postgres reads the tags: the pattern takes no `i` flag.
  String.raw`\$(?<tag>${TAG})?\$[\s\S]*?\$\k<tag>\$`,
  String.raw`0x[0-9A-Fa-f]+`,
  // A string that is never closed (a statement cut short, or one that fails to parse and whose
  // error may quote it): all the rest.
  String.raw`(?:[EeNnXxBb]|[Uu]&)?['"][\s\S]*$`,
  String.raw`\$(?:${TAG})?\$[\s\S]*$`
].join('|')

// A keyword in any case, spelled out: the pattern can't take the `i` flag, which would make the
// dollar quotes' tags match in any case too.
const word = (w: string): string => w.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)

// What may stand between a keyword and the value: spaces, and comments of either kind.
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|--[^\n]*(?:\n|$))*`

const AFTER = [
  String.raw`\b${word('set')}${GAP}${word('password')}${GAP}${word('for')}\s+[^=;]*=${GAP}`,
  String.raw`\b(?:(?:${word('old_')})?${word('password')}|${word('pwd')})\b${GAP}(?:=${GAP})?(?:\(${GAP})?`,
  String.raw`\b${word('identified')}${GAP}(?:${word('with')}${GAP}\w+${GAP})?${word('by')}(?=\s|/\*|--)${GAP}`
]

const PATTERN = new RegExp(`(${AFTER.join('|')})(?:${LITERAL})`, 'g')

// A value written bare after password= or pwd=, as in a connection string inside a string
// (dblink's, a foreign server's options, ODBC's): ODBC's {…} whole, a }} inside it being a }
// as ODBC reads it, or else up to the next space,
// quote, semicolon, comma or ampersand, brackets and all. Not MySQL's PASSWORD('…') or
// OLD_PASSWORD('…'), whose argument PATTERN has hidden.
const BARE =
  /\b((?:password|pwd)\s*=\s*)(?!['"$])(?!(?:old_)?password\s*\()(?:\{(?:[^}]|\}\})*\}?|[^\s;'"&,]+)/gi

export const HIDDEN = "'•••'"

export function hidePasswords(sql: string): string {
  return sql
    .replace(PATTERN, (_whole, before: string) => `${before}${HIDDEN}`)
    .replace(BARE, (_whole, before: string) => `${before}•••`)
}

// Whether the SQL may hold a secret: it says PASSWORD, PWD, IDENTIFIED, SECRET or CREDENTIAL
// anywhere, or has a URL with a user and password in it. Looser than hidePasswords on purpose:
// what it flags is left out or stubbed, and an error about it is never given.
const MENTIONS = /\b(?:(?:old_)?password|passwd|pwd|identified|secret|credentials?)\b/i
const URL_CREDENTIALS = /\b[a-z][\w+.-]*:\/\/[^\s/:@'"]*:[^\s@'"/]+@/i

export function mentionsSecret(sql: string): boolean {
  return MENTIONS.test(sql) || URL_CREDENTIALS.test(sql)
}

// What stands in for a statement left out: its first words, up to the first that isn't a plain
// keyword or name, so nothing of a value is kept.
export function secretStub(statement: string): string {
  const words: string[] = []
  for (const word of statement.trim().split(/\s+/)) {
    if (words.length === 3 || !/^[A-Za-z_][\w.]*$/.test(word) || mentionsSecret(word)) break
    words.push(word)
  }
  return `${words.join(' ')} … -- left out: it mentions a password or secret`
}

// The SQL as it goes to the model, statement by statement (split as the database splits it).
function eachStatement(sql: string, type: DbType, change: (statement: string) => string): string {
  if (!mentionsSecret(sql)) return sql
  const statements = splitStatements(sql, type)
  if (statements.length === 0) return change(sql)
  return statements.map((s) => change(s.sql)).join(type === 'mssql' ? '\nGO\n' : ';\n')
}

// For SQL an AI app is given in bulk (the history, saved queries): a statement that mentions a
// secret is left out whole, a stub in its place. Nothing is guessed at.
export function leaveOutSecrets(sql: string, type: DbType): string {
  return eachStatement(sql, type, (s) => (mentionsSecret(s) ? secretStub(s) : s))
}

// For SQL the user pointed the AI app at (a tab, a view or routine): a statement that mentions a
// secret keeps its words with the values hidden, but only where hidePasswords left no literal
// and no URL credentials standing; otherwise it is left out, a stub in its place.
export function hideSecrets(sql: string, type: DbType): string {
  return eachStatement(sql, type, (s) => {
    if (!mentionsSecret(s)) return s
    const hidden = hidePasswords(s)
    const rest = hidden.replaceAll(HIDDEN, '').replaceAll('•••', '')
    const sure = !/['"$]/.test(rest) && !URL_CREDENTIALS.test(rest) && !/\bsecret\b/i.test(rest)
    return sure ? hidden : secretStub(s)
  })
}

// Kept for an error's sake: whether a statement's error may quote a secret, so is left out.
export const holdsPassword = mentionsSecret

// What an AI app is told of an error it isn't given.
export const PASSWORD_ERROR =
  'It failed. The error is left out, since the statement mentions a password or secret the error may quote.'

// An error's line with the values the database quotes from a row taken out: MySQL's duplicate
// entry and incorrect value, SQL Server's duplicate key value. (Postgres puts them on a line of
// their own, which is never given.)
export function scrubError(line: string): string {
  return line
    .replace(/(Duplicate entry )'(?:[^'\\]|\\.|'')*'/gi, "$1'…'")
    .replace(/(value:? )'(?:[^'\\]|\\.|'')*'/gi, "$1'…'")
    .replace(/(duplicate key value is )\((?:[^()]|\([^()]*\))*\)/gi, '$1(…)')
}
