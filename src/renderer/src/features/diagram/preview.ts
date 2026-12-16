import {
  diffSchema,
  refKey,
  type SchemaPreview,
  type Status,
  type TableDiff
} from '@shared/schemaDiff'
import type { ColumnInfo, TableRef } from '@shared/types'
import type { DiagramScope, PreviewMode } from '@renderer/store/tabs'
import { boxHeight, nodeSize } from './model'

// What a preview's diagram draws: the tables a change touches and those around them, with every
// column of either side, and the foreign keys' lines, each marked with what the change does to
// it. Pure, with unit tests; DiagramTab lays it out and Canvas draws it.

// A row of a table's box: a column, or (only where the change touches one) an index.
export interface PreviewRow {
  // What lines attach to and React keys by. A column's is its name afterwards (before, if it
  // was removed).
  id: string
  kind: 'column' | 'index'
  status: Status
  // The name on each side. Both are set and differ for a renamed one.
  before?: string
  after?: string
  // A column's type on each side; an index's columns.
  detailBefore?: string
  detailAfter?: string
  // A column in the primary key, or in a foreign key, on each side.
  keyBefore: boolean
  keyAfter: boolean
  linkBefore: boolean
  linkAfter: boolean
  // What changed, in words.
  notes: string[]
}

export interface PreviewTable {
  id: string
  // As it is afterwards, or as it was if the change removes it.
  table: TableRef
  // What it was called, if the change renames it.
  was?: TableRef
  status: Status
  rows: PreviewRow[]
}

export interface PreviewLine {
  id: string
  source: string
  target: string
  // The rows it attaches to, or null for the table's header.
  from: string | null
  to: string | null
  status: Status
}

export interface PreviewModel {
  tables: PreviewTable[]
  lines: PreviewLine[]
  diffs: TableDiff[]
}

// Whether something with this status is there on a side: an added one isn't before, a removed one
// isn't after. Seen in 'changes', both are.
export function shownIn(status: Status, mode: PreviewMode): boolean {
  if (mode === 'before') return status !== 'added'
  if (mode === 'after') return status !== 'removed'
  return true
}

// A table's rows on a side. Indexes are only listed among the changes.
export function rowsIn(rows: PreviewRow[], mode: PreviewMode): PreviewRow[] {
  return rows.filter((r) => shownIn(r.status, mode) && (r.kind === 'column' || mode === 'changes'))
}

// A row's name and detail as a side shows them: both sides' in 'changes' when they differ.
export function rowText(row: PreviewRow, mode: PreviewMode): { name: string; detail: string } {
  const pick = (before: string | undefined, after: string | undefined): string => {
    if (mode === 'before') return before ?? after ?? ''
    if (mode === 'after') return after ?? before ?? ''
    if (before !== undefined && after !== undefined && before !== after) {
      return `${before} → ${after}`
    }
    return after ?? before ?? ''
  }
  return { name: pick(row.before, row.after), detail: pick(row.detailBefore, row.detailAfter) }
}

function columnRows(diff: TableDiff): PreviewRow[] {
  const linked = (side: 'before' | 'after'): Set<string> =>
    new Set(diff.foreignKeys.flatMap((k) => k[side]?.columns ?? []))
  const linkedBefore = linked('before')
  const linkedAfter = linked('after')
  return diff.columns.map((c) => ({
    id: c.name,
    kind: 'column',
    status: c.status,
    before: c.before?.name,
    after: c.after?.name,
    detailBefore: c.before?.type,
    detailAfter: c.after?.type,
    keyBefore: c.keyBefore,
    keyAfter: c.keyAfter,
    linkBefore: c.before !== undefined && linkedBefore.has(c.before.name),
    linkAfter: c.after !== undefined && linkedAfter.has(c.after.name),
    notes: c.notes
  }))
}

function indexRows(diff: TableDiff): PreviewRow[] {
  return diff.indexes
    .filter((i) => i.status !== 'same')
    .map((i) => ({
      id: `index:${i.name}`,
      kind: 'index',
      status: i.status,
      before: i.before?.name,
      after: i.after?.name,
      detailBefore: i.before && (i.before.definition ? 'expression' : i.before.columns.join(', ')),
      detailAfter: i.after && (i.after.definition ? 'expression' : i.after.columns.join(', ')),
      keyBefore: false,
      keyAfter: false,
      linkBefore: false,
      linkAfter: false,
      notes: i.notes
    }))
}

function plainRows(columns: ColumnInfo[], linked: Set<string>): PreviewRow[] {
  return columns.map((c) => ({
    id: c.name,
    kind: 'column',
    status: 'same',
    before: c.name,
    after: c.name,
    detailBefore: c.dataType,
    detailAfter: c.dataType,
    keyBefore: c.primaryKey,
    keyAfter: c.primaryKey,
    linkBefore: linked.has(c.name),
    linkAfter: linked.has(c.name),
    notes: []
  }))
}

// The tables and lines of a preview. 'related' is the tables the change touches and those a
// foreign key joins to them on either side; 'all' adds every other table of their schemas.
export function previewModel(data: SchemaPreview, scope: DiagramScope): PreviewModel {
  const diffs = diffSchema(data.before, data.after, data.renames)
  const touched = diffs.filter((d) => d.status !== 'same')

  // Each table's id, and the ids by the name a table has on each side.
  const tables: PreviewTable[] = []
  const idBefore = new Map<string, string>()
  const idAfter = new Map<string, string>()
  for (const diff of touched) {
    const key = refKey(diff.table)
    // A removed table may share its name with one the change makes or renames to it.
    const id = diff.status === 'removed' && idAfter.has(key) ? `${key}:removed` : key
    if (diff.status !== 'added') idBefore.set(refKey(diff.was ?? diff.table), id)
    if (diff.status !== 'removed') idAfter.set(key, id)
    tables.push({
      id,
      table: diff.table,
      ...(diff.was && { was: diff.was }),
      status: diff.status,
      rows: [...columnRows(diff), ...indexRows(diff)]
    })
  }

  // The other tables are as the database has them, with their foreign keys as lines.
  const others = data.tables.filter((t) => !idBefore.has(refKey(t.table)))
  const otherKeys = data.keys.filter((k) => !idBefore.has(refKey(k.table)))
  for (const t of others) {
    const key = refKey(t.table)
    idBefore.set(key, key)
    idAfter.set(key, key)
  }

  const byId = new Map(tables.map((t) => [t.id, t]))
  // Where a foreign key's line runs on a side: to which table, between which rows. A column's
  // row is found by the name it has on that side; an untouched table's rows are its columns'.
  type Ends = Pick<PreviewLine, 'target' | 'from' | 'to'>
  const ends = (
    source: string,
    key: { columns: string[]; references: TableRef; referencedColumns: string[] } | undefined,
    side: 'before' | 'after'
  ): Ends | null => {
    if (!key) return null
    const target = (side === 'before' ? idBefore : idAfter).get(refKey(key.references))
    if (target === undefined) return null
    const row = (table: string, column: string | undefined): string | null => {
      if (column === undefined) return null
      const touchedTable = byId.get(table)
      if (!touchedTable) return column
      return touchedTable.rows.find((r) => r.kind === 'column' && r[side] === column)?.id ?? null
    }
    return { target, from: row(source, key.columns[0]), to: row(target, key.referencedColumns[0]) }
  }
  const lines: PreviewLine[] = []
  const line = (source: string, at: Ends | null, status: Status): void => {
    if (at) lines.push({ id: `line${lines.length}`, source, ...at, status })
  }
  for (const table of tables) {
    const diff = touched[tables.indexOf(table)]
    for (const key of diff.foreignKeys) {
      const before = ends(table.id, key.before, 'before')
      const after = ends(table.id, key.after, 'after')
      // A new or removed table's keys come and go with it.
      const status = diff.status === 'changed' ? key.status : diff.status
      const moved =
        before &&
        after &&
        (before.target !== after.target || before.from !== after.from || before.to !== after.to)
      if (moved) {
        // Joining other columns or another table: the old line goes and a new one comes.
        line(table.id, before, 'removed')
        line(table.id, after, 'added')
      } else {
        line(table.id, after ?? before, status)
      }
    }
  }
  // An untouched table's key to one the change renames still leads to it.
  for (const key of otherKeys)
    line(refKey(key.table), ends(refKey(key.table), key, 'before'), 'same')

  // Which of the other tables to draw.
  const schemas = new Set(touched.map((d) => d.table.schema ?? null))
  const touching = new Set<string>()
  for (const l of lines) {
    if (byId.has(l.source)) touching.add(l.target)
    if (byId.has(l.target)) touching.add(l.source)
  }
  const linkedColumns = new Map<string, Set<string>>()
  for (const key of otherKeys) {
    const id = refKey(key.table)
    const set = linkedColumns.get(id) ?? new Set<string>()
    for (const column of key.columns) set.add(column)
    linkedColumns.set(id, set)
  }
  for (const t of others) {
    const id = refKey(t.table)
    const wanted = scope === 'all' ? schemas.has(t.table.schema ?? null) : touching.has(id)
    if (!wanted) continue
    tables.push({
      id,
      table: t.table,
      status: 'same',
      rows: plainRows(t.columns, linkedColumns.get(id) ?? new Set())
    })
  }
  const drawn = new Set(tables.map((t) => t.id))
  return {
    tables,
    lines: lines.filter((l) => drawn.has(l.source) && drawn.has(l.target)),
    diffs
  }
}

// A table's box in a preview: as wide as its longest row on any side needs, and as tall on each
// side as that side's rows.
export function previewSize(table: PreviewTable): {
  width: number
  heights: Record<PreviewMode, number>
} {
  const widest = (mode: PreviewMode): ColumnInfo[] =>
    rowsIn(table.rows, mode).map((row) => {
      const { name, detail } = rowText(row, mode)
      // The mark at a changed row's end takes room too.
      const mark = mode === 'changes' && row.status !== 'same' ? '   ' : ''
      return {
        name,
        dataType: detail + mark,
        nullable: true,
        defaultValue: null,
        primaryKey: false
      }
    })
  const title = (mode: PreviewMode): TableRef =>
    mode === 'before' ? (table.was ?? table.table) : table.table
  // The status's badge, beside the name.
  const badge = table.status === 'same' ? 0 : 70
  const modes = ['before', 'changes', 'after'] as const
  const width = Math.max(...modes.map((m) => nodeSize(title(m), widest(m)).width + badge))
  return {
    width: Math.min(420, width),
    heights: {
      before: boxHeight(rowsIn(table.rows, 'before').length),
      changes: boxHeight(rowsIn(table.rows, 'changes').length),
      after: boxHeight(rowsIn(table.rows, 'after').length)
    }
  }
}
