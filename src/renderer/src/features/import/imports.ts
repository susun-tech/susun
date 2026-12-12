import { create } from 'zustand'
import type { CsvFile, CsvImport, ImportResult } from '@shared/csv'
import type { TableRef } from '@shared/types'
import { useExports } from '@renderer/store/exports'
import { useSession } from '@renderer/store/session'

// Starting and stopping imports. The dialog (`ImportDialog.tsx`) picks the file and the mapping;
// the main process reads and inserts; the top band's pill (ExportStatus.tsx) shows how far it is.

// The table and file the import dialog is open for, if it is.
export const useImportDialog = create<{
  shown: { table: TableRef; file: CsvFile } | null
  close: () => void
}>((set) => ({
  shown: null,
  close: () => set({ shown: null })
}))

// Asks for a CSV file, then opens the import dialog on it.
export async function importCsv(table: TableRef): Promise<void> {
  try {
    const file = await window.api.import.pickCsv()
    if (file) useImportDialog.setState({ shown: { table, file } })
  } catch (err) {
    await window.api.dialog.showError('Couldn’t read the file', (err as Error).message)
  }
}

function finish(id: string, result: ImportResult | null): void {
  const { update, remove } = useExports.getState()
  // Null: the user cancelled, and nothing was kept.
  if (!result) remove(id)
  else update(id, { state: 'done', rows: result.rows, fraction: 1 })
  useSession.getState().dataChanged()
}

export function startImport(connectionId: string, file: CsvFile, what: CsvImport): void {
  const id = crypto.randomUUID()
  useExports.getState().add({
    id,
    kind: 'import',
    name: what.table.name,
    format: 'csv',
    file: file.name,
    state: 'running',
    rows: 0,
    fraction: 0
  })
  window.api.import.table(id, connectionId, file.path, what).then(
    (result) => finish(id, result),
    (err: Error) => useExports.getState().update(id, { state: 'failed', error: err.message })
  )
}

export function cancelImport(id: string): void {
  window.api.import.cancel(id).catch((err: Error) => {
    useExports.getState().update(id, { state: 'failed', error: err.message })
  })
}

// Follows the imports under way. Called once, before React renders.
export function listenForImports(): void {
  window.api.app.onImportProgress(({ id, rows, fraction }) =>
    useExports.getState().update(id, { rows, fraction })
  )
}
