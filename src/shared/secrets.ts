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

const AFTER = [
  String.raw`\b${word('set')}\s+${word('password')}\s+${word('for')}\s+[^=;]*=\s*`,
  String.raw`\b${word('password')}\b\s*(?:=\s*)?(?:\(\s*)?`,
  String.raw`\b${word('identified')}\s+(?:${word('with')}\s+\w+\s+)?${word('by')}\s+`
]

const PATTERN = new RegExp(`(${AFTER.join('|')})(?:${LITERAL})`, 'g')

export const HIDDEN = "'•••'"

export function hidePasswords(sql: string): string {
  return sql.replace(PATTERN, (_whole, before: string) => `${before}${HIDDEN}`)
}

// Whether the SQL may hold a password: it says PASSWORD or IDENTIFIED anywhere. Looser than
// hidePasswords on purpose: a database's error about such a statement may quote it, password and
// all, so the error is left out even where hidePasswords found nothing it could read.
export function holdsPassword(sql: string): boolean {
  return /\b(?:password|identified)\b/i.test(sql)
}

// What an AI app is told of an error it isn't given.
export const PASSWORD_ERROR =
  'It failed. The error is left out, since the statement holds a password the error may quote.'
