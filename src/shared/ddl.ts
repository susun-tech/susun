import { beginSql, qualifiedName, quoteIdent } from './sql'
import type { DbType, TableRef } from './types'

// A table's definition, and the SQL that creates it or changes one definition into another, for
// each database. Pure, with unit tests in ddl.test.ts. The main process reads definitions
// (src/main/db/describe.ts); the Structure view edits them and shows the SQL before it runs.

export interface ColumnDef {
  name: string
  // As the database spells it: `integer`, `character varying(40)`, `int(10) unsigned`, `TEXT`.
  type: string
  nullable: boolean
  // The default as an SQL expression (`0`, `'none'`, `now()`), or null for none.
  default: string | null
  // Numbered by the database: Postgres's identity, MySQL's auto_increment, SQLite's
  // AUTOINCREMENT (only on an INTEGER PRIMARY KEY).
  autoIncrement: boolean
  // Empty for none. SQLite has no column comments.
  comment: string
  // A generated column's expression. The editor leaves such a column as it is, but for its name.
  generated?: string
  // A generated column's value is kept in the table (STORED, SQL Server's PERSISTED), rather than
  // worked out when read.
  stored?: boolean
  // MySQL's attributes kept as they are when the column is written again: its collation, and
  // what EXTRA says besides auto_increment (`on update current_timestamp()`).
  collation?: string
  extra?: string
  // SQL Server: the name of the constraint that holds the default, which a change drops first.
  defaultName?: string
}

export interface IndexDef {
  name: string
  columns: string[]
  unique: boolean
  // An index on expressions, or partial, or of a kind other than the default: its whole CREATE
  // statement. The editor can only keep or drop it.
  definition?: string
  // Postgres: the index belongs to a UNIQUE constraint, so it is dropped as one.
  constraint?: boolean
}

export const FK_ACTIONS = ['no action', 'restrict', 'cascade', 'set null', 'set default'] as const

export type FkAction = (typeof FK_ACTIONS)[number]

export interface ForeignKeyDef {
  // Empty on SQLite, whose keys have none.
  name: string
  columns: string[]
  references: TableRef
  referencedColumns: string[]
  onUpdate: FkAction
  onDelete: FkAction
}

// A policy that limits which of the table's rows an account can use: a Postgres policy, or one
// predicate of a SQL Server security policy (which may have several, on several tables).
export interface RowPolicy {
  // SQL Server: the policy's own schema.
  schema?: string
  name: string
  // What it covers. Postgres: `all`, `select`, `insert`, `update` or `delete`. SQL Server: `filter`
  // (rows left out of reads), or `block` and when (`block after insert`).
  applies: string
  // SQL Server turns each policy on and off; Postgres the whole table.
  enabled: boolean
  // Postgres: the roles it is for, `public` being everyone.
  roles?: string[]
  // Postgres: a row must pass it whatever the other policies allow (AS RESTRICTIVE).
  restrictive?: boolean
  // The rule for rows that are there (USING; SQL Server's predicate) and for rows as they are
  // written (WITH CHECK), as SQL.
  using: string | null
  check: string | null
}

export interface RowSecurity {
  enabled: boolean
  // Postgres: it applies to the table's owner too.
  forced?: boolean
  policies: RowPolicy[]
}

export interface TableDef {
  table: TableRef
  // A view's columns, which can't be changed here.
  view?: boolean
  columns: ColumnDef[]
  primaryKey: string[]
  // Postgres's primary key constraint's name, which dropping it takes.
  primaryKeyName?: string
  indexes: IndexDef[]
  foreignKeys: ForeignKeyDef[]
  // Tables on Postgres and SQL Server, and a SQL Server view with a policy. Shown and scripted,
  // never edited here.
  rowSecurity?: RowSecurity
  // SQLite: what a rebuild must carry over. `triggers` are their CREATE statements; `blocked`
  // says why the table can't be rebuilt (it has what a definition here can't hold).
  sqlite?: {
    triggers: string[]
    withoutRowid: boolean
    strict: boolean
    blocked?: string
    // The table's own CREATE TABLE statement.
    sql?: string
  }
}

// An edited definition: each column, index and foreign key remembers the name it had (`was`),
// so a rename is told from a drop and an add. A new one has none, but has an `id` of the
// editor's, which its row is known by while its name is typed.
export interface EditedColumn extends ColumnDef {
  was?: string
  id?: string
  // The name the key, indexes and foreign keys know the column by, while its own is for the
  // moment another column's (`renameColumn`).
  refName?: string
}

export interface EditedIndex extends IndexDef {
  was?: string
  id?: string
}

export interface EditedForeignKey extends ForeignKeyDef {
  was?: string
  id?: string
}

export interface EditedTable extends Omit<TableDef, 'columns' | 'indexes' | 'foreignKeys'> {
  columns: EditedColumn[]
  indexes: EditedIndex[]
  foreignKeys: EditedForeignKey[]
}

// What an unnamed foreign key (SQLite's) is known by: its place.
function keyName(key: ForeignKeyDef, place: number): string {
  return key.name || `#${place}`
}

// The definition as the editor starts with it: everything remembering its own name.
export function startEditing(def: TableDef): EditedTable {
  return {
    ...def,
    columns: def.columns.map((c) => ({ ...c, was: c.name })),
    indexes: def.indexes.map((i) => ({ ...i, was: i.name })),
    foreignKeys: def.foreignKeys.map((f, place) => ({ ...f, was: keyName(f, place) }))
  }
}

// The references (primary key, indexes, foreign keys) of renamed columns, all at once, so names
// that trade places (`a` to `b` and `b` to `a`) end up on the right columns.
function renameReferences(def: EditedTable, renames: Map<string, string>): EditedTable {
  const rename = (names: string[]): string[] => names.map((n) => renames.get(n) ?? n)
  return {
    ...def,
    primaryKey: rename(def.primaryKey),
    indexes: def.indexes.map((i) => (i.definition ? i : { ...i, columns: rename(i.columns) })),
    foreignKeys: def.foreignKeys.map((k) => ({ ...k, columns: rename(k.columns) }))
  }
}

// Columns renamed while two columns shared a name keep the name their references use
// (`refName`). Once every column's name is its own, the references all take the new names.
function settleNames(def: EditedTable): EditedTable {
  const names = def.columns.map((c) => c.name)
  if (new Set(names).size !== names.length) return def
  const renames = new Map<string, string>()
  for (const c of def.columns) {
    if (c.refName !== undefined && c.refName !== c.name) renames.set(c.refName, c.name)
  }
  const settled = renames.size ? renameReferences(def, renames) : def
  return {
    ...settled,
    columns: settled.columns.map((c) => {
      if (c.refName === undefined) return c
      const own: EditedColumn = { ...c }
      delete own.refName
      return own
    })
  }
}

// Renames the column at `index`, and the column in the primary key, indexes and foreign keys that
// name it. While a name is typed it may for a moment be another column's: the references then
// keep the name they had (`refName`), so they still tell the two apart, and follow once the name
// is the column's own again (whichever column gives it up).
export function renameColumn(def: EditedTable, index: number, to: string): EditedTable {
  const column = def.columns[index]
  if (!column) return def
  const columns = def.columns.map((c, i) =>
    i === index ? { ...c, name: to, refName: c.refName ?? c.name } : c
  )
  return settleNames({ ...def, columns })
}

// Removes the column at `index`, and takes it out of the primary key. Its indexes and foreign
// keys stay, for the user to change: checkDefinition says which name a column no longer has.
export function removeColumn(def: EditedTable, index: number): EditedTable {
  const column = def.columns[index]
  if (!column) return def
  const known = column.refName ?? column.name
  return settleNames({
    ...def,
    columns: def.columns.filter((_, i) => i !== index),
    primaryKey: def.primaryKey.filter((c) => c !== known)
  })
}

// The statements that make a change, and how to run them. `transaction`: in one, so a failure
// undoes them all (Postgres and SQLite; MySQL commits each DDL statement as it runs).
// `foreignKeysOff`: SQLite's foreign key checks are off while they run, as a rebuild needs, and
// `checkForeignKeys` names the table to check afterwards, before the transaction commits.
export interface DdlPlan {
  statements: string[]
  transaction: boolean
  foreignKeysOff?: boolean
  checkForeignKeys?: TableRef
  // What the user should know before running it, in plain words.
  notes: string[]
}

// The plan as the script that runs it: the statements, with the transaction and SQLite's foreign
// key setting around them, as applyDdl (src/main/ipc.ts) runs them.
export function planScript(plan: DdlPlan, type: DbType): string {
  const lines = [
    ...(plan.foreignKeysOff ? ['pragma foreign_keys = off'] : []),
    ...(plan.transaction ? [beginSql(type)] : []),
    ...plan.statements,
    ...(plan.transaction ? ['commit'] : []),
    ...(plan.foreignKeysOff ? ['pragma foreign_keys = on'] : [])
  ]
  // On SQL Server a query tab sends a script a batch at a time, split at GO; a batch is compiled
  // whole, so a statement using a column an earlier one adds would fail in the same batch. Each
  // statement goes as its own batch, as applyDdl sends it. The tab stops at a batch that fails,
  // which would leave the transaction open with the changes before it: XACT_ABORT has SQL Server
  // roll it all back on any error instead. After a failure it stays on in that tab's session,
  // which only makes a later error there roll its transaction back too.
  if (type === 'mssql') {
    const batches = plan.transaction ? ['set xact_abort on', ...lines, 'set xact_abort off'] : lines
    return `${batches.join(';\ngo\n\n')};\ngo\n`
  }
  return `${lines.join(';\n\n')};\n`
}

function ident(type: DbType, name: string): string {
  return quoteIdent(type, name)
}

function list(type: DbType, names: string[]): string {
  return names.map((n) => ident(type, n)).join(', ')
}

function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`
}

// MySQL also takes a backslash as an escape in a string, unless told not to.
function mysqlLiteral(text: string): string {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
}

// What a problem with the definition is, before any SQL is made of it, or null if none.
export function checkDefinition(def: EditedTable): string | null {
  if (!def.table.name.trim()) return 'The table needs a name.'
  if (def.columns.length === 0) return 'A table needs at least one column.'
  const seen = new Set<string>()
  for (const c of def.columns) {
    const name = c.name.trim()
    if (!name) return 'Every column needs a name.'
    if (!c.type.trim() && !c.generated) return `Column “${name}” needs a type.`
    const key = name.toLowerCase()
    if (seen.has(key)) return `Two columns are named “${name}”.`
    seen.add(key)
  }
  const has = (column: string): boolean => seen.has(column.toLowerCase())
  for (const column of def.primaryKey) {
    if (!has(column)) return `The primary key names “${column}”, which isn’t a column.`
  }
  for (const index of def.indexes) {
    if (index.definition) continue
    if (!index.name.trim()) return 'Every index needs a name.'
    if (index.columns.length === 0) return `Index “${index.name}” needs a column.`
    const missing = index.columns.find((c) => !has(c))
    if (missing) return `Index “${index.name}” names “${missing}”, which isn’t a column.`
  }
  for (const key of def.foreignKeys) {
    const label = key.name ? `Foreign key “${key.name}”` : 'A foreign key'
    if (key.columns.length === 0) return `${label} needs a column.`
    const missing = key.columns.find((c) => !has(c))
    if (missing) return `${label} names “${missing}”, which isn’t a column.`
    if (!key.references.name) return `${label} needs the table it refers to.`
    if (key.referencedColumns.length !== key.columns.length) {
      return `${label} needs as many columns of the table it refers to as of this one.`
    }
  }
  return null
}

// --- Column definitions ---------------------------------------------------------------------

function columnSql(type: DbType, c: ColumnDef, inlinePrimaryKey = false): string {
  const parts = [ident(type, c.name), c.type]
  if (c.generated && type !== 'mssql') {
    // Postgres before 18 has only stored generated columns, and needs the word.
    const kind = c.stored ? ' stored' : ' virtual'
    const collate =
      type === 'mysql' && c.collation && isMysqlText(c.type) ? ` collate ${c.collation}` : ''
    const comment = type === 'mysql' && c.comment ? ` comment ${mysqlLiteral(c.comment)}` : ''
    return `${parts.join(' ')}${collate} generated always as (${c.generated})${kind}${c.nullable ? '' : ' not null'}${comment}`
  }
  if (type === 'postgres') {
    if (c.autoIncrement) parts.push('generated by default as identity')
    if (!c.nullable) parts.push('not null')
    if (c.default !== null && !c.autoIncrement) parts.push(`default ${c.default}`)
    return parts.join(' ')
  }
  if (type === 'mysql') {
    if (c.collation && isMysqlText(c.type)) parts.push(`collate ${c.collation}`)
    parts.push(c.nullable ? 'null' : 'not null')
    if (c.default !== null) parts.push(`default ${c.default}`)
    if (c.autoIncrement) parts.push('auto_increment')
    if (c.extra) parts.push(c.extra)
    if (c.comment) parts.push(`comment ${mysqlLiteral(c.comment)}`)
    return parts.join(' ')
  }
  if (type === 'mssql') {
    // Only a persisted computed column may be NOT NULL.
    if (c.generated) {
      const notNull = c.stored && !c.nullable ? ' not null' : ''
      return `${ident(type, c.name)} as ${c.generated}${c.stored ? ' persisted' : ''}${notNull}`
    }
    if (c.autoIncrement) parts.push('identity(1,1)')
    parts.push(c.nullable ? 'null' : 'not null')
    if (c.default !== null) parts.push(`default ${c.default}`)
    return parts.join(' ')
  }
  if (inlinePrimaryKey) parts.push(c.autoIncrement ? 'primary key autoincrement' : 'primary key')
  if (!c.nullable) parts.push('not null')
  if (c.default !== null) parts.push(`default ${c.default}`)
  return parts.join(' ')
}

function isMysqlText(type: string): boolean {
  return /^(var)?char\b|^(tiny|medium|long)?text\b|^enum\b|^set\b/i.test(type.trim())
}

function foreignKeySql(type: DbType, key: ForeignKeyDef): string {
  const name = key.name ? `constraint ${ident(type, key.name)} ` : ''
  // SQL Server has no RESTRICT: its NO ACTION is checked at once, which is what RESTRICT means.
  const action = (a: FkAction): FkAction => (type === 'mssql' && a === 'restrict' ? 'no action' : a)
  const onUpdate = action(key.onUpdate)
  const onDelete = action(key.onDelete)
  const actions = [
    onUpdate !== 'no action' ? ` on update ${onUpdate}` : '',
    onDelete !== 'no action' ? ` on delete ${onDelete}` : ''
  ].join('')
  return `${name}foreign key (${list(type, key.columns)}) references ${qualifiedName(type, key.references)} (${list(type, key.referencedColumns)})${actions}`
}

function indexSql(type: DbType, table: TableRef, index: IndexDef): string {
  if (index.definition) return index.definition
  const unique = index.unique ? 'unique ' : ''
  return `create ${unique}index ${ident(type, index.name)} on ${qualifiedName(type, table)} (${list(type, index.columns)})`
}

// SQLite writes AUTOINCREMENT on the column itself, which then must be the primary key alone.
function sqliteInlineKey(def: TableDef): string | null {
  if (def.primaryKey.length !== 1) return null
  const column = def.columns.find((c) => c.name === def.primaryKey[0])
  return column?.autoIncrement && /^integer$/i.test(column.type.trim()) ? column.name : null
}

// The CREATE TABLE statement and those of its indexes (and on Postgres, its comments).
export function createTableSql(type: DbType, def: TableDef, name: TableRef = def.table): string[] {
  const inline = type === 'sqlite' ? sqliteInlineKey(def) : null
  const lines = def.columns.map((c) => columnSql(type, c, c.name === inline))
  if (def.primaryKey.length && !inline) {
    const constraint =
      (type === 'postgres' || type === 'mssql') && def.primaryKeyName
        ? `constraint ${ident(type, def.primaryKeyName)} `
        : ''
    lines.push(`${constraint}primary key (${list(type, def.primaryKey)})`)
  }
  // SQLite's UNIQUE constraints are part of the table: their indexes can't be made on their own.
  const inTable = (index: IndexDef): boolean => type === 'sqlite' && Boolean(index.constraint)
  for (const index of def.indexes.filter(inTable))
    lines.push(`unique (${list(type, index.columns)})`)
  for (const key of def.foreignKeys) lines.push(foreignKeySql(type, key))
  let options = ''
  if (def.sqlite?.withoutRowid) options += ' without rowid'
  if (def.sqlite?.strict) options += `${options ? ',' : ''} strict`
  const statements = [
    `create table ${qualifiedName(type, name)} (\n  ${lines.join(',\n  ')}\n)${options}`
  ]
  for (const index of def.indexes) {
    if (!inTable(index)) statements.push(indexSql(type, name, index))
  }
  if (type === 'postgres') {
    for (const c of def.columns) {
      if (c.comment) {
        statements.push(
          `comment on column ${qualifiedName(type, name)}.${ident(type, c.name)} is ${literal(c.comment)}`
        )
      }
    }
  }
  return statements
}

// The statements that turn on a Postgres table's row-level security and make its policies.
function rowSecuritySql(table: TableRef, security: RowSecurity): string[] {
  const t = qualifiedName('postgres', table)
  return [
    ...(security.enabled ? [`alter table ${t} enable row level security`] : []),
    ...(security.forced ? [`alter table ${t} force row level security`] : []),
    ...security.policies.map((p) => {
      const roles = (p.roles ?? []).filter((r) => r !== 'public')
      return (
        `create policy ${ident('postgres', p.name)} on ${t}` +
        (p.restrictive ? ' as restrictive' : '') +
        (p.applies === 'all' ? '' : ` for ${p.applies}`) +
        (roles.length ? ` to ${list('postgres', roles)}` : '') +
        (p.using === null ? '' : ` using (${p.using})`) +
        (p.check === null ? '' : ` with check (${p.check})`)
      )
    })
  ]
}

// The statements that make the table as it is now, for SQL: Create table. On SQLite that is the
// table's own CREATE TABLE, which keeps what a definition here can't hold (a generated column's
// expression, CHECK, COLLATE), then its indexes and triggers. On Postgres its policies follow, since
// without them the new table would show every row. A SQL Server security policy can cover several
// tables and needs its functions, so there a comment says what the script leaves out.
export function tableSql(type: DbType, def: TableDef): string[] {
  if (type === 'sqlite' && def.sqlite?.sql) {
    const [, ...indexes] = createTableSql(type, def)
    return [def.sqlite.sql, ...indexes, ...def.sqlite.triggers]
  }
  const statements = createTableSql(type, def)
  const security = def.rowSecurity
  if (type === 'postgres' && security) {
    return [...statements, ...rowSecuritySql(def.table, security)]
  }
  if (type === 'mssql' && security?.policies.length) {
    // On one line, whatever is in a name, so that nothing in it leaves the comment.
    const names = [...new Set(security.policies.map((p) => qualifiedName(type, p)))]
      .join(', ')
      .replace(/\s+/g, ' ')
    const note = `-- Not in this script: the security policies on this table, ${names}.`
    return [`${note}\n${statements[0]}`, ...statements.slice(1)]
  }
  return statements
}

// The plan that creates a new table.
export function createTablePlan(type: DbType, def: EditedTable): DdlPlan {
  return {
    statements: createTableSql(type, def),
    transaction: type !== 'mysql',
    notes: []
  }
}

// --- Changes ------------------------------------------------------------------------------

function sameColumn(a: ColumnDef, b: ColumnDef): boolean {
  return (
    a.type.trim() === b.type.trim() &&
    a.nullable === b.nullable &&
    (a.default ?? null) === (b.default ?? null) &&
    a.autoIncrement === b.autoIncrement &&
    a.comment === b.comment &&
    (a.collation ?? '') === (b.collation ?? '') &&
    (a.extra ?? '') === (b.extra ?? '')
  )
}

function sameIndex(a: IndexDef, b: IndexDef): boolean {
  return (
    a.name === b.name &&
    a.unique === b.unique &&
    (a.definition ?? '') === (b.definition ?? '') &&
    a.columns.join('\0') === b.columns.join('\0')
  )
}

function sameForeignKey(a: ForeignKeyDef, b: ForeignKeyDef): boolean {
  return (
    a.name === b.name &&
    a.columns.join('\0') === b.columns.join('\0') &&
    (a.references.schema ?? '') === (b.references.schema ?? '') &&
    a.references.name === b.references.name &&
    a.referencedColumns.join('\0') === b.referencedColumns.join('\0') &&
    a.onUpdate === b.onUpdate &&
    a.onDelete === b.onDelete
  )
}

// What changed between two definitions, by part.
interface Changes {
  dropped: ColumnDef[]
  renamed: { from: string; to: EditedColumn }[]
  altered: { before: ColumnDef; after: EditedColumn }[]
  added: EditedColumn[]
  primaryKey: boolean
  droppedIndexes: IndexDef[]
  addedIndexes: IndexDef[]
  droppedKeys: ForeignKeyDef[]
  addedKeys: ForeignKeyDef[]
  renamedTo?: string
}

function changes(before: TableDef, after: EditedTable): Changes {
  const kept = new Map<string, EditedColumn>()
  for (const c of after.columns) if (c.was !== undefined) kept.set(c.was, c)
  const result: Changes = {
    dropped: before.columns.filter((c) => !kept.has(c.name)),
    renamed: [],
    altered: [],
    added: after.columns.filter((c) => c.was === undefined),
    primaryKey: before.primaryKey.join('\0') !== after.primaryKey.join('\0'),
    droppedIndexes: [],
    addedIndexes: [],
    droppedKeys: [],
    addedKeys: []
  }
  for (const c of before.columns) {
    const now = kept.get(c.name)
    if (!now) continue
    if (now.name !== c.name) result.renamed.push({ from: c.name, to: now })
    if (!sameColumn(c, now)) result.altered.push({ before: c, after: now })
  }
  // A column renamed changes the indexes and keys that name it only in name, which the database
  // follows by itself; anything else about them changed is a drop and an add.
  const renames = new Map(result.renamed.map((r) => [r.from, r.to.name]))
  const renamedIndex = (i: IndexDef): IndexDef => ({
    ...i,
    columns: i.columns.map((c) => renames.get(c) ?? c)
  })
  const renamedKey = (k: ForeignKeyDef): ForeignKeyDef => ({
    ...k,
    columns: k.columns.map((c) => renames.get(c) ?? c)
  })
  const afterIndexes = new Map(
    after.indexes.filter((i) => i.was !== undefined).map((i) => [i.was, i])
  )
  for (const index of before.indexes) {
    const now = afterIndexes.get(index.name)
    if (!now || !sameIndex(renamedIndex(index), now)) {
      result.droppedIndexes.push(index)
      if (now) result.addedIndexes.push(now)
    }
  }
  result.addedIndexes.push(...after.indexes.filter((i) => i.was === undefined))
  const afterKeys = new Map(
    after.foreignKeys.filter((k) => k.was !== undefined).map((k) => [k.was, k])
  )
  before.foreignKeys.forEach((key, place) => {
    const now = afterKeys.get(keyName(key, place))
    if (!now || !sameForeignKey(renamedKey(key), now)) {
      result.droppedKeys.push(key)
      if (now) result.addedKeys.push(now)
    }
  })
  result.addedKeys.push(...after.foreignKeys.filter((k) => k.was === undefined))
  if (after.table.name !== before.table.name) result.renamedTo = after.table.name
  return result
}

function nothingChanged(c: Changes): boolean {
  return (
    c.dropped.length +
      c.renamed.length +
      c.altered.length +
      c.added.length +
      c.droppedIndexes.length +
      c.addedIndexes.length +
      c.droppedKeys.length +
      c.addedKeys.length ===
      0 &&
    !c.primaryKey &&
    !c.renamedTo
  )
}

// The plan that changes the table `before` into `after`. Its statements are empty when nothing
// changed.
export function alterTablePlan(type: DbType, before: TableDef, after: EditedTable): DdlPlan {
  // Edits made to the table as it was: one naming a column, index or key it no longer has (the
  // table was changed since, from another tab) would plan a drop of what was only renamed.
  const gone =
    after.columns.find((c) => c.was !== undefined && !before.columns.some((b) => b.name === c.was))
      ?.was ??
    after.indexes.find((i) => i.was !== undefined && !before.indexes.some((b) => b.name === i.was))
      ?.was ??
    after.foreignKeys.find(
      (k) =>
        k.was !== undefined && !before.foreignKeys.some((b, place) => keyName(b, place) === k.was)
    )?.was
  if (gone !== undefined) {
    throw new Error(
      `The table has changed since these edits began: it has no “${gone}” any more. Discard them and edit it as it is now.`
    )
  }
  const c = changes(before, after)
  if (nothingChanged(c)) return { statements: [], transaction: false, notes: [] }
  switch (type) {
    case 'postgres':
      return postgresPlan(before, after, c)
    case 'mysql':
      return mysqlPlan(before, after, c)
    case 'mssql':
      return mssqlPlan(before, after, c)
    case 'sqlite':
      return sqlitePlan(before, after, c)
  }
}

// SQL Server: ALTER TABLE a change at a time, in one transaction (its DDL is transactional).
// A default is a constraint of its own, which must go before its column is changed or dropped,
// and comes back after; renames are sp_rename's.
function mssqlPlan(before: TableDef, after: EditedTable, c: Changes): DdlPlan {
  const type = 'mssql'
  const t = qualifiedName(type, before.table)
  const q = (name: string): string => ident(type, name)
  const alter = (clause: string): string => `alter table ${t} ${clause}`
  // sp_rename takes the object's name as a string.
  const named = (...parts: string[]): string =>
    `N'${[before.table.schema ?? 'dbo', before.table.name, ...parts].map(q).join('.').replaceAll("'", "''")}'`
  const literal = (text: string): string => `N'${text.replaceAll("'", "''")}'`
  for (const { from, to } of c.renamed) {
    if (to.generated) {
      throw new Error(
        `SQL Server can’t rename a computed column: “${from}”. Drop it and add it again in a query tab.`
      )
    }
  }
  for (const { before: was, after: now } of c.altered) {
    if (was.autoIncrement !== now.autoIncrement) {
      throw new Error(
        `SQL Server can’t make an existing column numbered automatically, or stop it being: “${now.name}”. Add a new column instead.`
      )
    }
  }
  // SQL Server won't change a column's type or nullability while an index or foreign key uses it,
  // so those go first and come back after, as they are by then.
  const retyped = new Set(
    c.altered
      .filter(
        (a) =>
          a.before.type.trim() !== a.after.type.trim() || a.before.nullable !== a.after.nullable
      )
      .map((a) => a.before.name)
  )
  const uses = (columns: string[], definition?: string): boolean =>
    columns.some((col) => retyped.has(col)) ||
    (definition !== undefined && [...retyped].some((col) => definition.includes(`[${col}]`)))
  const droppedIndexes = [...c.droppedIndexes]
  const addedIndexes = [...c.addedIndexes]
  for (const index of before.indexes) {
    if (droppedIndexes.includes(index) || !uses(index.columns, index.definition)) continue
    droppedIndexes.push(index)
    const now = after.indexes.find((i) => i.was === index.name)
    if (now && !addedIndexes.includes(now)) addedIndexes.push(now)
  }
  const droppedKeys = [...c.droppedKeys]
  const addedKeys = [...c.addedKeys]
  // The primary key goes too when one of its columns is retyped, and comes back as it is; a
  // foreign key of the table's own that refers to the table goes with it.
  const keyMoves = c.primaryKey || uses(before.primaryKey)
  const own = (ref: TableRef): boolean =>
    ref.name === before.table.name && (ref.schema ?? 'dbo') === (before.table.schema ?? 'dbo')
  for (const key of before.foreignKeys) {
    const moves =
      uses(key.columns) || (own(key.references) && (keyMoves || uses(key.referencedColumns)))
    if (droppedKeys.includes(key) || !moves) continue
    droppedKeys.push(key)
    const now = after.foreignKeys.find((k) => k.was === key.name)
    if (now && !addedKeys.includes(now)) addedKeys.push(now)
  }
  const out: string[] = []
  for (const key of droppedKeys) out.push(alter(`drop constraint ${q(key.name)}`))
  for (const index of droppedIndexes) {
    out.push(
      index.constraint
        ? alter(`drop constraint ${q(index.name)}`)
        : `drop index ${q(index.name)} on ${t}`
    )
  }
  if (keyMoves && before.primaryKey.length) {
    out.push(alter(`drop constraint ${q(before.primaryKeyName ?? `PK_${before.table.name}`)}`))
  }
  // Defaults in the way of a column changed or dropped.
  const changing = new Set([
    ...c.dropped.map((col) => col.name),
    ...c.altered.map((a) => a.before.name)
  ])
  for (const col of before.columns) {
    if (changing.has(col.name) && col.defaultName)
      out.push(alter(`drop constraint ${q(col.defaultName)}`))
  }
  for (const column of c.dropped) out.push(alter(`drop column ${q(column.name)}`))
  for (const { from, to } of c.renamed) {
    out.push(`exec sp_rename ${named(from)}, ${literal(to.name)}, N'COLUMN'`)
  }
  for (const { before: was, after: now } of c.altered) {
    const column = q(now.name)
    if (was.type.trim() !== now.type.trim() || was.nullable !== now.nullable) {
      out.push(alter(`alter column ${column} ${now.type} ${now.nullable ? 'null' : 'not null'}`))
    }
    if (now.default !== null) {
      const name = was.defaultName ?? `DF_${before.table.name}_${now.name}`
      out.push(alter(`add constraint ${q(name)} default ${now.default} for ${column}`))
    }
  }
  for (const column of c.added) out.push(alter(`add ${columnSql(type, column)}`))
  if (keyMoves && after.primaryKey.length) {
    const name = before.primaryKeyName ?? `PK_${after.table.name}`
    out.push(alter(`add constraint ${q(name)} primary key (${list(type, after.primaryKey)})`))
  }
  for (const index of addedIndexes) {
    out.push(
      index.constraint && !index.definition
        ? alter(`add constraint ${q(index.name)} unique (${list(type, index.columns)})`)
        : indexSql(type, before.table, index)
    )
  }
  for (const key of addedKeys) out.push(alter(`add ${foreignKeySql(type, key)}`))
  if (c.renamedTo) out.push(`exec sp_rename ${named()}, ${literal(c.renamedTo)}`)
  return { statements: out, transaction: true, notes: [] }
}

function postgresPlan(before: TableDef, after: EditedTable, c: Changes): DdlPlan {
  const t = qualifiedName('postgres', before.table)
  const q = (name: string): string => ident('postgres', name)
  const alter = (clause: string): string => `alter table ${t} ${clause}`
  const out: string[] = []
  for (const key of c.droppedKeys) out.push(alter(`drop constraint ${q(key.name)}`))
  for (const index of c.droppedIndexes) {
    out.push(
      index.constraint
        ? alter(`drop constraint ${q(index.name)}`)
        : `drop index ${before.table.schema ? `${q(before.table.schema)}.` : ''}${q(index.name)}`
    )
  }
  if (c.primaryKey && before.primaryKey.length) {
    out.push(alter(`drop constraint ${q(before.primaryKeyName ?? `${before.table.name}_pkey`)}`))
  }
  for (const column of c.dropped) out.push(alter(`drop column ${q(column.name)}`))
  for (const { from, to } of c.renamed) out.push(alter(`rename column ${q(from)} to ${q(to.name)}`))
  for (const { before: was, after: now } of c.altered) {
    const column = q(now.name)
    if (was.type.trim() !== now.type.trim()) {
      out.push(alter(`alter column ${column} type ${now.type} using ${column}::${now.type}`))
    }
    if (was.autoIncrement !== now.autoIncrement) {
      out.push(
        alter(
          now.autoIncrement
            ? `alter column ${column} add generated by default as identity`
            : `alter column ${column} drop identity if exists`
        )
      )
    }
    if (was.nullable !== now.nullable) {
      out.push(alter(`alter column ${column} ${now.nullable ? 'drop' : 'set'} not null`))
    }
    if ((was.default ?? null) !== (now.default ?? null) && !now.autoIncrement) {
      out.push(
        alter(
          now.default === null
            ? `alter column ${column} drop default`
            : `alter column ${column} set default ${now.default}`
        )
      )
    }
    if (was.comment !== now.comment) {
      out.push(`comment on column ${t}.${column} is ${now.comment ? literal(now.comment) : 'null'}`)
    }
  }
  for (const column of c.added) {
    out.push(alter(`add column ${columnSql('postgres', column)}`))
    if (column.comment) {
      out.push(`comment on column ${t}.${q(column.name)} is ${literal(column.comment)}`)
    }
  }
  if (c.primaryKey && after.primaryKey.length) {
    out.push(alter(`add primary key (${list('postgres', after.primaryKey)})`))
  }
  for (const index of c.addedIndexes) out.push(indexSql('postgres', before.table, index))
  for (const key of c.addedKeys) out.push(alter(`add ${foreignKeySql('postgres', key)}`))
  if (c.renamedTo) out.push(alter(`rename to ${q(c.renamedTo)}`))
  return { statements: out, transaction: true, notes: [] }
}

function mysqlPlan(before: TableDef, after: EditedTable, c: Changes): DdlPlan {
  const t = qualifiedName('mysql', before.table)
  const q = (name: string): string => ident('mysql', name)
  const out: string[] = []
  if (c.droppedKeys.length) {
    out.push(
      `alter table ${t}\n  ${c.droppedKeys.map((k) => `drop foreign key ${q(k.name)}`).join(',\n  ')}`
    )
  }
  const clauses: string[] = []
  for (const index of c.droppedIndexes) clauses.push(`drop index ${q(index.name)}`)
  if (c.primaryKey && before.primaryKey.length) clauses.push('drop primary key')
  for (const column of c.dropped) clauses.push(`drop column ${q(column.name)}`)
  // CHANGE takes the whole definition, renamed or not.
  const changed = new Map<string, { from: string; to: EditedColumn }>()
  for (const r of c.renamed) changed.set(r.from, r)
  for (const a of c.altered) changed.set(a.before.name, { from: a.before.name, to: a.after })
  for (const { from, to } of changed.values())
    clauses.push(`change column ${q(from)} ${columnSql('mysql', to)}`)
  for (const column of c.added) clauses.push(`add column ${columnSql('mysql', column)}`)
  if (c.primaryKey && after.primaryKey.length)
    clauses.push(`add primary key (${list('mysql', after.primaryKey)})`)
  // An index of another kind (full text, a prefix) is kept as its own CREATE INDEX.
  const special = c.addedIndexes.filter((index) => index.definition)
  for (const index of c.addedIndexes.filter((i) => !i.definition)) {
    clauses.push(
      `add ${index.unique ? 'unique ' : ''}index ${q(index.name)} (${list('mysql', index.columns)})`
    )
  }
  if (clauses.length) out.push(`alter table ${t}\n  ${clauses.join(',\n  ')}`)
  for (const index of special) out.push(index.definition ?? '')
  if (c.addedKeys.length) {
    out.push(
      `alter table ${t}\n  ${c.addedKeys.map((k) => `add ${foreignKeySql('mysql', k)}`).join(',\n  ')}`
    )
  }
  if (c.renamedTo)
    out.push(
      `rename table ${t} to ${qualifiedName('mysql', { ...before.table, name: c.renamedTo })}`
    )
  const notes =
    out.length > 1
      ? [
          'MySQL can’t undo a change to a table’s structure: if a statement fails, those before it stay done.'
        ]
      : []
  return { statements: out, transaction: false, notes }
}

// What SQLite's ALTER TABLE can do in place; anything else rebuilds the table. It can add a
// column only without a key, and with NOT NULL only given a default that isn't an expression.
function sqliteInPlace(before: TableDef, c: Changes): boolean {
  if (c.altered.some((a) => !sameColumn(a.before, { ...a.after, name: a.before.name })))
    return false
  if (c.primaryKey || c.droppedKeys.length || c.addedKeys.length) return false
  if ([...c.droppedIndexes, ...c.addedIndexes].some((index) => index.constraint)) return false
  const keyed = new Set([
    ...before.primaryKey,
    ...before.foreignKeys.flatMap((k) => k.columns),
    ...before.indexes.flatMap((i) => i.columns)
  ])
  if (c.dropped.some((column) => keyed.has(column.name))) return false
  return c.added.every(
    (column) =>
      !column.autoIncrement &&
      !column.generated &&
      (column.nullable || (column.default !== null && !/^\(|^current_/i.test(column.default)))
  )
}

function sqlitePlan(before: TableDef, after: EditedTable, c: Changes): DdlPlan {
  const t = qualifiedName('sqlite', before.table)
  const q = (name: string): string => ident('sqlite', name)
  if (sqliteInPlace(before, c)) {
    const out: string[] = []
    for (const index of c.droppedIndexes) out.push(`drop index ${q(index.name)}`)
    for (const column of c.dropped) out.push(`alter table ${t} drop column ${q(column.name)}`)
    for (const { from, to } of c.renamed)
      out.push(`alter table ${t} rename column ${q(from)} to ${q(to.name)}`)
    for (const column of c.added)
      out.push(`alter table ${t} add column ${columnSql('sqlite', column)}`)
    for (const index of c.addedIndexes) out.push(indexSql('sqlite', before.table, index))
    if (c.renamedTo) out.push(`alter table ${t} rename to ${q(c.renamedTo)}`)
    return { statements: out, transaction: true, notes: [] }
  }
  if (before.sqlite?.blocked) {
    throw new Error(
      `Susun can’t make this change: ${before.sqlite.blocked} Write it in a query tab instead.`
    )
  }
  // The rebuild SQLite's documentation describes: a new table, the rows copied, the old one
  // dropped and the new one renamed, then its indexes and triggers made again.
  const name = c.renamedTo ?? before.table.name
  const temp = { ...before.table, name: `susun_new_${name}` }
  const keptColumns = after.columns.filter((col) => col.was !== undefined && !col.generated)
  const def: TableDef = { ...after, sqlite: before.sqlite }
  // The new table has the UNIQUE constraints; the other indexes are made after the rename.
  const [create, ...indexes] = createTableSql(
    'sqlite',
    { ...def, indexes: after.indexes.filter((index) => index.constraint) },
    temp
  )
  const statements = [
    create,
    `insert into ${qualifiedName('sqlite', temp)} (${list(
      'sqlite',
      keptColumns.map((col) => col.name)
    )})\n  select ${list(
      'sqlite',
      keptColumns.map((col) => col.was ?? col.name)
    )} from ${t}`,
    `drop table ${t}`,
    // Otherwise the rename checks every view, and one that reads the table fails while it is gone.
    'pragma legacy_alter_table = on',
    `alter table ${qualifiedName('sqlite', temp)} rename to ${q(name)}`,
    'pragma legacy_alter_table = off',
    ...indexes,
    ...after.indexes
      .filter((index) => !index.constraint)
      .map((index) => indexSql('sqlite', { ...before.table, name }, index)),
    ...(before.sqlite?.triggers ?? [])
  ]
  return {
    statements,
    transaction: true,
    foreignKeysOff: true,
    checkForeignKeys: { ...before.table, name },
    notes: [
      'SQLite can’t change a column in place, so the table is made again: a new table, the rows copied into it, the old one dropped. Its indexes and triggers are made again too.',
      'Before committing, Susun checks that every row still refers to a row that exists (SQLite’s foreign_key_check).'
    ]
  }
}
