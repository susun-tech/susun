import type { ColumnDef, EditedTable, ForeignKeyDef, IndexDef, TableDef } from './ddl'
import type { ColumnInfo, ForeignKeyInfo, TableRef } from './types'

// What a change does to a database's tables: two sets of definitions, before and after, compared
// table by table, column by column. Pure, with unit tests in schemaDiff.test.ts. The preview
// diagram (features/diagram) draws the result; the definitions come from a table's unsaved edits
// in the Structure view, or from a script tried in a transaction and rolled back
// (src/main/preview.ts).

export type Status = 'same' | 'added' | 'removed' | 'changed'

// A table's key here and in a diagram (`tableKey` in features/diagram/model.ts makes the same).
export function refKey(table: TableRef): string {
  return JSON.stringify([table.schema ?? null, table.name])
}

// What is known to be a rename rather than a drop and an add: the Structure view knows which of
// its rows was renamed. `columns` and `indexes` are old names by new. A script's preview has
// none: the database can't say that a column that went and one that came are the same one.
export interface TableRenames {
  from: TableRef
  to: TableRef
  columns: Record<string, string>
  indexes: Record<string, string>
}

export interface ColumnDiff {
  status: Status
  // Its name afterwards, or the one it had if it was removed.
  name: string
  // The name it had, if it was renamed.
  was?: string
  before?: ColumnDef
  after?: ColumnDef
  // Whether it is in the primary key.
  keyBefore: boolean
  keyAfter: boolean
  // What changed about it, in words.
  notes: string[]
}

export interface IndexDiff {
  status: Status
  name: string
  was?: string
  before?: IndexDef
  after?: IndexDef
  notes: string[]
}

export interface KeyDiff {
  status: Status
  before?: ForeignKeyDef
  after?: ForeignKeyDef
  notes: string[]
}

export interface TableDiff {
  status: Status
  // As it is afterwards, or as it was if it was removed.
  table: TableRef
  // What it was called, if it was renamed.
  was?: TableRef
  // Every column of either side: those that stay in the order they have afterwards, a removed
  // one after the column it followed.
  columns: ColumnDiff[]
  indexes: IndexDiff[]
  foreignKeys: KeyDiff[]
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function sameRef(a: TableRef, b: TableRef): boolean {
  return a.name === b.name && (a.schema ?? null) === (b.schema ?? null)
}

function columnNotes(
  before: ColumnDef,
  after: ColumnDef,
  keyBefore: boolean,
  keyAfter: boolean
): string[] {
  const notes: string[] = []
  if (before.name !== after.name) notes.push(`renamed from ${before.name}`)
  if (before.type.trim() !== after.type.trim()) notes.push(`type ${before.type} → ${after.type}`)
  if (before.nullable !== after.nullable) {
    notes.push(after.nullable ? 'now allows NULL' : 'now NOT NULL')
  }
  if (before.default !== after.default) {
    notes.push(`default ${before.default ?? 'none'} → ${after.default ?? 'none'}`)
  }
  if (before.autoIncrement !== after.autoIncrement) {
    notes.push(
      after.autoIncrement ? 'now numbered by the database' : 'no longer numbered by the database'
    )
  }
  if ((before.generated ?? '') !== (after.generated ?? '')) notes.push('expression changed')
  if (before.comment !== after.comment) notes.push('comment changed')
  if (keyBefore !== keyAfter) {
    notes.push(keyAfter ? 'added to the primary key' : 'removed from the primary key')
  }
  return notes
}

function diffColumns(
  before: TableDef | undefined,
  after: TableDef | undefined,
  renamed: Record<string, string>
): ColumnDiff[] {
  const keyBefore = new Set(before?.primaryKey)
  const keyAfter = new Set(after?.primaryKey)
  const left = new Map(before?.columns.map((c) => [c.name, c]))
  const diffs: ColumnDiff[] = []
  // Where each of the earlier columns ended up, to put a removed one after the one it followed.
  const placed = new Map<string, ColumnDiff>()
  for (const column of after?.columns ?? []) {
    const old = left.get(renamed[column.name] ?? column.name)
    if (!old) {
      diffs.push({
        status: before ? 'added' : 'same',
        name: column.name,
        after: column,
        keyBefore: false,
        keyAfter: keyAfter.has(column.name),
        notes: []
      })
      continue
    }
    left.delete(old.name)
    const inBefore = keyBefore.has(old.name)
    const inAfter = keyAfter.has(column.name)
    const notes = columnNotes(old, column, inBefore, inAfter)
    const diff: ColumnDiff = {
      status: notes.length ? 'changed' : 'same',
      name: column.name,
      ...(old.name !== column.name && { was: old.name }),
      before: old,
      after: column,
      keyBefore: inBefore,
      keyAfter: inAfter,
      notes
    }
    diffs.push(diff)
    placed.set(old.name, diff)
  }
  let previous: ColumnDiff | undefined
  for (const column of before?.columns ?? []) {
    const kept = placed.get(column.name)
    if (kept) {
      previous = kept
      continue
    }
    const diff: ColumnDiff = {
      status: after ? 'removed' : 'same',
      name: column.name,
      before: column,
      keyBefore: keyBefore.has(column.name),
      keyAfter: false,
      notes: []
    }
    diffs.splice(previous ? diffs.indexOf(previous) + 1 : 0, 0, diff)
    previous = diff
  }
  return diffs
}

function indexNotes(before: IndexDef, after: IndexDef, columnsBefore: string[]): string[] {
  const notes: string[] = []
  if (before.name !== after.name) notes.push(`renamed from ${before.name}`)
  if ((before.definition ?? '') !== (after.definition ?? '')) notes.push('definition changed')
  else if (!sameList(columnsBefore, after.columns)) {
    notes.push(`columns ${before.columns.join(', ')} → ${after.columns.join(', ')}`)
  }
  if (before.unique !== after.unique) notes.push(after.unique ? 'now unique' : 'no longer unique')
  return notes
}

function diffIndexes(
  before: TableDef | undefined,
  after: TableDef | undefined,
  renamed: Record<string, string>,
  // An earlier column's name as it is afterwards.
  now: (column: string) => string
): IndexDiff[] {
  const left = new Map(before?.indexes.map((i) => [i.name, i]))
  const diffs: IndexDiff[] = []
  for (const index of after?.indexes ?? []) {
    const old = left.get(renamed[index.name] ?? index.name)
    if (!old) {
      diffs.push({ status: before ? 'added' : 'same', name: index.name, after: index, notes: [] })
      continue
    }
    left.delete(old.name)
    const notes = indexNotes(old, index, old.columns.map(now))
    diffs.push({
      status: notes.length ? 'changed' : 'same',
      name: index.name,
      ...(old.name !== index.name && { was: old.name }),
      before: old,
      after: index,
      notes
    })
  }
  for (const index of left.values()) {
    diffs.push({ status: after ? 'removed' : 'same', name: index.name, before: index, notes: [] })
  }
  return diffs
}

// What tells one of a table's foreign keys from another: its name, or for one without (SQLite's)
// what it joins.
function keyId(key: ForeignKeyDef, now: (column: string) => string = (c) => c): string {
  return (
    key.name ||
    JSON.stringify([key.columns.map(now), refKey(key.references), key.referencedColumns])
  )
}

function keyNotes(before: ForeignKeyDef, after: ForeignKeyDef, columnsBefore: string[]): string[] {
  const notes: string[] = []
  const target = (k: ForeignKeyDef): string =>
    `${k.references.name} (${k.referencedColumns.join(', ')})`
  if (!sameList(columnsBefore, after.columns)) {
    notes.push(`columns ${before.columns.join(', ')} → ${after.columns.join(', ')}`)
  }
  if (
    !sameRef(before.references, after.references) ||
    !sameList(before.referencedColumns, after.referencedColumns)
  ) {
    notes.push(`refers to ${target(after)}, not ${target(before)}`)
  }
  if (before.onDelete !== after.onDelete) {
    notes.push(`on delete ${before.onDelete} → ${after.onDelete}`)
  }
  if (before.onUpdate !== after.onUpdate) {
    notes.push(`on update ${before.onUpdate} → ${after.onUpdate}`)
  }
  return notes
}

function diffKeys(
  before: TableDef | undefined,
  after: TableDef | undefined,
  now: (column: string) => string
): KeyDiff[] {
  const left = new Map(before?.foreignKeys.map((k) => [keyId(k, now), k]))
  const diffs: KeyDiff[] = []
  for (const key of after?.foreignKeys ?? []) {
    const old = left.get(keyId(key))
    if (!old) {
      diffs.push({ status: before ? 'added' : 'same', after: key, notes: [] })
      continue
    }
    left.delete(keyId(key))
    const notes = keyNotes(old, key, old.columns.map(now))
    diffs.push({ status: notes.length ? 'changed' : 'same', before: old, after: key, notes })
  }
  for (const key of left.values()) {
    diffs.push({ status: after ? 'removed' : 'same', before: key, notes: [] })
  }
  return diffs
}

function diffTable(
  before: TableDef | undefined,
  after: TableDef | undefined,
  renames: TableRenames | undefined
): TableDiff {
  const renamed = renames?.columns ?? {}
  const oldToNew = new Map(Object.entries(renamed).map(([to, from]) => [from, to]))
  const now = (column: string): string => oldToNew.get(column) ?? column
  const columns = diffColumns(before, after, renamed)
  const indexes = diffIndexes(before, after, renames?.indexes ?? {}, now)
  const foreignKeys = diffKeys(before, after, now)
  const table = (after ?? before) as TableDef
  if (!before || !after) {
    return {
      status: after ? 'added' : 'removed',
      table: table.table,
      columns,
      indexes,
      foreignKeys
    }
  }
  const moved = !sameRef(before.table, after.table)
  const changed =
    moved || [...columns, ...indexes, ...foreignKeys].some((part) => part.status !== 'same')
  return {
    status: changed ? 'changed' : 'same',
    table: after.table,
    ...(moved && { was: before.table }),
    columns,
    indexes,
    foreignKeys
  }
}

// Every table of either side, compared: those there afterwards in their order, then the removed.
export function diffSchema(
  before: TableDef[],
  after: TableDef[],
  renames: TableRenames[] = []
): TableDiff[] {
  const left = new Map(before.map((t) => [refKey(t.table), t]))
  const renamesTo = new Map(renames.map((r) => [refKey(r.to), r]))
  const diffs: TableDiff[] = []
  for (const table of after) {
    const key = refKey(table.table)
    const rename = renamesTo.get(key)
    const oldKey = rename ? refKey(rename.from) : key
    const old = left.get(oldKey)
    left.delete(oldKey)
    diffs.push(diffTable(old, table, rename))
  }
  for (const table of left.values()) diffs.push(diffTable(table, undefined, undefined))
  return diffs
}

// The two sides of a table's unsaved edits in the Structure view (`before` is null for a table
// being made), with what the editor knows to be renames.
export function editedSides(
  before: TableDef | null,
  edited: EditedTable
): { before: TableDef[]; after: TableDef[]; renames: TableRenames[] } {
  const table = { schema: edited.table.schema, name: edited.table.name.trim() }
  const columns: Record<string, string> = {}
  const indexes: Record<string, string> = {}
  const after: TableDef = {
    table,
    columns: edited.columns.map((edit) => {
      const { was, id: _id, refName: _refName, ...column } = edit
      const name = column.name.trim()
      if (was !== undefined && was !== name) columns[name] = was
      return { ...column, name }
    }),
    primaryKey: edited.primaryKey,
    indexes: edited.indexes.map((edit) => {
      const { was, id: _id, ...index } = edit
      if (was !== undefined && was !== index.name) indexes[index.name] = was
      return index
    }),
    foreignKeys: edited.foreignKeys.map((edit) => {
      const { was: _was, id: _id, ...key } = edit
      return key
    })
  }
  if (!before) return { before: [], after: [after], renames: [] }
  return {
    before: [before],
    after: [after],
    renames: [{ from: before.table, to: table, columns, indexes }]
  }
}

type Counted = Record<Exclude<Status, 'same'>, number>

export interface DiffCounts {
  tables: Counted
  columns: Counted
  indexes: Counted
  foreignKeys: Counted
}

// How many of each kind were added, removed and changed. What a new or a removed table holds
// isn't counted apart from the table. A table counts as changed only for its name: a change to a
// column is counted as the column's.
export function countChanges(diffs: TableDiff[]): DiffCounts {
  const none = (): Counted => ({ added: 0, removed: 0, changed: 0 })
  const counts: DiffCounts = {
    tables: none(),
    columns: none(),
    indexes: none(),
    foreignKeys: none()
  }
  for (const diff of diffs) {
    if (diff.status === 'added' || diff.status === 'removed') {
      counts.tables[diff.status]++
      continue
    }
    if (diff.was) counts.tables.changed++
    for (const kind of ['columns', 'indexes', 'foreignKeys'] as const) {
      for (const part of diff[kind]) if (part.status !== 'same') counts[kind][part.status]++
    }
  }
  return counts
}

const NAMES: Record<keyof DiffCounts, [one: string, many: string]> = {
  tables: ['table', 'tables'],
  columns: ['column', 'columns'],
  indexes: ['index', 'indexes'],
  foreignKeys: ['foreign key', 'foreign keys']
}

const VERBS: Record<Exclude<Status, 'same'>, string> = {
  added: 'added',
  removed: 'removed',
  changed: 'changed'
}

// The counts in words, a phrase each: "1 table added", "2 columns changed". The tables' one
// "changed" is a rename.
export function describeCounts(counts: DiffCounts): string[] {
  const phrases: string[] = []
  for (const kind of ['tables', 'columns', 'indexes', 'foreignKeys'] as const) {
    for (const status of ['added', 'removed', 'changed'] as const) {
      const n = counts[kind][status]
      if (!n) continue
      const verb = kind === 'tables' && status === 'changed' ? 'renamed' : VERBS[status]
      phrases.push(`${n.toLocaleString()} ${NAMES[kind][n === 1 ? 0 : 1]} ${verb}`)
    }
  }
  return phrases
}

// What a preview is made from: the tables a change touches, as they are and as it would leave
// them, and the rest of the database for the diagram to draw around them.
export interface SchemaPreview {
  before: TableDef[]
  after: TableDef[]
  renames: TableRenames[]
  // Every table of the database as it is now, with its columns, and every foreign key.
  tables: { table: TableRef; columns: ColumnInfo[] }[]
  keys: ForeignKeyInfo[]
}
