import { deleteRowSql, insertRowSql, updateRowSql, type RowChange } from '@shared/sql'
import type { DbType } from '@shared/types'
import { useSession } from '@renderer/store/session'
import {
  useTabs,
  type AddedRow,
  type RowEdit,
  type TableTabChanges,
  type TableTabState
} from '@renderer/store/tabs'

// A table tab's unsaved changes (`TableTabState.edits`, by row, and `added`): making them, what
// counts as one, and saving them.

export function hasEdits(tab: TableTabState): boolean {
  return Object.keys(tab.edits ?? {}).length > 0 || (tab.added ?? []).length > 0
}

// A row's identity: its primary key values, as JSON.
export function rowKey(keyValues: unknown[]): string {
  return JSON.stringify(keyValues, (_key, value: unknown) =>
    value instanceof Uint8Array ? Array.from(value) : value
  )
}

// A value as the cell editor shows it and as an edit is compared with it: NULL stays null, JSON
// becomes its text, the rest their text.
export function editable(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value)
  // What's left is a string, number, bigint, boolean or the bytes of a blob.
  return String(value as string | number | bigint | boolean | Uint8Array)
}

// Changes the tab's edits, working from them as they are now, since the grid calls these from
// callbacks made when its columns were. Nothing changes while they are being saved.
function change(tabId: string, next: (tab: TableTabState) => TableTabChanges): void {
  const { tabs, updateTable } = useTabs.getState()
  const tab = tabs.find((t) => t.id === tabId)
  if (tab?.type === 'table' && !tab.saving) updateTable(tabId, next(tab))
}

function withEdit(tab: TableTabState, rowId: string, edit: RowEdit): TableTabChanges {
  const edits = { ...tab.edits }
  if (edit.deleted || Object.keys(edit.changes).length) edits[rowId] = edit
  else delete edits[rowId]
  return { edits: Object.keys(edits).length ? edits : undefined }
}

// Gives a cell of a row that was read a new value, or with `value` undefined undoes its change. A
// value back to `read`, what the cell held, is no change.
export function setCell(
  tabId: string,
  row: { id: string; key: RowEdit['key'] },
  column: string,
  value: string | null | undefined,
  read: unknown
): void {
  change(tabId, (tab) => {
    const edit = tab.edits?.[row.id] ?? { key: row.key, changes: {} }
    const changes = { ...edit.changes }
    if (value === undefined || value === editable(read)) delete changes[column]
    else changes[column] = value
    return withEdit(tab, row.id, { ...edit, changes })
  })
}

// Marks a row that was read to be deleted, or no longer so.
export function setDeleted(
  tabId: string,
  row: { id: string; key: RowEdit['key'] },
  deleted: boolean
): void {
  change(tabId, (tab) => {
    const { key, changes } = tab.edits?.[row.id] ?? { key: row.key, changes: {} }
    return withEdit(tab, row.id, { key, changes, ...(deleted && { deleted }) })
  })
}

// Adds an empty row, and returns its id.
export function addRow(tabId: string): string {
  // Not one a row that was read could have: those are JSON arrays, or a place in the table.
  const id = `new:${crypto.randomUUID()}`
  change(tabId, (tab) => ({ added: [...(tab.added ?? []), { id, values: {} }] }))
  return id
}

// Gives an added row's column a value, or with `value` undefined leaves it to its default.
export function setAddedCell(
  tabId: string,
  rowId: string,
  column: string,
  value: string | null | undefined
): void {
  change(tabId, (tab) => ({
    added: tab.added?.map((row): AddedRow => {
      if (row.id !== rowId) return row
      const values = { ...row.values }
      if (value === undefined) delete values[column]
      else values[column] = value
      return { ...row, values }
    })
  }))
}

export function removeAdded(tabId: string, rowId: string): void {
  change(tabId, (tab) => {
    const added = tab.added?.filter((row) => row.id !== rowId)
    return { added: added?.length ? added : undefined }
  })
}

export function discardEdits(tabId: string): void {
  change(tabId, () => ({ edits: undefined, added: undefined }))
}

// The unsaved changes in words: “1 row changed”, “2 rows added, 1 deleted”; empty without any.
export function editsSummary(tab: TableTabState): string {
  const edits = Object.values(tab.edits ?? {})
  const deleted = edits.filter((e) => e.deleted).length
  return [
    { count: tab.added?.length ?? 0, what: 'added' },
    { count: edits.length - deleted, what: 'changed' },
    { count: deleted, what: 'deleted' }
  ]
    .filter(({ count }) => count > 0)
    .map(({ count, what }, i) => {
      const rows = i > 0 ? '' : count === 1 ? 'row ' : 'rows '
      return `${count.toLocaleString()} ${rows}${what}`
    })
    .join(', ')
}

// A row that was read, as an error names it: “Row id = 7”.
function rowName(key: RowEdit['key']): string {
  const parts = key.map(({ column, value }) => {
    const text = editable(value) ?? 'NULL'
    return `${column} = ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`
  })
  return `Row ${parts.join(', ')}`
}

// The statements that save the changes. Deletes go first and new rows last, so a value that must
// be unique can go from a deleted row to another.
export function editStatements(type: DbType, tab: TableTabState): RowChange[] {
  const edits = Object.values(tab.edits ?? {})
  const pairs = (values: Record<string, string | null>): { column: string; value: unknown }[] =>
    Object.entries(values).map(([column, value]) => ({ column, value }))
  return [
    ...edits
      .filter((e) => e.deleted)
      .map((e): RowChange => {
        return { kind: 'delete', row: rowName(e.key), ...deleteRowSql(type, tab.table, e.key) }
      }),
    ...edits
      .filter((e) => !e.deleted)
      .map((e): RowChange => {
        const statement = updateRowSql(type, tab.table, pairs(e.changes), e.key)
        return { kind: 'update', row: rowName(e.key), ...statement }
      }),
    ...(tab.added ?? []).map((row, i): RowChange => {
      const statement = insertRowSql(type, tab.table, pairs(row.values))
      return { kind: 'insert', row: `New row ${i + 1}`, ...statement }
    })
  ]
}

// Saves the tab's changes in one transaction (`DbApi.applyChanges`), then drops them, and the
// table's tabs read their rows again. Resolves to whether they were saved; if not, the user has
// been told why in a dialog and the changes stay.
export async function saveEdits(tabId: string): Promise<boolean> {
  const { tabs, updateTable } = useTabs.getState()
  const tab = tabs.find((t) => t.id === tabId)
  const session = useSession.getState().session
  if (tab?.type !== 'table' || !session || tab.saving) return false
  if (!hasEdits(tab)) return true
  updateTable(tabId, { saving: true })
  try {
    await window.api.db.applyChanges(session.connectionId, editStatements(session.type, tab))
  } catch (err) {
    updateTable(tabId, { saving: undefined })
    await window.api.dialog
      .showError(
        `Couldn’t save the changes to “${tab.title}”`,
        `${(err as Error).message}\n\nNothing was saved; the changes are still there to fix or discard.`
      )
      .catch((shown: Error) => console.error('showing the error failed:', shown.message))
    return false
  }
  updateTable(tabId, { saving: undefined, edits: undefined, added: undefined })
  useSession.getState().dataChanged()
  return true
}
