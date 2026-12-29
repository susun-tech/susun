import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type {
  CellContextMenuEvent,
  ColDef,
  RowClassRules,
  RowDataUpdatedEvent,
  SelectionChangedEvent,
  SortChangedEvent
} from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { saveScript } from '@shared/saveScript'
import { countSql, selectPageSql, type Order } from '@shared/sql'
import type { ColumnInfo, DbType } from '@shared/types'
import {
  DEFAULT_COL_DEF,
  formatCell,
  gridTheme,
  ROW_SELECTION,
  selectFocusedRow,
  sizeColumns
} from '@renderer/components/grid'
import {
  NextIcon,
  PlusIcon,
  PreviousIcon,
  RefreshIcon,
  RestoreRowIcon,
  TrashIcon
} from '@renderer/components/icons'
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem,
  MenuSeparator
} from '@renderer/components/ui-sdk/menu'
import { Button, IconButton } from '@renderer/components/ui'
import { FADE_IN } from '@renderer/lib/motion'
import { useSession } from '@renderer/store/session'
import { useTabs, type RowEdit, type TableTabState } from '@renderer/store/tabs'
import { CellEditor } from './CellEditor'
import {
  addRow,
  discardEdits,
  editable,
  editsSummary,
  editStatements,
  removeAdded,
  rowKey,
  saveEdits,
  setAddedCell,
  setCell,
  setDeleted
} from './edits'
import { FilterBar } from './FilterBar'
import { SqlDialog } from './SqlDialog'

// Rows a page shows. One more is asked for, to tell whether there's a next page.
const PAGE_SIZE = 100

// A page as it arrived, with the request it answers (so a newer request shows as loading) and
// which login read it (the session's `accountSwitches` then): after a switch of account it is no
// longer shown, since the new account may not be allowed to see those rows. `data` is the
// session's `dataChanges` then: once rows have been saved, it is out of date.
type Page = { request: string; as: number; data: number } & (
  { columns: string[]; rows: unknown[][]; more: boolean } | { error: string }
)

// A row as the grid has it: its identity (primary key values as JSON, or its place in a table
// without one), its primary key, its values as read, its values with unsaved changes applied, and
// which columns those changed. An added row's values are those given (`changed`); `read` is empty.
interface GridRow {
  id: string
  key: RowEdit['key']
  read: unknown[]
  values: unknown[]
  changed: Set<string>
  unsaved?: 'added' | 'deleted'
}

const ROW_CLASSES: RowClassRules<GridRow> = {
  'row-added': (p) => p.data?.unsaved === 'added',
  'row-deleted': (p) => p.data?.unsaved === 'deleted'
}

// The cell a right-click was on, for the cell menu.
interface MenuCell {
  row: GridRow
  column: string
  index: number
}

// What a new row's cell shows until it is given a value: what the database will put there, where
// that is known. A cell left blank is one it fills itself (an auto-increment id), or requires.
function unsetText(column: ColumnInfo | undefined): string {
  if (!column) return ''
  if (column.defaultValue !== null) return 'DEFAULT'
  return column.nullable && !column.primaryKey ? 'NULL' : ''
}

// The table tab's rows: a page at a time, in the order and with the filter the tab keeps, run on
// the connection's own session. Sorting a column asks the database for that order (from the first
// page); without one, rows are in primary key order. `columns` is the table's columns, or null
// while they load (the primary key decides the order, so the first page waits for them).
//
// A table with a primary key can be edited: double-click a cell, or press Enter or start typing. Its
// rows can be deleted, which marks them, and any table can be given new rows, which come after
// the page's. Changes stay in the tab (by row key, so through paging, sorting and filtering) until
// Save, which applies them in one transaction, or Discard; Review SQL shows what Save will run. A
// right-click on a cell can copy it, set it to NULL, undo its change, or delete its row.
export function TableData({
  tab,
  connectionId,
  type,
  columns
}: {
  tab: TableTabState
  connectionId: string
  type: DbType
  columns: ColumnInfo[] | null
}): React.JSX.Element {
  const updateTable = useTabs((s) => s.updateTable)
  const selectRow = useTabs((s) => s.selectRow)
  const [page, setPage] = useState<Page | null>(null)
  const [reloads, setReloads] = useState(0)
  const [count, setCount] = useState<{
    request: string
    as: number
    data: number
    value: number | string
  } | null>(null)
  // The row just added, whose first cell is to be edited once the grid has it.
  const justAdded = useRef<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuCell, setMenuCell] = useState<MenuCell | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const keyColumns = useMemo(
    () => columns?.filter((c) => c.primaryKey).map((c) => c.name) ?? null,
    [columns]
  )
  const order: Order[] | null = tab.order
    ? [tab.order]
    : (keyColumns?.map((column) => ({ column, direction: 'asc' as const })) ?? null)
  // The request for this page, as a string, so the effect runs when (and only when) it changes.
  const request =
    order &&
    JSON.stringify(
      selectPageSql(type, tab.table, {
        filter: tab.filter,
        order,
        limit: PAGE_SIZE + 1,
        offset: tab.page * PAGE_SIZE
      })
    )
  const countRequest = JSON.stringify(countSql(type, tab.table, tab.filter))
  // A page that couldn't be read tries again when the connection comes back. One that could stays,
  // with its selected row and scroll position.
  const reconnects = useSession((s) => s.reconnects)
  const retry = page !== null && 'error' in page ? reconnects : 0
  // After a switch of account every page is read again, as the new one.
  const account = useSession((s) => s.accountSwitches)
  const dataChanges = useSession((s) => s.dataChanges)

  useEffect(() => {
    if (!request) return
    let current = true
    const { sql, params } = JSON.parse(request) as { sql: string; params: unknown[] }
    window.api.db.query(connectionId, sql, params).then(
      (result) => {
        if (!current) return
        setPage({
          request,
          as: account,
          data: dataChanges,
          columns: result.columns,
          rows: result.rows.slice(0, PAGE_SIZE),
          more: result.rows.length > PAGE_SIZE
        })
      },
      (err: Error) =>
        current && setPage({ request, as: account, data: dataChanges, error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, request, reloads, retry, account, dataChanges])

  const countRows = (): void => {
    const { sql, params } = JSON.parse(countRequest) as { sql: string; params: unknown[] }
    const counted = { request: countRequest, as: account, data: dataChanges }
    setCount({ ...counted, value: '…' })
    window.api.db.query(connectionId, sql, params).then(
      (result) => setCount({ ...counted, value: Number(result.rows[0]?.[0]) }),
      (err: Error) => setCount({ ...counted, value: `couldn’t count (${err.message})` })
    )
  }

  const loading =
    page === null || page.request !== request || page.as !== account || page.data !== dataChanges
  // Rows the last account read are gone at once, not when the new page arrives.
  const shown = page && 'rows' in page && page.as === account ? page : null
  const first = tab.page * PAGE_SIZE
  const names = useMemo(() => shown?.columns ?? [], [shown])
  // Editable with a primary key whose columns are all in the rows (a view has none).
  const keyIndexes = keyColumns?.map((c) => names.indexOf(c)) ?? []
  const canEdit = keyIndexes.length > 0 && keyIndexes.every((i) => i >= 0)
  const keyIndexesJson = JSON.stringify(keyIndexes)

  // Any table can be given rows, once its columns are known.
  const canAdd = shown !== null && columns !== null && columns.length > 0 && !tab.isView

  const rows = useMemo((): GridRow[] => {
    const indexes = JSON.parse(keyIndexesJson) as number[]
    const added = shown ? (tab.added ?? []) : []
    const read = (shown?.rows ?? []).map((read, i): GridRow => {
      const id = canEdit ? rowKey(indexes.map((k) => read[k])) : String(first + i)
      const edit = tab.edits?.[id]
      const changes = edit?.changes ?? {}
      const changed = new Set(Object.keys(changes))
      const values = changed.size
        ? read.map((v, c) => (changed.has(names[c]) ? changes[names[c]] : v))
        : read
      const key = canEdit ? indexes.map((k) => ({ column: names[k], value: read[k] })) : []
      return { id, key, read, values, changed, ...(edit?.deleted && { unsaved: 'deleted' }) }
    })
    return [
      ...read,
      ...added.map((row): GridRow => ({
        id: row.id,
        key: [],
        read: [],
        values: names.map((name) => row.values[name]),
        changed: new Set(Object.keys(row.values)),
        unsaved: 'added'
      }))
    ]
  }, [shown, canEdit, keyIndexesJson, first, tab.edits, tab.added, names])

  const columnDefs = useMemo(
    () =>
      names.map((name, i): ColDef<GridRow> => {
        const info = columns?.find((c) => c.name === name)
        return {
          colId: String(i),
          headerName: name,
          headerTooltip: info
            ? `${name}: ${info.dataType}${info.primaryKey ? ', primary key' : ''}`
            : name,
          // As text (JSON as its text), except bytes, which show as hex and aren't editable.
          valueGetter: (p) => {
            const value = p.data?.values[i]
            return value instanceof Uint8Array ? value : editable(value)
          },
          valueFormatter: (p) =>
            p.data?.unsaved === 'added' && !p.data.changed.has(name)
              ? unsetText(info)
              : formatCell(p.value),
          cellClassRules: {
            'cell-null': (p) => p.value === null || p.value === undefined,
            'cell-changed': (p) => !p.data?.unsaved && (p.data?.changed.has(name) ?? false)
          },
          editable: (p) =>
            p.data?.unsaved === 'added' ||
            (canEdit && p.data?.unsaved !== 'deleted' && !(p.data?.read[i] instanceof Uint8Array)),
          cellEditor: CellEditor,
          valueSetter: (p) => {
            const value = (p.newValue as string | null) ?? null
            if (p.data?.unsaved === 'added') {
              // An editor left empty leaves a new row's cell to its default; the menu sets NULL.
              if (value !== null) setAddedCell(tab.id, p.data.id, name, value || undefined)
            } else if (p.data) setCell(tab.id, p.data, name, value, p.data.read[i])
            return false
          },
          // The database sorts; the grid only shows which column and which way.
          comparator: () => 0,
          sort: tab.order?.column === name ? tab.order.direction : null
        }
      }),
    [names, columns, tab.order, canEdit, tab.id]
  )

  const onSortChanged = (e: SortChangedEvent): void => {
    const sorted = e.api.getColumnState().find((c) => c.sort)
    const name = sorted && names[Number(sorted.colId)]
    const next = name && sorted.sort ? { column: name, direction: sorted.sort } : undefined
    if (next?.column === tab.order?.column && next?.direction === tab.order?.direction) return
    updateTable(tab.id, { order: next, page: 0 })
  }

  const onCellContextMenu = (e: CellContextMenuEvent<GridRow>): void => {
    const index = Number(e.column.getColId())
    if (e.data) setMenuCell({ row: e.data, column: names[index], index })
  }

  // The Row panel shows the row with its unsaved changes; of a new row, the values given.
  const showRow = (row: GridRow | undefined): void => {
    if (row?.unsaved === 'added') {
      const given = names.filter((name) => row.changed.has(name))
      const values = given.map((name) => row.values[names.indexOf(name)])
      selectRow(tab.id, { id: row.id, columns: given, values })
    } else selectRow(tab.id, row && { id: row.id, columns: names, values: row.values })
  }

  const onSelectionChanged = (e: SelectionChangedEvent<GridRow>): void =>
    showRow(e.api.getSelectedRows()[0])

  // A page arrived or a cell changed, so the selected row's values may be new; the grid keeps it
  // selected by its id. A tab that comes back gets a new grid: it selects the same row again and
  // shows it. Without the row (it isn't on the page any more) there's nothing to show.
  const onRowDataUpdated = (e: RowDataUpdatedEvent<GridRow>): void => {
    const added = justAdded.current === null ? undefined : e.api.getRowNode(justAdded.current)
    if (added && typeof added.rowIndex === 'number') {
      justAdded.current = null
      // Its first cell outside the primary key, which the database often fills in. Focusing the
      // cell selects the row.
      const start = names.findIndex((name) => !keyColumns?.includes(name))
      const cell = { rowIndex: added.rowIndex, colKey: String(Math.max(0, start)) }
      // Drawn before going on: React would draw a row far from those showing a moment later, and
      // the grid then opens its editor without giving it the focus.
      flushSync(() => e.api.ensureIndexVisible(cell.rowIndex))
      e.api.setFocusedCell(cell.rowIndex, cell.colKey)
      e.api.startEditingCell(cell)
      return
    }
    const id = tab.selectedRow?.id
    if (loading || id === undefined) return
    const node = e.api.getRowNode(id)
    if (node && !node.isSelected()) {
      node.setSelected(true)
      e.api.ensureNodeVisible(node, 'middle')
    }
    showRow(node?.data)
  }

  const canDelete = (row: GridRow): boolean => canEdit || row.unsaved === 'added'
  const toggleDeleted = (row: GridRow): void => {
    if (row.unsaved === 'added') removeAdded(tab.id, row.id)
    else setDeleted(tab.id, row, row.unsaved !== 'deleted')
  }

  const saving = tab.saving ?? false
  const total =
    count?.request === countRequest && count.as === account && count.data === dataChanges
      ? count.value
      : null
  const unsaved = editsSummary(tab)
  const selected = rows.find((row) => row.id === tab.selectedRow?.id)
  const restores = selected?.unsaved === 'deleted'
  const filterColumns = columns?.length ? columns.map((c) => c.name) : names
  const menuColumn = menuCell && columns?.find((c) => c.name === menuCell.column)
  const menuValue = menuCell?.row.values[menuCell.index]
  const menuAdded = menuCell?.row.unsaved === 'added'
  const menuChanged = !!menuCell?.row.changed.has(menuCell.column)
  const menuEditable =
    menuAdded ||
    (!!menuCell &&
      canEdit &&
      menuCell.row.unsaved !== 'deleted' &&
      !(menuCell.row.read[menuCell.index] instanceof Uint8Array))
  // Sets the menu's cell, or with undefined undoes its change.
  const setMenuValue = (value: null | undefined): void => {
    if (!menuCell) return
    const { row, column, index } = menuCell
    if (menuAdded) setAddedCell(tab.id, row.id, column, value)
    else setCell(tab.id, row, column, value, row.read[index])
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FilterBar
        columns={filterColumns}
        filter={tab.filter}
        onApply={(filter) => updateTable(tab.id, { filter, page: 0 })}
      />
      <div className="min-h-0 flex-1">
        {page && 'error' in page && !loading ? (
          <div className="h-full overflow-auto px-4 py-3">
            <p className="mb-1 font-medium text-danger">Couldn’t read the rows</p>
            <pre className="font-mono text-[12px] whitespace-pre-wrap select-text">
              {page.error}
            </pre>
          </div>
        ) : (
          // A right-click on a cell opens its menu; anywhere else in the grid, nothing.
          <Menu open={menuOpen && menuCell !== null} onOpenChange={(open) => setMenuOpen(open)}>
            <MenuContextTrigger className="h-full" onContextMenuCapture={() => setMenuCell(null)}>
              <AgGridReact<GridRow>
                theme={gridTheme}
                rowData={rows}
                getRowId={(p) => p.data.id}
                columnDefs={columnDefs}
                defaultColDef={DEFAULT_COL_DEF}
                loading={loading}
                rowSelection={ROW_SELECTION}
                rowClassRules={ROW_CLASSES}
                onCellFocused={selectFocusedRow}
                onSelectionChanged={onSelectionChanged}
                onRowDataUpdated={onRowDataUpdated}
                onFirstDataRendered={sizeColumns}
                onSortChanged={onSortChanged}
                onCellContextMenu={onCellContextMenu}
                sortingOrder={['asc', 'desc', null]}
                stopEditingWhenCellsLoseFocus
                overlayNoRowsTemplate={
                  tab.filter
                    ? '<span>No rows match the filter.</span>'
                    : '<span>This table has no rows.</span>'
                }
                enableCellTextSelection
                ensureDomOrder
                suppressDragLeaveHidesColumns
              />
            </MenuContextTrigger>
            {menuCell && (
              <MenuContent aria-label={`${menuCell.column} cell`}>
                <MenuItem
                  onSelect={() => {
                    const value =
                      menuValue instanceof Uint8Array ? formatCell(menuValue) : editable(menuValue)
                    navigator.clipboard.writeText(value ?? '').catch(() => {})
                  }}
                >
                  Copy value
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  disabled={
                    !menuEditable ||
                    // A new row's cell that isn't NULL yet may be on its way to a default.
                    (menuValue === null && (!menuAdded || menuChanged)) ||
                    menuColumn?.nullable === false
                  }
                  onSelect={() => setMenuValue(null)}
                >
                  Set to NULL
                </MenuItem>
                <MenuItem
                  disabled={!menuEditable || !menuChanged}
                  onSelect={() => setMenuValue(undefined)}
                >
                  {menuAdded ? 'Clear value' : 'Undo change'}
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  destructive={menuCell.row.unsaved !== 'deleted'}
                  disabled={!canDelete(menuCell.row)}
                  onSelect={() => toggleDeleted(menuCell.row)}
                >
                  {menuCell.row.unsaved === 'deleted' ? 'Restore row' : 'Delete row'}
                </MenuItem>
              </MenuContent>
            )}
          </Menu>
        )}
      </div>
      {/* In a narrow pane the unsaved changes go on a line of their own. */}
      <div className="@container shrink-0 border-t border-line bg-sunken text-[12px] text-muted select-none">
        <div className="flex min-h-9 flex-wrap items-center gap-x-2 pr-1 pl-3 whitespace-nowrap @min-[760px]:flex-nowrap">
          <span role="status" className="tabular-nums">
            {loading
              ? 'Loading…'
              : !shown || shown.rows.length === 0
                ? tab.page > 0
                  ? 'No rows on this page'
                  : 'No rows'
                : `Rows ${(first + 1).toLocaleString()}–${(first + shown.rows.length).toLocaleString()}`}
            {typeof total === 'number' && ` of ${total.toLocaleString()}`}
            {typeof total === 'string' && ` (${total})`}
          </span>
          {total === null && (
            <button
              type="button"
              onClick={countRows}
              className="focus-ring rounded-[3px] text-accent hover:underline"
            >
              Count rows
            </button>
          )}
          {keyColumns && !canEdit && shown && (
            <span
              className="min-w-0 flex-1 truncate"
              title="Rows can be changed or deleted only in a table with a primary key, which finds them"
            >
              {canAdd ? '· No primary key: rows can only be added' : '· Read-only: no primary key'}
            </span>
          )}
          {unsaved && (
            <span
              className={`flex min-w-0 items-center gap-2 text-ink @max-[760px]:order-last @max-[760px]:w-full @max-[760px]:pb-1.5 @min-[760px]:ml-2 ${FADE_IN}`}
            >
              <span className="min-w-0 truncate" title={unsaved}>
                {saving ? 'Saving…' : unsaved}
              </span>
              <Button disabled={saving} onClick={() => discardEdits(tab.id)} className="h-6">
                Discard
              </Button>
              <Button disabled={saving} onClick={() => setReviewing(true)} className="h-6">
                Review SQL…
              </Button>
              <Button
                variant="primary"
                disabled={saving}
                onClick={() => void saveEdits(tab.id)}
                className="h-6"
              >
                Save
              </Button>
            </span>
          )}
          <div className="ml-auto flex items-center">
            {!tab.isView && (
              <>
                <IconButton
                  label="Add row"
                  disabled={!canAdd || loading || saving}
                  onClick={() => {
                    justAdded.current = addRow(tab.id)
                  }}
                >
                  <PlusIcon />
                </IconButton>
                <IconButton
                  label={restores ? 'Restore row' : 'Delete row'}
                  disabled={!selected || !canDelete(selected) || loading || saving}
                  onClick={() => selected && toggleDeleted(selected)}
                >
                  {restores ? <RestoreRowIcon /> : <TrashIcon />}
                </IconButton>
                <span aria-hidden className="mx-1 h-4 w-px bg-line" />
              </>
            )}
            <IconButton
              label="Previous page"
              disabled={tab.page === 0 || loading}
              onClick={() => updateTable(tab.id, { page: tab.page - 1 })}
            >
              <PreviousIcon />
            </IconButton>
            <span className="min-w-12 text-center tabular-nums" aria-label={`Page ${tab.page + 1}`}>
              {tab.page + 1}
            </span>
            <IconButton
              label="Next page"
              disabled={!shown?.more || loading}
              onClick={() => updateTable(tab.id, { page: tab.page + 1 })}
            >
              <NextIcon />
            </IconButton>
            <IconButton label="Refresh" disabled={loading} onClick={() => setReloads((n) => n + 1)}>
              <RefreshIcon />
            </IconButton>
          </div>
        </div>
      </div>
      <SqlDialog
        title={`Changes to “${tab.title}”`}
        description="Save runs this in one transaction: if a statement fails, nothing is saved."
        script={
          reviewing && unsaved && !saving ? saveScript(type, editStatements(type, tab)) : null
        }
        onClose={() => setReviewing(false)}
      >
        <Button className="ml-auto" onClick={() => setReviewing(false)}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setReviewing(false)
            void saveEdits(tab.id)
          }}
        >
          Save
        </Button>
      </SqlDialog>
    </div>
  )
}
