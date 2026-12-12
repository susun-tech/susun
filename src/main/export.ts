import { once } from 'events'
import { createWriteStream } from 'fs'
import { rename, rm } from 'fs/promises'
import { finished } from 'stream/promises'
import type { ExportWriter } from '@shared/export'

// Where rows come from: it calls `onBatch` with each batch, at least once, waiting for each call
// to settle, and resolves to the number of rows (`RowStream.stream`, or rows already in hand).
export type RowSource = (
  onBatch: (columns: string[], rows: unknown[][]) => Promise<void>
) => Promise<number>

// Rows already read, as a source.
export function rowsSource(columns: string[], rows: unknown[][]): RowSource {
  return async (onBatch) => {
    await onBatch(columns, rows)
    return rows.length
  }
}

// Writes the rows to `path` as the writer formats them, a batch at a time, waiting for the disk
// when it falls behind, so memory holds a batch whatever the size of the result. The text goes to
// a file beside `path` that takes its place only once complete: a failed or cancelled export
// leaves no half-written file, and whatever was at `path` stays. `onRows` hears the count so far
// after each batch. Resolves to the number of rows.
export async function writeExport(
  path: string,
  writer: ExportWriter,
  source: RowSource,
  onRows?: (rows: number) => void
): Promise<number> {
  const part = `${path}.part`
  const out = createWriteStream(part, 'utf8')
  // A failed write also fails the next `put` and `finished`; this only keeps the event handled.
  let failure: Error | undefined
  out.on('error', (err) => (failure = err))
  const put = async (text: string): Promise<void> => {
    if (failure) throw failure
    if (text && !out.write(text)) await once(out, 'drain')
  }
  try {
    let started = false
    let written = 0
    const total = await source(async (columns, rows) => {
      if (!started) {
        started = true
        await put(writer.start(columns))
      }
      await put(writer.rows(rows))
      written += rows.length
      onRows?.(written)
    })
    await put(writer.end())
    out.end()
    await finished(out)
    await rename(part, path)
    return total
  } catch (err) {
    // Closed first: a stream still opening its file would otherwise make it after the rm.
    out.destroy()
    await finished(out).catch(() => {})
    await rm(part, { force: true })
    throw err
  }
}
