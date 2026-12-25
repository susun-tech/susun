import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readSqlFile, writeSqlFile } from './sqlFile'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'susun-sql-'))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

const utf16 = (text: string): Buffer => Buffer.from(`\ufeff${text}`, 'utf16le')

describe('SQL files', () => {
  it.each([
    ['plain', Buffer.from('select 1;\nselect 2;\n'), Buffer.from('select 1;\nselect 3;\n')],
    ['CRLF', Buffer.from('select 1;\r\nselect 2;\r\n'), Buffer.from('select 1;\r\nselect 3;\r\n')],
    [
      'UTF-8 with a byte order mark',
      Buffer.from('\ufeffselect 1;\r\nselect 2;\r\n'),
      Buffer.from('\ufeffselect 1;\r\nselect 3;\r\n')
    ],
    ['UTF-16', utf16('select 1;\r\nselect 2;\r\n'), utf16('select 1;\r\nselect 3;\r\n')]
  ])('reads a %s file with \\n, and saves an edit as the file is', async (name, bytes, saved) => {
    const path = join(dir, `${name}.sql`)
    await writeFile(path, bytes)
    const sql = await readSqlFile(path)
    expect(sql).toBe('select 1;\nselect 2;\n')
    await writeSqlFile(path, sql)
    expect(await readFile(path)).toEqual(bytes)
    await writeSqlFile(path, sql.replace('2', '3'))
    expect(await readFile(path)).toEqual(saved)
  })

  it('writes a new file as UTF-8 with \\n', async () => {
    const path = join(dir, 'new.sql')
    await writeSqlFile(path, 'select ’é’;\n')
    expect(await readFile(path)).toEqual(Buffer.from('select ’é’;\n'))
  })

  it('refuses text in another encoding, rather than lose its letters', async () => {
    const path = join(dir, 'latin1.sql')
    await writeFile(path, Buffer.from("select 'é';", 'latin1'))
    await expect(readSqlFile(path)).rejects.toThrow('isn’t UTF-8 or UTF-16')
  })
})
