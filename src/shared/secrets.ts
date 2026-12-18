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

const LITERAL = [
  String.raw`(?:[EeNnXxBb]|[Uu]&)?'(?:[^'\\]|\\[\s\S]|'')*'`,
  String.raw`(?:[EeNnXxBb]|[Uu]&)?"(?:[^"\\]|\\[\s\S]|"")*"`,
  String.raw`\$(?<tag>[A-Za-z_]\w*)?\$[\s\S]*?\$\k<tag>\$`,
  String.raw`0x[0-9A-Fa-f]+`
].join('|')

const AFTER = [
  String.raw`\bset\s+password\s+for\s+[^=;]*=\s*`,
  String.raw`\bpassword\b\s*(?:=\s*)?(?:\(\s*)?`,
  String.raw`\bidentified\s+(?:with\s+\w+\s+)?by\s+`
]

const PATTERN = new RegExp(`(${AFTER.join('|')})(?:${LITERAL})`, 'gi')

export const HIDDEN = "'•••'"

export function hidePasswords(sql: string): string {
  return sql.replace(PATTERN, (_whole, before: string) => `${before}${HIDDEN}`)
}

// Whether the SQL sets or names a password (what hidePasswords hides). A database's error about
// such a statement may quote it, password and all, so the error is left out too.
export function holdsPassword(sql: string): boolean {
  return hidePasswords(sql) !== sql
}

// What an AI app is told of an error it isn't given.
export const PASSWORD_ERROR =
  'It failed. The error is left out, since the statement holds a password the error may quote.'
