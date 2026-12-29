import { qualifiedName, quoteIdent } from './sql'
import type { DbType, TableRef } from './types'

// Rows as the text of a file: CSV, JSON or SQL INSERTs. Pure, with unit tests in export.test.ts.
// The text is made a batch of rows at a time, so a table of any size can be written as it is read.

export const EXPORT_FORMATS = ['csv', 'json', 'sql'] as const

export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export const EXPORT_LABELS: Record<ExportFormat, string> = {
  csv: 'CSV',
  json: 'JSON',
  sql: 'SQL inserts'
}

// What an export came to. `truncated` says rows were left out, and `rows` is then how many were
// written.
export interface ExportResult {
  path: string
  rows: number
  truncated?: boolean
}

// How far an export under way is.
export interface ExportProgress {
  id: string
  rows: number
}

export interface ExportOptions {
  // Whose SQL the INSERTs are written in, and how bytes are spelled.
  type: DbType
  // The table the INSERTs name; rows that aren't one table's get a stand-in name.
  table?: TableRef
}

// The parts of a file, in order: `start` once, `rows` for each batch, `end` once.
export interface ExportWriter {
  start(columns: string[]): string
  rows(rows: unknown[][]): string
  end(): string
}

// The name INSERTs use for rows that came from a query rather than a table.
export const STAND_IN_TABLE = 'table_name'

// How many rows one INSERT statement carries.
const ROWS_PER_INSERT = 100

export function exportWriter(format: ExportFormat, options: ExportOptions): ExportWriter {
  switch (format) {
    case 'csv':
      return csvWriter(options.type)
    case 'json':
      return jsonWriter(options.type)
    case 'sql':
      return sqlWriter(options)
  }
}

// Each column's key: its name, or for a repeated name (`select a.id, b.id`) the name with the next
// free suffix: `id`, `id_2`.
export function uniqueKeys(columns: string[]): string[] {
  const taken = new Set(columns)
  const seen = new Set<string>()
  return columns.map((name) => {
    if (!seen.has(name)) {
      seen.add(name)
      return name
    }
    let n = 2
    while (taken.has(`${name}_${n}`)) n++
    taken.add(`${name}_${n}`)
    return `${name}_${n}`
  })
}

function hexDigits(bytes: Uint8Array): string {
  let digits = ''
  for (const b of bytes) digits += b.toString(16).padStart(2, '0')
  return digits
}

// Bytes as the database itself prints them: `\x…` on Postgres, `0x…` elsewhere.
function bytesText(type: DbType, bytes: Uint8Array): string {
  return `${type === 'postgres' ? '\\x' : '0x'}${hexDigits(bytes)}`
}

// A value as text, for CSV. JSON columns arrive parsed, so they are written back as JSON.
function text(type: DbType, value: unknown): string {
  if (value instanceof Uint8Array) return bytesText(type, value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value as string | number | bigint | boolean)
}

// RFC 4180: a field with a comma, a quote or a line break is quoted, its quotes doubled. So is one
// with a space at either end, which some readers would trim, and an empty string, which then
// differs from NULL (an empty field), as in Postgres's COPY.
function csvField(type: DbType, value: unknown): string {
  if (value === null || value === undefined) return ''
  const field = text(type, value)
  if (field === '' || /[",\r\n]|^\s|\s$/.test(field)) return `"${field.replaceAll('"', '""')}"`
  return field
}

function csvWriter(type: DbType): ExportWriter {
  const line = (values: unknown[]): string => `${values.map((v) => csvField(type, v)).join(',')}\n`
  return {
    start: (columns) => line(columns),
    rows: (rows) => rows.map(line).join(''),
    end: () => ''
  }
}

// A value as JSON can hold it, without losing what it is: JSON has no NaN or Infinity (stringify
// would print them as null, which reads as NULL), no bigint and no bytes.
function jsonValue(type: DbType, value: unknown): unknown {
  if (value === undefined) return null
  if (value instanceof Uint8Array) return bytesText(type, value)
  if (value instanceof Date) return value.toJSON()
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  return value
}

// An array of objects, one row to a line. Each object is written key by key rather than from an
// object, which would move integer-like names (`select 1 as "2", 2 as "1"`) to the front.
function jsonWriter(type: DbType): ExportWriter {
  let keys: string[] = []
  let written = 0
  return {
    start(columns) {
      keys = uniqueKeys(columns).map((k) => JSON.stringify(k))
      return '['
    },
    rows(rows) {
      let out = ''
      for (const row of rows) {
        const pairs = keys.map((key, i) => `${key}: ${JSON.stringify(jsonValue(type, row[i]))}`)
        out += `${written++ === 0 ? '\n' : ',\n'}  { ${pairs.join(', ')} }`
      }
      return out
    },
    end: () => (written === 0 ? ']\n' : '\n]\n')
  }
}

// A string literal. MySQL also reads a backslash as an escape (unless its NO_BACKSLASH_ESCAPES
// mode is on), so there it is doubled too.
// SQL Server's N'...' keeps characters outside the database's code page.
function sqlString(type: DbType, value: string): string {
  const escaped = value.replaceAll("'", "''")
  if (type === 'mssql') return `N'${escaped}'`
  return `'${type === 'mysql' ? escaped.replaceAll('\\', '\\\\') : escaped}'`
}

// A value as a literal the database reads back as the same value. Numbers too big for a JS
// number, dates and decimals arrive as strings and stay quoted, which every database converts.
export function sqlLiteral(type: DbType, value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : sqlString(type, String(value))
  }
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'boolean') {
    return type === 'postgres' ? String(value) : value ? '1' : '0'
  }
  if (value instanceof Uint8Array) {
    if (type === 'mssql') return `0x${hexDigits(value)}`
    return type === 'postgres' ? `'\\x${hexDigits(value)}'` : `X'${hexDigits(value)}'`
  }
  if (value instanceof Date) return sqlString(type, value.toISOString())
  if (typeof value === 'object') return sqlString(type, JSON.stringify(value))
  return sqlString(type, value as string)
}

function sqlWriter({ type, table }: ExportOptions): ExportWriter {
  let insert = ''
  return {
    start(columns) {
      const name = table ? qualifiedName(type, table) : quoteIdent(type, STAND_IN_TABLE)
      insert = `insert into ${name} (${columns.map((c) => quoteIdent(type, c)).join(', ')}) values\n`
      return ''
    },
    rows(rows) {
      let out = ''
      for (let from = 0; from < rows.length; from += ROWS_PER_INSERT) {
        const tuples = rows
          .slice(from, from + ROWS_PER_INSERT)
          .map((row) => `  (${row.map((v) => sqlLiteral(type, v)).join(', ')})`)
        out += `${insert}${tuples.join(',\n')};\n`
      }
      return out
    },
    end: () => ''
  }
}
