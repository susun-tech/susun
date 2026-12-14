import type { SQLConfig, SQLNamespace } from '@codemirror/lang-sql'
import type { DbType, TableInfo } from '@shared/types'

// Where tables have schemas, the one whose tables complete without its name.
const DEFAULT_SCHEMA: Partial<Record<DbType, string>> = { postgres: 'public', mssql: 'dbo' }

type Level = { [name: string]: SQLNamespace }

// lang-sql reads a dot in a name as a step into a schema, unless it is escaped.
const escapeDots = (name: string): string => name.replace(/\./g, '\\.')

// The connection's tables and views, for the query editor to complete: by name, and on Postgres and
// SQL Server also as schema.table. Columns aren't listed.
export function tableCompletions(
  type: DbType,
  tables: TableInfo[]
): Pick<SQLConfig, 'schema' | 'defaultSchema'> {
  const top: Level = {}
  const schemas = new Map<string, Level>()
  for (const table of tables) {
    if (table.schema === undefined) {
      top[escapeDots(table.name)] = []
      continue
    }
    let level = schemas.get(table.schema)
    if (!level) {
      level = {}
      schemas.set(table.schema, level)
      top[escapeDots(table.schema)] = level
    }
    level[escapeDots(table.name)] = []
  }
  const fallback = DEFAULT_SCHEMA[type]
  return {
    schema: top,
    defaultSchema: fallback !== undefined && schemas.has(fallback) ? fallback : undefined
  }
}
