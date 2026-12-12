import type { TableExport } from '@shared/api'
import type { ExportFormat, ExportResult } from '@shared/export'
import { useExports, type ExportJob } from '@renderer/store/exports'

// Starting and stopping exports. The main process asks where to save, reads and writes; this
// keeps the list the top bar's Exports pill shows (store/exports.ts).

function finish(id: string, result: ExportResult | null): void {
  const { update, remove } = useExports.getState()
  // Null: the user cancelled, in the Save dialog or after.
  if (!result) remove(id)
  else update(id, { state: 'done', ...result })
}

function fail(id: string, err: Error): void {
  useExports.getState().update(id, { state: 'failed', error: err.message })
}

function start(name: string, format: ExportFormat): ExportJob {
  const job: ExportJob = {
    id: crypto.randomUUID(),
    kind: 'export',
    name,
    format,
    state: 'running',
    rows: 0
  }
  useExports.getState().add(job)
  return job
}

// Exports a table's rows: all of them, or those passing `what.filter`, in `what.order`.
export function exportTable(connectionId: string, format: ExportFormat, what: TableExport): void {
  const { id } = start(what.table.name, format)
  window.api.export.table(id, connectionId, format, what).then(
    (result) => finish(id, result),
    (err: Error) => fail(id, err)
  )
}

// Exports rows the page has: a query's result, as far as Susun kept it.
export function exportRows(
  format: ExportFormat,
  name: string,
  columns: string[],
  rows: unknown[][]
): void {
  const { id } = start(name, format)
  window.api.export.rows(format, name, columns, rows).then(
    (result) => finish(id, result),
    (err: Error) => fail(id, err)
  )
}

export function cancelExport(id: string): void {
  window.api.export.cancel(id).catch((err: Error) => fail(id, err))
}

// Follows the exports under way. Called once, before React renders.
export function listenForExports(): void {
  window.api.app.onExportProgress(({ id, rows }) => useExports.getState().update(id, { rows }))
}
