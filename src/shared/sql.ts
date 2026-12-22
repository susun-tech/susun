import type { DbType, TableInfo, TableRef } from './types'

// A name as an identifier: in double quotes (Postgres, SQLite), backticks (MySQL) or brackets
// (SQL Server, where double quotes depend on a setting), with the closing character doubled
// inside, so any name works, keywords and odd characters included.
export function quoteIdent(type: DbType, name: string): string {
  if (type === 'mssql') return `[${name.replaceAll(']', ']]')}]`
  const q = type === 'mysql' ? '`' : '"'
  return q + name.replaceAll(q, q + q) + q
}

// What starts a transaction: SQL Server's BEGIN alone opens a block instead.
export function beginSql(type: DbType): string {
  return type === 'mssql' ? 'begin transaction' : 'begin'
}

// The table as SQL names it: `schema.table` when it has a schema (Postgres), else `table`.
export function qualifiedName(type: DbType, table: TableRef): string {
  const name = quoteIdent(type, table.name)
  return table.schema ? `${quoteIdent(type, table.schema)}.${name}` : name
}

// How many rows "Select top" and "View data" ask for.
export const SELECT_TOP_ROWS = 100

export function selectTopSql(type: DbType, table: TableRef): string {
  if (type === 'mssql') return `select top ${SELECT_TOP_ROWS} * from ${qualifiedName(type, table)};`
  return `select * from ${qualifiedName(type, table)} limit ${SELECT_TOP_ROWS};`
}

export function dropSql(type: DbType, table: TableInfo): string {
  return `drop ${table.type === 'view' ? 'view' : 'table'} ${qualifiedName(type, table)};`
}

// Empties a table. SQLite has no TRUNCATE; a DELETE without WHERE does the same there.
export function truncateSql(type: DbType, table: TableRef): string {
  const name = qualifiedName(type, table)
  return type === 'sqlite' ? `delete from ${name};` : `truncate table ${name};`
}

// The table tab's filter: one condition on one column.
export const FILTER_OPERATORS = [
  '=',
  '<>',
  '<',
  '>',
  '<=',
  '>=',
  'contains',
  'starts with',
  'is null',
  'is not null'
] as const

export type FilterOperator = (typeof FILTER_OPERATORS)[number]

export interface Filter {
  column: string
  operator: FilterOperator
  // Unused by `is null` and `is not null`.
  value: string
}

export function takesValue(operator: FilterOperator): boolean {
  return operator !== 'is null' && operator !== 'is not null'
}

export interface Order {
  column: string
  direction: 'asc' | 'desc'
}

// A statement and its parameters, in placeholder order.
export interface Parameterized {
  sql: string
  params: unknown[]
}

// Numbers placeholders as they're used: `$1, $2` on Postgres, `@p1, @p2` on SQL Server, `?` on
// MySQL and SQLite.
export function placeholders(type: DbType): () => string {
  let n = 0
  return () => (type === 'postgres' ? `$${++n}` : type === 'mssql' ? `@p${++n}` : '?')
}

// A column as text, so `contains` works on numbers and dates too.
function asText(type: DbType, column: string): string {
  if (type === 'postgres') return `${column}::text`
  if (type === 'mssql') return `cast(${column} as nvarchar(max))`
  return type === 'mysql' ? `cast(${column} as char)` : `cast(${column} as text)`
}

// `%` and `_` in a LIKE pattern match literally, escaped with `!` (the same escape on every
// database; a backslash means something else in a MySQL string).
// SQL Server's LIKE also reads `[` as the start of a set.
function likeLiteral(type: DbType, value: string): string {
  return value.replace(type === 'mssql' ? /[!%_[]/g : /[!%_]/g, '!$&')
}

function condition(type: DbType, filter: Filter, next: () => string, params: unknown[]): string {
  const column = quoteIdent(type, filter.column)
  switch (filter.operator) {
    case 'is null':
    case 'is not null':
      return `${column} ${filter.operator}`
    case 'contains':
    case 'starts with': {
      const pattern = `${filter.operator === 'contains' ? '%' : ''}${likeLiteral(type, filter.value)}%`
      params.push(pattern)
      // Case-insensitive everywhere: MySQL's and SQLite's LIKE already are, Postgres's isn't.
      const like = type === 'postgres' ? 'ilike' : 'like'
      return `${asText(type, column)} ${like} ${next()} escape '!'`
    }
    default:
      params.push(filter.value)
      return `${column} ${filter.operator} ${next()}`
  }
}

function whereClause(
  type: DbType,
  filter: Filter | undefined,
  next: () => string,
  params: unknown[]
): string {
  return filter ? ` where ${condition(type, filter, next, params)}` : ''
}

function orderClause(type: DbType, order: Order[]): string {
  return order.length
    ? ` order by ${order.map((o) => `${quoteIdent(type, o.column)} ${o.direction}`).join(', ')}`
    : ''
}

// One page of a table's rows, filtered and in order.
export function selectPageSql(
  type: DbType,
  table: TableRef,
  page: { filter?: Filter; order: Order[]; limit: number; offset: number }
): Parameterized {
  const all = selectAllSql(type, table, page)
  if (type === 'mssql') {
    // OFFSET needs an ORDER BY; without one the rows are in no particular order, as elsewhere.
    const order = page.order.length ? '' : ' order by (select null)'
    return {
      sql: `${all.sql}${order} offset ${page.offset} rows fetch next ${page.limit} rows only`,
      params: all.params
    }
  }
  return { sql: `${all.sql} limit ${page.limit} offset ${page.offset}`, params: all.params }
}

// Every row of a table that passes the filter, in order: what an export reads.
export function selectAllSql(
  type: DbType,
  table: TableRef,
  rows: { filter?: Filter; order?: Order[] } = {}
): Parameterized {
  const params: unknown[] = []
  const where = whereClause(type, rows.filter, placeholders(type), params)
  const sql = `select * from ${qualifiedName(type, table)}${where}${orderClause(type, rows.order ?? [])}`
  return { sql, params }
}

export function countSql(type: DbType, table: TableRef, filter?: Filter): Parameterized {
  const params: unknown[] = []
  const where = whereClause(type, filter, placeholders(type), params)
  return { sql: `select count(*) from ${qualifiedName(type, table)}${where}`, params }
}

// One statement of a table tab's Save, which adds, changes or deletes exactly one row. `row` is what
// to call that row in an error: “New row 2”, “Row id = 7”.
export interface RowChange extends Parameterized {
  kind: 'insert' | 'update' | 'delete'
  row: string
}

// Adds one row. Columns left out get their default; with none given, the row is all defaults.
export function insertRowSql(
  type: DbType,
  table: TableRef,
  values: { column: string; value: unknown }[]
): Parameterized {
  const into = `insert into ${qualifiedName(type, table)}`
  if (values.length === 0) {
    return { sql: `${into} ${type === 'mysql' ? '() values ()' : 'default values'}`, params: [] }
  }
  const next = placeholders(type)
  const names = values.map((v) => quoteIdent(type, v.column)).join(', ')
  return {
    sql: `${into} (${names}) values (${values.map(() => next()).join(', ')})`,
    params: values.map((v) => v.value)
  }
}

// Deletes one row, found by its primary key.
export function deleteRowSql(
  type: DbType,
  table: TableRef,
  key: { column: string; value: unknown }[]
): Parameterized {
  const next = placeholders(type)
  const where = key.map((k) => `${quoteIdent(type, k.column)} = ${next()}`)
  return {
    sql: `delete from ${qualifiedName(type, table)} where ${where.join(' and ')}`,
    params: key.map((k) => k.value)
  }
}

// Changes one row, found by its primary key.
export function updateRowSql(
  type: DbType,
  table: TableRef,
  changes: { column: string; value: unknown }[],
  key: { column: string; value: unknown }[]
): Parameterized {
  const next = placeholders(type)
  const params: unknown[] = []
  const set = changes.map((c) => {
    params.push(c.value)
    return `${quoteIdent(type, c.column)} = ${next()}`
  })
  const where = key.map((k) => {
    params.push(k.value)
    return `${quoteIdent(type, k.column)} = ${next()}`
  })
  return {
    sql: `update ${qualifiedName(type, table)} set ${set.join(', ')} where ${where.join(' and ')}`,
    params
  }
}
