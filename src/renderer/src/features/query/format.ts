import {
  formatDialect,
  mysql,
  postgresql,
  sqlite,
  transactsql,
  type DialectOptions
} from 'sql-formatter'
import { splitStatements } from '@shared/split'
import type { DbType } from '@shared/types'

const DIALECTS: Record<DbType, DialectOptions> = {
  postgres: postgresql,
  mysql,
  mssql: transactsql,
  sqlite
}

export interface TextChange {
  from: number
  to: number
  insert: string
}

export interface Reformatted {
  // What to replace in the script, in order. None if it is already laid out this way.
  changes: TextChange[]
  // The lines of the statements the formatter couldn't read, which are left as they are.
  failed: number[]
}

// Lays a script's statements out again: a clause to a line, its parts indented under it, and
// keywords in capitals if `capitals` (the `capitalizeKeywords` setting; else as typed). A statement
// at a time, as Susun's own splitter finds them, so what lies between them (comments, MySQL's
// DELIMITER lines, SQL Server's GO) stays as it is: given a whole script, the formatter takes
// `DELIMITER //` for SQL and breaks it. Two statements sharing a line get a blank line between.
export function reformat(sql: string, type: DbType, capitals: boolean): Reformatted {
  const changes: TextChange[] = []
  const failed: number[] = []
  const statements = splitStatements(sql, type)
  for (const [i, statement] of statements.entries()) {
    let text: string
    try {
      text = formatDialect(statement.sql, {
        dialect: DIALECTS[type],
        tabWidth: 2,
        keywordCase: capitals ? 'upper' : 'preserve'
      })
    } catch {
      failed.push(statement.line)
      continue
    }
    if (text !== statement.sql)
      changes.push({ from: statement.from, to: statement.to, insert: text })
    const next = statements[i + 1]
    if (!next) continue
    const gap = sql.slice(statement.to, next.from)
    if (!gap.includes('\n')) {
      changes.push({ from: statement.to, to: next.from, insert: `${gap.trimEnd()}\n\n` })
    }
  }
  return { changes, failed }
}

// The script with the changes made, for tests and anything without an editor.
export function applyChanges(sql: string, changes: TextChange[]): string {
  let out = ''
  let at = 0
  for (const change of changes) {
    out += sql.slice(at, change.from) + change.insert
    at = change.to
  }
  return out + sql.slice(at)
}
