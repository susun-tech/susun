import { useEffect, useState } from 'react'
import type { ColumnInfo } from '@shared/types'
import { Segmented } from '@renderer/components/ui'
import { ExportMenu } from '@renderer/features/export/ExportMenu'
import { exportTable } from '@renderer/features/export/exports'
import { useSession } from '@renderer/store/session'
import { useTabs, type TableTabState, type TableView } from '@renderer/store/tabs'
import { StructureView } from './structure/StructureView'
import { TableData } from './TableData'

type Loaded = { columns: ColumnInfo[] } | { error: string }

const VIEWS: { value: TableView; label: string }[] = [
  { value: 'data', label: 'Data' },
  { value: 'structure', label: 'Structure' }
]

// A table's tab: its rows (TableData) or its structure (StructureView, which can change it), as
// the switch in the header chooses. The columns load either way, since the rows' order and the
// grid's headers use them. A table not made yet (New table) shows only its structure.
export function TableTab({
  tab,
  connectionId
}: {
  tab: TableTabState
  connectionId: string
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const type = useSession((s) => s.session?.type ?? 'postgres')
  const reconnects = useSession((s) => s.reconnects)
  const schemaChanges = useSession((s) => s.schemaChanges)
  const updateTable = useTabs((s) => s.updateTable)
  const { schema, name } = tab.table
  const creating = tab.creating === true

  useEffect(() => {
    if (creating) return
    let current = true
    window.api.db.listColumns(connectionId, { schema, name }).then(
      (columns) => current && setLoaded({ columns }),
      (err: Error) => current && setLoaded({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, schema, name, creating, reconnects, schemaChanges])

  const columns = loaded && 'columns' in loaded ? loaded.columns : null

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-3">
        <h2 className="min-w-0 truncate font-semibold select-text">
          {creating ? (
            'New table'
          ) : (
            <>
              {schema && <span className="font-normal text-muted">{schema}.</span>}
              {name}
            </>
          )}
        </h2>
        {columns && !creating && (
          <span className="shrink-0 text-[12px] text-muted">
            {columns.length} {columns.length === 1 ? 'column' : 'columns'}
          </span>
        )}
        {!creating && (
          <div className="ml-auto flex items-center gap-2">
            <ExportMenu
              tooltip={
                tab.filter
                  ? 'Export the rows that pass the filter'
                  : 'Export every row of the table'
              }
              onExport={(format) =>
                exportTable(connectionId, format, {
                  table: tab.table,
                  filter: tab.filter,
                  order: tab.order && [tab.order]
                })
              }
            />
            <Segmented
              legend="Show"
              hideLegend
              value={tab.view}
              options={VIEWS}
              onChange={(view) => updateTable(tab.id, { view })}
            />
          </div>
        )}
      </div>
      {tab.view === 'data' && !creating ? (
        <TableData
          tab={tab}
          connectionId={connectionId}
          type={type}
          // If the columns can't be read, the rows still can, just without primary key order.
          columns={loaded && 'error' in loaded ? [] : columns}
        />
      ) : (
        <StructureView tab={tab} connectionId={connectionId} type={type} />
      )}
    </div>
  )
}
