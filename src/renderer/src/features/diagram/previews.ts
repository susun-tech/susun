import { editedSides, type SchemaPreview } from '@shared/schemaDiff'
import type { EditedTable, TableDef } from '@shared/ddl'
import { useTabs } from '@renderer/store/tabs'

// Opens previews (PreviewTab): of a table's unsaved edits, here; of a script, in
// features/query/preview.ts.

// The database's tables and foreign keys as they are, for a preview to draw around what changes.
async function database(connectionId: string): Promise<Pick<SchemaPreview, 'tables' | 'keys'>> {
  const [listed, keys] = await Promise.all([
    window.api.db.listTables(connectionId),
    window.api.db.listForeignKeys(connectionId)
  ])
  const tables = listed
    .filter((t) => t.type === 'table')
    .map((t) => ({ schema: t.schema, name: t.name }))
  const columns = await window.api.db.listColumnsOf(connectionId, tables)
  return { tables: tables.map((table, i) => ({ table, columns: columns[i] })), keys }
}

// Previews a table tab's unsaved edits to its structure (`before` is null for a table being
// made). Nothing runs on the database: both sides are already known.
export async function previewEdits(
  connectionId: string,
  tabId: string,
  before: TableDef | null,
  edited: EditedTable
): Promise<void> {
  const sides = editedSides(before, edited)
  const data: SchemaPreview = { ...sides, ...(await database(connectionId)) }
  useTabs.getState().openPreview(sides.after[0].table, {
    sourceId: tabId,
    of: sides.after[0].table.name,
    how: 'The changes not run yet in the Structure view. Nothing has run.',
    mode: 'changes',
    data,
    made: Date.now()
  })
}
