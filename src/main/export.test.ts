import { mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exportWriter } from '@shared/export'
import { rowsSource, writeExport, type RowSource } from './export'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'susun-export-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const csv = (): ReturnType<typeof exportWriter> => exportWriter('csv', { type: 'sqlite' })

describe('writeExport', () => {
  it('writes the rows and says how many', async () => {
    const path = join(dir, 'books.csv')
    const rows = await writeExport(path, csv(), rowsSource(['id', 'title'], [[1, 'Dune']]))
    expect(rows).toBe(1)
    expect(await readFile(path, 'utf8')).toBe('id,title\n1,Dune\n')
    expect(await readdir(dir)).toEqual(['books.csv'])
  })

  it('writes batches as they come, telling the count after each', async () => {
    const path = join(dir, 'n.csv')
    const counts: number[] = []
    const source: RowSource = async (onBatch) => {
      let total = 0
      for (let batch = 0; batch < 50; batch++) {
        const rows = Array.from({ length: 1000 }, (_, i) => [batch * 1000 + i, 'x'.repeat(100)])
        await onBatch(['n', 'pad'], rows)
        total += rows.length
      }
      return total
    }
    expect(await writeExport(path, csv(), source, (n) => counts.push(n))).toBe(50_000)
    const lines = (await readFile(path, 'utf8')).split('\n')
    expect(lines).toHaveLength(50_002)
    expect(lines[50_000]).toBe(`49999,${'x'.repeat(100)}`)
    expect(counts.at(-1)).toBe(50_000)
    expect(counts).toHaveLength(50)
  })

  it('leaves no file, and what was there, when the source fails', async () => {
    const path = join(dir, 'books.csv')
    await writeFile(path, 'the old file')
    const source: RowSource = async (onBatch) => {
      await onBatch(['id'], [[1]])
      throw new Error('connection lost')
    }
    await expect(writeExport(path, csv(), source)).rejects.toThrow('connection lost')
    expect(await readFile(path, 'utf8')).toBe('the old file')
    expect(await readdir(dir)).toEqual(['books.csv'])
  })

  it('fails when the file can’t be written', async () => {
    const path = join(dir, 'missing-folder', 'books.csv')
    await expect(writeExport(path, csv(), rowsSource(['id'], [[1]]))).rejects.toThrow(/ENOENT/)
  })
})
