import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Parameterized } from '@shared/sql'
import {
  ImportCancelled,
  importCsv,
  previewCsv,
  readCsvFile,
  type CsvImportOptions
} from './import'

async function* pieces(...texts: string[]): AsyncIterable<string> {
  for (const text of texts) yield text
}

function options(
  statements: Parameterized[],
  changes: Partial<CsvImportOptions> = {}
): CsvImportOptions {
  return {
    type: 'sqlite',
    table: { name: 't' },
    delimiter: ',',
    header: true,
    mapping: { columns: ['id', 'name'], sources: [0, 1] },
    insert: async (statement) => {
      statements.push(statement)
    },
    ...changes
  }
}

describe('importCsv', () => {
  it('inserts each record after the header, mapped to the columns', async () => {
    const statements: Parameterized[] = []
    const rows = await importCsv(
      pieces('name,id\nAnn,', '1\n"Bo, B",2\n,3\n'),
      options(statements, { mapping: { columns: ['id', 'name'], sources: [1, 0] } })
    )
    expect(rows).toBe(3)
    expect(statements).toEqual([
      {
        sql: 'insert into "t" ("id", "name") values (?, ?), (?, ?), (?, ?)',
        params: ['1', 'Ann', '2', 'Bo, B', '3', null]
      }
    ])
  })

  it('inserts in batches and tells how far it is', async () => {
    const statements: Parameterized[] = []
    const seen: number[] = []
    const text = Array.from({ length: 250 }, (_, i) => `${i},n${i}\n`).join('')
    const rows = await importCsv(
      pieces(text),
      options(statements, { header: false, onRows: (n) => seen.push(n) })
    )
    expect(rows).toBe(250)
    expect(statements.map((s) => s.params.length / 2)).toEqual([100, 100, 50])
    expect(seen).toEqual([100, 200, 250])
  })

  it('refuses a record with another number of fields, naming its line', async () => {
    await expect(importCsv(pieces('id,name\n1,a\n2\n'), options([]))).rejects.toThrow(
      'Line 3 has 1 field, where the first record has 2.'
    )
  })

  it('says which rows a refused INSERT held', async () => {
    const insert = async (): Promise<void> => {
      throw new Error('duplicate key')
    }
    await expect(importCsv(pieces('id,name\n1,a\n2,b\n'), options([], { insert }))).rejects.toThrow(
      'One of the rows on lines 2 to 3 was refused: duplicate key'
    )
    await expect(importCsv(pieces('id,name\n1,a\n'), options([], { insert }))).rejects.toThrow(
      'The row on line 2 was refused: duplicate key'
    )
  })

  it('stops when cancelled, before the next INSERT', async () => {
    const statements: Parameterized[] = []
    let cancelled = false
    const text = Array.from({ length: 150 }, (_, i) => `${i},n\n`).join('')
    const run = importCsv(
      pieces(text),
      options(statements, {
        header: false,
        insert: async (s) => {
          statements.push(s)
          cancelled = true
        },
        cancelled: () => cancelled
      })
    )
    await expect(run).rejects.toBeInstanceOf(ImportCancelled)
    expect(statements).toHaveLength(1)
  })

  it('needs a column to fill', async () => {
    await expect(
      importCsv(pieces('a\n'), options([], { mapping: { columns: [], sources: [] } }))
    ).rejects.toThrow('No column')
  })
})

describe('reading a file', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'susun-import-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('previews the first records, guessing the delimiter', async () => {
    const path = join(dir, 'semi.csv')
    await writeFile(path, '﻿id;name\r\n1;"a;b"\r\n2;\r\n')
    expect(await previewCsv(path)).toEqual({
      delimiter: ';',
      records: [
        ['id', 'name'],
        ['1', 'a;b'],
        ['2', null]
      ],
      size: 25
    })
    expect((await previewCsv(path, ',')).records[1]).toEqual(['1;"a;b"'])
  })

  it('previews only whole records of a big file', async () => {
    const path = join(dir, 'big.csv')
    const line = `${'é'.repeat(100)},x\n`
    await writeFile(path, line.repeat(3000))
    const { records } = await previewCsv(path)
    expect(records).toHaveLength(50)
    expect(records.every((r) => r[0] === 'é'.repeat(100))).toBe(true)
  })

  it('refuses bytes that aren’t UTF-8, naming their line, and keeps a U+FFFD the file holds', async () => {
    const bad = join(dir, 'latin1.csv')
    // Line 3 is Latin-1: é as the one byte E9.
    await writeFile(
      bad,
      Buffer.concat([
        Buffer.from('id,name\r\n1,a\r\n2,caf'),
        Buffer.from([0xe9]),
        Buffer.from('\r\n')
      ])
    )
    await expect(importCsv(readCsvFile(bad), options([]))).rejects.toThrow(/^Line 3 isn’t UTF-8/)
    // Past the first piece the file is read in, with CRLF line breaks across the pieces.
    const far = join(dir, 'far.csv')
    const lines = Array.from({ length: 30000 }, (_, i) => `${i},日本語\r\n`).join('')
    await writeFile(far, Buffer.concat([Buffer.from(`id,name\r\n${lines}x,`), Buffer.from([0xff])]))
    await expect(importCsv(readCsvFile(far), options([]))).rejects.toThrow(
      /^Line 30,002 isn’t UTF-8/
    )
    const good = join(dir, 'replacement.csv')
    await writeFile(good, 'id,name\n1,caf\uFFFD\n')
    const statements: Parameterized[] = []
    expect(await importCsv(readCsvFile(good), options(statements))).toBe(1)
    expect(statements[0].params).toEqual(['1', 'caf\uFFFD'])
  })

  it('reads a file whose characters span its pieces', async () => {
    const path = join(dir, 'wide.csv')
    const text = `id,name\n${Array.from({ length: 40000 }, (_, i) => `${i},日本語${i}\n`).join('')}`
    await writeFile(path, text)
    let bytes = 0
    const statements: Parameterized[] = []
    const rows = await importCsv(
      readCsvFile(path, (n) => (bytes = n)),
      options(statements)
    )
    expect(rows).toBe(40000)
    expect(bytes).toBe(Buffer.byteLength(text))
    expect(statements.at(-1)?.params.at(-1)).toBe('日本語39999')
  })
})
