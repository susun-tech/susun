import { planScript } from './ddl'
import { sqlLiteral } from './export'
import type { Parameterized, RowChange } from './sql'
import type { DbType } from './types'

// A placeholder, or a quoted name, which may hold what looks like one.
const TOKEN = /"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\]|\$\d+|@p\d+|\?/g

// A statement of a table tab's Save with its values written in. Only for those (sql.ts), whose
// placeholders are in order and which quote nothing but names.
function withValues(type: DbType, { sql, params }: Parameterized): string {
  let n = 0
  return sql.replace(TOKEN, (token) =>
    '"`['.includes(token[0]) ? token : sqlLiteral(type, params[n++])
  )
}

// What a table tab's Save does, as a script to read. Save itself sends the values apart from the
// SQL and checks that each statement touched one row (`applyChanges`).
export function saveScript(type: DbType, changes: RowChange[]): string {
  const statements = changes.map((change) => withValues(type, change))
  return planScript({ statements, transaction: true, notes: [] }, type)
}
