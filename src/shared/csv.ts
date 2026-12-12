import { placeholders, qualifiedName, quoteIdent, type Parameterized } from './sql'
import type { DbType, TableRef } from './types'

// Reading a CSV file into a table's rows. Pure, with unit tests in csv.test.ts. The file is
// parsed as it is read, a piece at a time, so its size doesn't matter.

// The characters a file's fields may be separated by.
export const CSV_DELIMITERS = [',', ';', '\t', '|'] as const

export type CsvDelimiter = (typeof CSV_DELIMITERS)[number]

export const DELIMITER_LABELS: Record<CsvDelimiter, string> = {
  ',': 'Comma',
  ';': 'Semicolon',
  '\t': 'Tab',
  '|': 'Pipe'
}

// A field as read: its text, or null for an empty field without quotes. Export writes NULL as an
// empty field and an empty string as `""`, so a file Susun exported comes back as it was.
export type CsvField = string | null

export interface CsvRecord {
  fields: CsvField[]
  // The line of the file the record starts on, from 1.
  line: number
}

// Parses CSV as RFC 4180 describes it, given a piece at a time: fields in double quotes may hold
// the delimiter, line breaks and doubled quotes; records end at CRLF, LF or CR. A byte order mark
// at the start is dropped, and blank lines are skipped. A quote inside a field without quotes is
// kept as it is, as is text after a closing quote, rather than refusing a file a spreadsheet
// would open.
export class CsvParser {
  private fields: CsvField[] = []
  private field = ''
  // The current field began with a quote; `inQuotes` says whether it is still open.
  private quoted = false
  private inQuotes = false
  // A quote was just read inside a quoted field: the next character says whether it closed it.
  private quotePending = false
  // A CR ended the last record, so an LF right after it is part of the same line break.
  private afterCr = false
  // The last character inside quotes was a CR, so an LF after it doesn't start another line.
  private quotedCr = false
  private started = false
  private line = 1
  private recordLine = 1

  constructor(private readonly delimiter: CsvDelimiter) {}

  // The records completed by this piece of text.
  push(text: string): CsvRecord[] {
    const records: CsvRecord[] = []
    let i = 0
    if (!this.started && text.length > 0) {
      this.started = true
      if (text.charCodeAt(0) === 0xfeff) i = 1
    }
    for (; i < text.length; i++) {
      const c = text[i]
      if (this.afterCr) {
        this.afterCr = false
        if (c === '\n') continue
      }
      if (this.inQuotes) {
        if (this.quotePending) {
          this.quotePending = false
          if (c === '"') {
            this.field += '"'
            continue
          }
          this.inQuotes = false
          // Falls through: `c` is read as outside the quotes.
        } else if (c === '"') {
          this.quotePending = true
          continue
        } else {
          if (c === '\r' || (c === '\n' && !this.quotedCr)) this.line++
          this.quotedCr = c === '\r'
          this.field += c
          continue
        }
      }
      if (c === this.delimiter) {
        this.endField()
      } else if (c === '\n' || c === '\r') {
        this.endRecord(records)
        this.line++
        this.recordLine = this.line
        if (c === '\r') this.afterCr = true
      } else if (c === '"' && this.field === '' && !this.quoted) {
        this.quoted = true
        this.inQuotes = true
      } else {
        this.field += c
      }
    }
    return records
  }

  // The last record, if the file doesn't end with a line break. Throws if a quote was left open.
  end(): CsvRecord[] {
    if (this.inQuotes && !this.quotePending) {
      throw new Error(`The quote opened in the record on line ${this.recordLine} is never closed.`)
    }
    this.inQuotes = false
    this.quotePending = false
    const records: CsvRecord[] = []
    this.endRecord(records)
    return records
  }

  private endField(): void {
    this.quotedCr = false
    this.fields.push(this.quoted || this.field !== '' ? this.field : null)
    this.field = ''
    this.quoted = false
  }

  private endRecord(records: CsvRecord[]): void {
    const blank = this.fields.length === 0 && this.field === '' && !this.quoted
    if (!blank) {
      this.endField()
      records.push({ fields: this.fields, line: this.recordLine })
    }
    this.fields = []
    this.field = ''
    this.quoted = false
  }
}

// Parses a whole text (a test's, or the start of a file) into records.
export function parseCsv(text: string, delimiter: CsvDelimiter): CsvRecord[] {
  const parser = new CsvParser(delimiter)
  return [...parser.push(text), ...parser.end()]
}

// The delimiter the start of a file most likely uses: the one that splits its first lines into
// the same number of fields, the most fields, outside quotes. A comma when nothing does better.
export function guessDelimiter(sample: string): CsvDelimiter {
  let best: CsvDelimiter = ','
  let bestScore = 0
  for (const delimiter of CSV_DELIMITERS) {
    const parser = new CsvParser(delimiter)
    // The sample may end inside a record, so only whole ones count.
    const records = parser.push(sample).slice(0, 20)
    if (records.length === 0) records.push(...safeEnd(parser))
    const counts = records.map((r) => r.fields.length)
    if (counts.length === 0 || counts[0] < 2) continue
    const same = counts.filter((n) => n === counts[0]).length / counts.length
    const score = counts[0] * same
    if (score > bestScore) {
      bestScore = score
      best = delimiter
    }
  }
  return best
}

function safeEnd(parser: CsvParser): CsvRecord[] {
  try {
    return parser.end()
  } catch {
    return []
  }
}

// Which field of a record goes into each of the table's columns: `sources[i]` is the index of the
// field for `columns[i]`. A column the file doesn't fill is left out, so it gets its default.
export interface CsvMapping {
  columns: string[]
  sources: number[]
}

// The mapping to start from: with a header, each column takes the field of the same name (case
// aside); without, the fields go into the columns in order.
export function defaultMapping(
  tableColumns: string[],
  header: CsvField[] | null,
  fieldCount: number
): (number | null)[] {
  if (header) {
    const names = header.map((name) => (name ?? '').trim().toLowerCase())
    return tableColumns.map((column) => {
      const i = names.indexOf(column.toLowerCase())
      return i === -1 ? null : i
    })
  }
  return tableColumns.map((_, i) => (i < fieldCount ? i : null))
}

// The values of a record for the mapped columns, in their order.
export function mapRecord(record: CsvRecord, mapping: CsvMapping): CsvField[] {
  return mapping.sources.map((i) => record.fields[i] ?? null)
}

// The start of a file, split into records.
export interface CsvPreview {
  delimiter: CsvDelimiter
  // The first 50 records, or fewer.
  records: CsvField[][]
  // The file's size in bytes.
  size: number
}

// A file picked to import, and its start.
export interface CsvFile extends CsvPreview {
  path: string
  name: string
}

// What to import a file as.
export interface CsvImport {
  table: TableRef
  delimiter: CsvDelimiter
  // The first record names the fields, so it isn't a row.
  header: boolean
  mapping: CsvMapping
}

export interface ImportResult {
  rows: number
}

// How far an import under way is: rows inserted, and how much of the file (0 to 1) is read.
export interface ImportProgress {
  id: string
  rows: number
  fraction: number
}

// Whether a column holds booleans as numbers: MySQL's `boolean` is `tinyint(1)`, and SQLite
// stores whatever it is given in a column declared `boolean`.
function numericBoolean(type: DbType, dataType: string): boolean {
  if (type === 'mysql') return /^(tinyint\(1\)|bool(ean)?)(\s|$)/i.test(dataType)
  return type === 'sqlite' && /bool/i.test(dataType)
}

// A field as the column's database will take it. Postgres reads `true` and `false` itself; in
// MySQL's and SQLite's boolean columns they become 1 and 0 (a file exported from Postgres has
// them). Everything else goes as it is.
export function fieldFor(type: DbType, dataType: string, field: CsvField): CsvField {
  if (field === null || !numericBoolean(type, dataType)) return field
  const word = field.trim().toLowerCase()
  return word === 'true' ? '1' : word === 'false' ? '0' : field
}

// Most placeholders one statement takes. SQLite allows 32,766, Postgres and MySQL 65,535, SQL
// Server 2,100.
const MAX_PARAMS = 30000
const MSSQL_MAX_PARAMS = 2000

// How many rows one INSERT carries: 100, or fewer for a table so wide that 100 rows would take
// more placeholders than a statement may have.
export function rowsPerInsert(columnCount: number, type?: DbType): number {
  const max = type === 'mssql' ? MSSQL_MAX_PARAMS : MAX_PARAMS
  return Math.max(1, Math.min(100, Math.floor(max / Math.max(1, columnCount))))
}

// One INSERT of the rows into the columns, with every value a parameter. Values go as text, which
// each database converts to the column's type as it would a literal.
export function insertRowsSql(
  type: DbType,
  table: TableRef,
  columns: string[],
  rows: CsvField[][]
): Parameterized {
  const next = placeholders(type)
  const params: unknown[] = []
  const values = rows.map((row) => {
    params.push(...row)
    return `(${row.map(() => next()).join(', ')})`
  })
  const names = columns.map((c) => quoteIdent(type, c)).join(', ')
  return {
    sql: `insert into ${qualifiedName(type, table)} (${names}) values ${values.join(', ')}`,
    params
  }
}
