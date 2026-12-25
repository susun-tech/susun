import { readFile, stat, writeFile } from 'fs/promises'

// .sql files as a query tab reads and saves them. The editor's lines end in \n, so a file's text is
// read that way, whatever it uses, and a tab is unsaved only when its SQL has changed. Saving puts
// back the line ends, the encoding and the byte order mark the file has (SSMS and PowerShell write
// UTF-16), so a small edit is a small change to the file.

// Larger files would make the editor slow to the point of hanging.
const MAX_SQL_BYTES = 20 * 1024 * 1024

const BOM = '\ufeff'

interface Format {
  encoding: 'utf8' | 'utf16le'
  bom: boolean
  crlf: boolean
}

const NEW_FILE: Format = { encoding: 'utf8', bom: false, crlf: false }

const toLf = (text: string): string => text.replace(/\r\n?/g, '\n')

// Throws on bytes that aren't text in an encoding it knows: read anyway, they would be replaced with
// U+FFFD, and saving would lose what they were.
export function decodeSql(bytes: Uint8Array): { sql: string; format: Format } {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8'
  let text: string
  try {
    text = new TextDecoder(encoding === 'utf8' ? 'utf-8' : 'utf-16le', {
      fatal: true,
      ignoreBOM: true
    }).decode(bytes)
  } catch {
    throw new Error('The file isn’t UTF-8 or UTF-16 text. Convert it to UTF-8 first.')
  }
  const bom = text.startsWith(BOM)
  if (bom) text = text.slice(1)
  // As its first line ends.
  return { sql: toLf(text), format: { encoding, bom, crlf: /^[^\r\n]*\r\n/.test(text) } }
}

export function encodeSql(sql: string, format: Format = NEW_FILE): Buffer {
  const text = format.crlf ? toLf(sql).replaceAll('\n', '\r\n') : toLf(sql)
  return Buffer.from((format.bom ? BOM : '') + text, format.encoding)
}

export async function readSqlFile(path: string): Promise<string> {
  if ((await stat(path)).size > MAX_SQL_BYTES) throw new Error('The file is over 20 MB.')
  return decodeSql(await readFile(path)).sql
}

// Writes the SQL to a file as the file is written now, or plainly if it is new or can't be read.
export async function writeSqlFile(path: string, sql: string): Promise<void> {
  const format = await readFile(path)
    .then((bytes) => decodeSql(bytes).format)
    .catch(() => NEW_FILE)
  await writeFile(path, encodeSql(sql, format))
}
