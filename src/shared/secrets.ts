// Passwords in SQL, hidden before the SQL goes to an AI app (src/renderer/src/features/agent):
// the history, a saved query or a tab may hold a statement that sets one. The literal after
// PASSWORD (Postgres's roles, SQL Server's logins, MySQL's SET PASSWORD [FOR user] and
// PASSWORD()), or a column named password set or compared to one, or IDENTIFIED [WITH plugin]
// BY (MySQL) becomes '•••'. A string in single or double quotes, with
// Postgres's E or SQL Server's N before it, doubled quotes or backslashes inside.

const LITERAL = String.raw`(?:[EeNn])?(?:'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*")`

const AFTER = [
  String.raw`\bset\s+password\s+for\s+[^=;]*=\s*`,
  String.raw`\bpassword\s*(?:=\s*)?(?:\(\s*)?`,
  String.raw`\bidentified\s+(?:with\s+\w+\s+)?by\s+`
]

const PATTERN = new RegExp(`(${AFTER.join('|')})${LITERAL}`, 'gi')

export const HIDDEN = "'•••'"

export function hidePasswords(sql: string): string {
  return sql.replace(PATTERN, (_, before: string) => `${before}${HIDDEN}`)
}
