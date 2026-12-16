import { memo } from 'react'
import type { Status } from '@shared/schemaDiff'
import type { TableRef } from '@shared/types'
import { ForeignKeyIcon, PrimaryKeyIcon, TableIcon } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import type { PreviewMode } from '@renderer/store/tabs'
import { titleLines } from './model'
import { Table } from './parts'
import { rowText, shownIn, type PreviewRow } from './preview'
import type { DiagramTable } from './TableBox'

// How long a preview takes to go from one side to another, for the rows, tables and lines alike.
export const SWITCH_MS = 260

const MOVES = 'duration-[260ms] ease-out motion-reduce:transition-none'

const WORDS: Record<Status, string> = {
  same: '',
  added: 'added',
  removed: 'removed',
  changed: 'changed'
}

// The mark at the end of a row the change touches, among the changes.
const MARKS: Record<Status, string> = { same: '', added: '+', removed: '−', changed: '~' }

const MARK_LOOKS: Record<Status, string> = {
  same: '',
  added: 'text-ok',
  removed: 'text-danger',
  changed: 'text-altered'
}

const ROW_LOOKS: Record<Status, string> = {
  same: '',
  added: 'bg-ok/15',
  removed: 'bg-danger/12',
  changed: 'bg-altered/12'
}

const BADGES: Record<Status, string> = {
  same: '',
  added: 'New',
  removed: 'Dropped',
  changed: 'Changed'
}

const BADGE_LOOKS: Record<Status, string> = {
  same: '',
  added: 'bg-ok/15 text-ok',
  removed: 'bg-danger/12 text-danger',
  changed: 'bg-altered/15 text-altered'
}

function nameOf(table: TableRef): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name
}

function Row({ row, mode }: { row: PreviewRow; mode: PreviewMode }): React.JSX.Element {
  // An index is only listed among the changes.
  const shown = shownIn(row.status, mode) && (row.kind === 'column' || mode === 'changes')
  const marked = mode === 'changes' && row.status !== 'same'
  const { name, detail } = rowText(row, mode)
  const key = mode === 'before' ? row.keyBefore : row.keyAfter || (marked && row.keyBefore)
  const link = mode === 'before' ? row.linkBefore : row.linkAfter || (marked && row.linkBefore)
  const said = [
    `${name} ${detail}`.trim(),
    ...(marked ? [WORDS[row.status]] : []),
    ...(mode === 'changes' ? row.notes : [])
  ].join(', ')
  return (
    <div
      role="listitem"
      aria-label={said}
      title={shown ? said : undefined}
      aria-hidden={!shown}
      className={cn(
        'flex items-center gap-1.5 overflow-hidden px-2.5 transition-[height,opacity]',
        MOVES,
        shown ? 'h-[22px] opacity-100' : 'h-0 opacity-0',
        marked && ROW_LOOKS[row.status]
      )}
    >
      <span className={cn('flex w-3 shrink-0', key ? 'text-accent' : 'text-muted')}>
        {row.kind === 'index' ? (
          <span className="font-mono text-[9px] leading-none">IX</span>
        ) : key ? (
          <PrimaryKeyIcon />
        ) : link ? (
          <ForeignKeyIcon />
        ) : null}
      </span>
      <span
        className={cn(
          'min-w-0 truncate',
          key && 'font-semibold',
          marked && row.status === 'removed' && 'line-through'
        )}
      >
        {name}
      </span>
      <span className="ml-auto min-w-0 shrink truncate pl-2 font-mono text-[11px] text-muted">
        {detail}
      </span>
      {marked && (
        <span
          aria-label={WORDS[row.status]}
          className={cn('w-2.5 shrink-0 text-center font-semibold', MARK_LOOKS[row.status])}
        >
          {MARKS[row.status]}
        </span>
      )}
    </div>
  )
}

// A table's box in a preview: its columns of both sides, those the change adds, removes or
// alters marked among the changes, and only one side's on that side. Rows the side doesn't have
// close up, and a table it doesn't have fades away, over SWITCH_MS, so going from before to
// after shows the change happen. Like TableBox it can be dragged, focused and opened.
export const PreviewBox = memo(function PreviewBox({
  item,
  mode,
  onOpen,
  onLit
}: {
  item: DiagramTable
  mode: PreviewMode
  onOpen: (table: TableRef) => void
  onLit: (how: 'hovered' | 'focused', id: string | null) => void
}): React.JSX.Element | null {
  const { id, table, preview } = item
  if (!preview) return null
  const { status, was, rows } = preview
  const shown = shownIn(status, mode)
  const marked = mode === 'changes' && status !== 'same'
  // The table as the database has it now, to open: none yet for one the change makes.
  const existing = status === 'added' ? null : (was ?? table)
  const now = mode === 'before' ? (was ?? table) : table
  const renamed = mode === 'changes' && was ? `${nameOf(was)} → ` : ''
  const label = `${renamed}${nameOf(now)}`
  const title = titleLines(now.name, item)
  return (
    <Table
      value={id}
      label={label}
      role="group"
      aria-label={marked ? `${label}, ${BADGES[status].toLowerCase()}` : label}
      aria-hidden={!shown}
      inert={!shown}
      title={existing && shown ? 'Double-click to open its data' : undefined}
      style={{ width: item.width }}
      className={cn(
        'overflow-hidden rounded-[6px] border border-line bg-surface text-[12px] shadow-sm outline-none select-none',
        'focus:border-accent focus:outline-1 focus:outline-accent data-dragging:z-10 data-dragging:cursor-grabbing data-dragging:shadow-md',
        'transition-[opacity,scale]',
        MOVES,
        'motion-reduce:transition-opacity motion-reduce:duration-[160ms]',
        shown ? 'scale-100 opacity-100' : 'pointer-events-none scale-[0.97] opacity-0',
        marked && status === 'added' && 'border-ok/60',
        marked && status === 'removed' && 'border-danger/60'
      )}
      onDoubleClick={() => existing && onOpen(existing)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && existing) onOpen(existing)
      }}
      onPointerEnter={() => onLit('hovered', id)}
      onPointerLeave={() => onLit('hovered', null)}
      onFocus={() => onLit('focused', id)}
      onBlur={() => onLit('focused', null)}
    >
      <div className="flex h-8 items-center gap-1.5 border-b border-line bg-sunken px-2.5 font-semibold group-data-far/canvas:invisible">
        <span className="text-muted">
          <TableIcon />
        </span>
        <span className={cn('truncate', marked && status === 'removed' && 'line-through')}>
          {renamed && <span className="font-normal text-muted">{renamed}</span>}
          {now.schema && <span className="font-normal text-muted">{now.schema}.</span>}
          {now.name}
        </span>
        {marked && (
          <span
            className={cn(
              'ml-auto shrink-0 rounded-[4px] px-1.5 py-px text-[10px] font-semibold',
              BADGE_LOOKS[status]
            )}
          >
            {was ? 'Renamed' : BADGES[status]}
          </span>
        )}
      </div>
      <div role="list" className="py-1 group-data-far/canvas:invisible">
        {rows.map((row) => (
          <Row key={row.id} row={row} mode={mode} />
        ))}
      </div>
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
