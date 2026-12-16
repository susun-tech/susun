import { memo } from 'react'
import type { Status } from '@shared/schemaDiff'
import type { ColumnInfo, TableRef } from '@shared/types'
import { ForeignKeyIcon, PrimaryKeyIcon, TableIcon } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import type { PreviewMode } from '@renderer/store/tabs'
import { titleLines } from './model'
import { Table } from './parts'
import type { PreviewRow } from './preview'

// A table in the diagram, with what its box needs. Its size is `nodeSize`'s.
export interface DiagramTable {
  id: string
  table: TableRef
  columns: ColumnInfo[]
  width: number
  height: number
  // The diagram's own table, whose header is tinted.
  own: boolean
  // What each foreign key column refers to, e.g. `accounts.id`.
  references: Map<string, string[]>
  // In a preview (PreviewBox draws it): what the change does to the table, every row of either
  // side, and how tall the box is on each side. `height` is then its tallest.
  preview?: {
    status: Status
    was?: TableRef
    rows: PreviewRow[]
    heights: Record<PreviewMode, number>
  }
}

function describe(column: ColumnInfo, references: string[] | undefined): string {
  const parts = [`${column.name} ${column.dataType}`]
  if (column.primaryKey) parts.push('primary key')
  if (!column.nullable && !column.primaryKey) parts.push('not null')
  for (const target of references ?? []) parts.push(`→ ${target}`)
  return parts.join(', ')
}

// A table's box: its name, then its columns with their types, a key on the primary key's and a
// link on foreign keys'. Zoomed too far out to read (the canvas has `data-far`), it shows only its
// name, as large as fits. It can be dragged, focused (the arrow keys go to the nearest table that
// way, Alt with an arrow moves it) and opened with a double-click or Enter.
export const TableBox = memo(function TableBox({
  item,
  onOpen,
  onLit
}: {
  item: DiagramTable
  onOpen: (table: TableRef) => void
  // The table is under the pointer or focused (or no longer), so its lines light up.
  onLit: (how: 'hovered' | 'focused', id: string | null) => void
}): React.JSX.Element {
  const { id, table, columns, own, references } = item
  const name = table.schema ? `${table.schema}.${table.name}` : table.name
  const count = `${columns.length} ${columns.length === 1 ? 'column' : 'columns'}`
  const title = titleLines(table.name, item)
  return (
    <Table
      value={id}
      label={name}
      role="group"
      aria-label={`${name}, ${count}`}
      title="Double-click to open its data"
      style={{ width: item.width }}
      className={cn(
        'overflow-hidden rounded-[6px] border border-line bg-surface text-[12px] shadow-sm outline-none select-none',
        'focus:border-accent focus:outline-1 focus:outline-accent data-dragging:z-10 data-dragging:cursor-grabbing data-dragging:shadow-md',
        own && 'group-data-far/canvas:bg-accent/15'
      )}
      onDoubleClick={() => onOpen(table)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen(table)
      }}
      onPointerEnter={() => onLit('hovered', id)}
      onPointerLeave={() => onLit('hovered', null)}
      onFocus={() => onLit('focused', id)}
      onBlur={() => onLit('focused', null)}
    >
      <div
        className={cn(
          'flex h-8 items-center gap-1.5 border-b border-line bg-sunken px-2.5 font-semibold group-data-far/canvas:invisible',
          own && 'bg-accent/15'
        )}
      >
        <span className="text-muted">
          <TableIcon />
        </span>
        <span className="truncate">
          {table.schema && <span className="font-normal text-muted">{table.schema}.</span>}
          {table.name}
        </span>
      </div>
      <div className="py-1 group-data-far/canvas:invisible">
        {columns.length === 0 && (
          <p className="flex h-[22px] items-center px-2.5 text-muted italic">No columns</p>
        )}
        {columns.map((c) => {
          const refs = references.get(c.name)
          return (
            <div
              key={c.name}
              title={describe(c, refs)}
              className="flex h-[22px] items-center gap-1.5 px-2.5"
            >
              <span
                className={cn('flex w-3 shrink-0', c.primaryKey ? 'text-accent' : 'text-muted')}
              >
                {c.primaryKey ? <PrimaryKeyIcon /> : refs ? <ForeignKeyIcon /> : null}
              </span>
              <span className={cn('min-w-0 truncate', c.primaryKey && 'font-semibold')}>
                {c.name}
              </span>
              <span className="ml-auto min-w-0 shrink truncate pl-2 font-mono text-[11px] text-muted">
                {c.dataType}
              </span>
            </div>
          )
        })}
      </div>
      {/* The name alone, for a diagram zoomed far out: sized to read at that zoom, up to what
          fits the box. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 hidden flex-col items-center justify-center text-center leading-[1.15] font-semibold group-data-far/canvas:flex"
        style={{ fontSize: `min(calc(13px / var(--zoom)), ${title.size}px)` }}
      >
        {title.lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </div>
    </Table>
  )
})
