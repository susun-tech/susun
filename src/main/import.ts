import { createReadStream } from 'fs'
import { open } from 'fs/promises'
import {
  CsvParser,
  fieldFor,
  guessDelimiter,
  insertRowsSql,
  mapRecord,
  rowsPerInsert,
  type CsvDelimiter,
  type CsvField,
  type CsvMapping,
  type CsvPreview,
  type CsvRecord
} from '@shared/csv'
import type { Parameterized } from '@shared/sql'
import type { DbType, TableRef } from '@shared/types'

// Reading a CSV file into a table (`api.import`). No Electron here, so it is unit-tested.

// How much of a file the preview reads, and how many of its records it shows.
const PREVIEW_BYTES = 256 * 1024
const PREVIEW_RECORDS = 50

// The file's first records, split by `delimiter`, or by the one it most likely uses.
export async function previewCsv(path: string, delimiter?: CsvDelimiter): Promise<CsvPreview> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const buffer = Buffer.alloc(Math.min(size, PREVIEW_BYTES))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const whole = bytesRead >= size
    // Cut back to the last line break, so a character split by the cut isn't read as an error.
    let end = bytesRead
    if (!whole) {
      const lastBreak = buffer.subarray(0, bytesRead).lastIndexOf(0x0a)
      if (lastBreak > 0) end = lastBreak + 1
    }
    const text = buffer.subarray(0, end).toString('utf8')
    const chosen = delimiter ?? guessDelimiter(text)
    const parser = new CsvParser(chosen)
    const records = parser.push(text)
    if (whole) {
      try {
        records.push(...parser.end())
      } catch {
        // An open quote at the end shows as the import's error, not the preview's.
      }
    }
    return {
      delimiter: chosen,
      records: records.slice(0, PREVIEW_RECORDS).map((r) => r.fields),
      size
    }
  } finally {
    await file.close()
  }
}

export interface CsvImportOptions {
  type: DbType
  table: TableRef
  delimiter: CsvDelimiter
  // The first record names the fields, so it isn't a row.
  header: boolean
  mapping: CsvMapping
  // Each mapped column's type, as the database declares it, in the mapping's order.
  dataTypes?: string[]
  // Runs one INSERT.
  insert: (statement: Parameterized) => Promise<void>
  // Checked before each INSERT; true stops the import.
  cancelled?: () => boolean
  // The rows inserted so far, after each INSERT.
  onRows?: (rows: number) => void
}

export class ImportCancelled extends Error {
  constructor() {
    super('The import was cancelled.')
  }
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${n === 1 ? word : `${word}s`}`
}

// Reads the text a piece at a time, inserting its records a batch at a time. Every record must
// have as many fields as the first. Resolves to the number of rows inserted; rejects at the first
// problem, saying which line, or which rows' INSERT, it was. Whether what was inserted stays is up
// to the caller's transaction.
export async function importCsv(
  input: AsyncIterable<string>,
  options: CsvImportOptions
): Promise<number> {
  const { mapping } = options
  if (mapping.columns.length === 0) throw new Error('No column is given a field of the file.')
  const perInsert = rowsPerInsert(mapping.columns.length, options.type)
  const parser = new CsvParser(options.delimiter)
  let fieldCount: number | undefined
  let skipHeader = options.header
  let batch: CsvField[][] = []
  let batchLines: [number, number] = [0, 0]
  let inserted = 0

  const flush = async (): Promise<void> => {
    if (batch.length === 0) return
    if (options.cancelled?.()) throw new ImportCancelled()
    const statement = insertRowsSql(options.type, options.table, mapping.columns, batch)
    try {
      await options.insert(statement)
    } catch (err) {
      const [first, last] = batchLines
      const where =
        batch.length === 1
          ? `The row on line ${first.toLocaleString()}`
          : `One of the rows on lines ${first.toLocaleString()} to ${last.toLocaleString()}`
      throw new Error(`${where} was refused: ${(err as Error).message}`)
    }
    inserted += batch.length
    batch = []
    options.onRows?.(inserted)
  }

  const take = async (records: CsvRecord[]): Promise<void> => {
    for (const record of records) {
      if (fieldCount === undefined) fieldCount = record.fields.length
      else if (record.fields.length !== fieldCount) {
        throw new Error(
          `Line ${record.line.toLocaleString()} has ${plural(record.fields.length, 'field')}, where the first record has ${fieldCount.toLocaleString()}.`
        )
      }
      if (skipHeader) {
        skipHeader = false
        continue
      }
      if (mapping.sources.some((i) => i >= record.fields.length)) {
        throw new Error(
          `Line ${record.line.toLocaleString()} has too few fields for the columns chosen.`
        )
      }
      if (batch.length === 0) batchLines = [record.line, record.line]
      batchLines[1] = record.line
      const values = mapRecord(record, mapping)
      batch.push(
        options.dataTypes
          ? values.map((v, i) => fieldFor(options.type, options.dataTypes?.[i] ?? '', v))
          : values
      )
      if (batch.length >= perInsert) await flush()
    }
  }

  for await (const piece of input) await take(parser.push(piece))
  await take(parser.end())
  await flush()
  return inserted
}

function notUtf8(line: number): Error {
  return new Error(
    `Line ${line.toLocaleString()} isn’t UTF-8 text. Save the file as UTF-8 (in Excel, “CSV UTF-8”) and import it again.`
  )
}

// Counts lines as the parser does: a CRLF, CR or LF ends one.
class Lines {
  line = 1
  private cr = false

  add(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (c === 0x0a && this.cr) this.cr = false
      else if (c === 0x0a || c === 0x0d) {
        this.line++
        this.cr = c === 0x0d
      } else this.cr = false
    }
  }
}

// The bytes up to a character split by the end of the piece, which the next piece completes.
function wholeCharacters(bytes: Buffer): number {
  for (let back = 1; back <= Math.min(4, bytes.length); back++) {
    const byte = bytes[bytes.length - back]
    if (byte < 0x80) return bytes.length
    if (byte >= 0xc0) {
      const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2
      return back < length ? bytes.length - back : bytes.length
    }
  }
  return bytes.length
}

// The text before the first byte that isn't UTF-8.
function textBefore(bytes: Buffer): string {
  const valid = (end: number): boolean => {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end), { stream: true })
      return true
    } catch {
      return false
    }
  }
  let low = 0
  let high = bytes.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (valid(middle)) low = middle
    else high = middle - 1
  }
  return new TextDecoder().decode(bytes.subarray(0, low), { stream: true })
}

// A file's text a piece at a time, with how far through it the reading is. Bytes that aren't
// UTF-8 stop it with an error naming their line (decoding them would give U+FFFD, which a file may
// also hold as a character of its own).
export function readCsvFile(
  path: string,
  onBytes?: (bytes: number) => void
): AsyncIterable<string> {
  const stream = createReadStream(path, { highWaterMark: 256 * 1024 })
  return {
    async *[Symbol.asyncIterator]() {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const lines = new Lines()
      let carried = Buffer.alloc(0)
      try {
        for await (const piece of stream) {
          const bytes = Buffer.concat([carried, piece as Buffer])
          const end = wholeCharacters(bytes)
          carried = bytes.subarray(end)
          let text: string
          try {
            text = decoder.decode(bytes.subarray(0, end))
          } catch {
            lines.add(textBefore(bytes.subarray(0, end)))
            throw notUtf8(lines.line)
          }
          lines.add(text)
          yield text
          onBytes?.(stream.bytesRead)
        }
        // A character the file's end cuts short.
        if (carried.length > 0) throw notUtf8(lines.line)
      } finally {
        stream.destroy()
      }
    }
  }
}
