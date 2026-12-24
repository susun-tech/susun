import { useEffect, useState } from 'react'
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteTrigger
} from '@renderer/components/ui-sdk/autocomplete'
import {
  alterTablePlan,
  checkDefinition,
  createTablePlan,
  removeColumn,
  renameColumn,
  startEditing,
  type DdlPlan,
  type EditedColumn,
  type EditedForeignKey,
  type EditedIndex,
  type EditedTable,
  type FkAction,
  type RowPolicy,
  type RowSecurity,
  type TableDef
} from '@shared/ddl'
import type { DbType, TableInfo } from '@shared/types'
import { PlusIcon, TrashIcon } from '@renderer/components/icons'
import { Button, IconButton, TextInput } from '@renderer/components/ui'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui-sdk/select'
import { useSession } from '@renderer/store/session'
import { previewEdits } from '@renderer/features/diagram/previews'
import { useTabs, type TableTabState } from '@renderer/store/tabs'
import { ACTION_ITEMS, TYPE_SUGGESTIONS, freeName, newColumn, parseNames } from './designs'
import { ReviewDialog } from './ReviewDialog'

type Loaded = { def: TableDef } | { error: string } | null

const CELL = 'px-1.5 py-1 align-middle'
const HEAD = 'px-1.5 py-1 text-left font-normal text-[12px] text-muted whitespace-nowrap'
const INPUT = 'h-7 text-[13px]'
const CHECK = 'size-3.5 accent-(--accent)'

// A row's key in its list: the name it had when the editor started, or the editor's own id.
function rowKey(row: { was?: string; id?: string }): string {
  return row.was ?? row.id ?? ''
}

// The Structure view: a table's columns, indexes and foreign keys, which can be changed (or, for a
// new table, made). Changes are kept in the tab (`design`) until Review SQL shows what will run and
// the user runs it. A view's columns show, but can't be changed.
export function StructureView({
  tab,
  connectionId,
  type
}: {
  tab: TableTabState
  connectionId: string
  type: DbType
}): React.JSX.Element {
  const updateTable = useTabs((s) => s.updateTable)
  const reconnects = useSession((s) => s.reconnects)
  const schemaChanges = useSession((s) => s.schemaChanges)
  const [loaded, setLoaded] = useState<Loaded>(null)
  const [tables, setTables] = useState<TableInfo[]>([])
  const [review, setReview] = useState<DdlPlan | null>(null)
  const { schema, name } = tab.table
  const creating = tab.creating === true

  useEffect(() => {
    if (creating) return
    let current = true
    window.api.db.describeTable(connectionId, { schema, name }).then(
      (def) => current && setLoaded({ def }),
      (err: Error) => current && setLoaded({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, schema, name, creating, reconnects, schemaChanges])

  useEffect(() => {
    let current = true
    window.api.db.listTables(connectionId).then(
      (list) => current && setTables(list.filter((t) => t.type === 'table')),
      () => {}
    )
    return () => {
      current = false
    }
  }, [connectionId, schemaChanges])

  const before = loaded && 'def' in loaded ? loaded.def : null
  if (!creating && loaded === null) {
    return <p className="px-5 py-3 text-[12px] text-muted">Loading the table’s structure…</p>
  }
  if (!creating && loaded && 'error' in loaded) {
    return <p className="px-5 py-3 text-[12px] text-danger select-text">{loaded.error}</p>
  }
  const edited = tab.design ?? (before ? startEditing(before) : null)
  if (!edited) return <></>
  const readOnly = before?.view === true
  const update = (design: EditedTable): void => updateTable(tab.id, { design })

  // What Review SQL would show, or why there is nothing to show.
  const planned = ((): { plan: DdlPlan } | { problem: string } | null => {
    if (!tab.design) return null
    const problem = checkDefinition(edited)
    if (problem) return { problem }
    try {
      const plan = creating
        ? createTablePlan(type, edited)
        : alterTablePlan(type, before as TableDef, edited)
      return plan.statements.length ? { plan } : null
    } catch (err) {
      return { problem: (err as Error).message }
    }
  })()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
        {!readOnly && (
          <div className="mb-4 flex items-end gap-3">
            {(type === 'postgres' || type === 'mssql') && creating && (
              <label className="flex flex-col gap-1">
                <span className="text-[12px] text-muted">Schema</span>
                <TextInput
                  className={`${INPUT} w-40`}
                  value={edited.table.schema ?? ''}
                  placeholder="The default"
                  onChange={(e) =>
                    update({
                      ...edited,
                      table: { ...edited.table, schema: e.target.value.trim() || undefined }
                    })
                  }
                />
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-muted">Table name</span>
              <TextInput
                className={`${INPUT} w-72`}
                value={edited.table.name}
                placeholder="new_table"
                onChange={(e) =>
                  update({ ...edited, table: { ...edited.table, name: e.target.value } })
                }
              />
            </label>
          </div>
        )}
        <Columns type={type} def={edited} readOnly={readOnly} onChange={update} />
        {!readOnly && (
          <>
            <Indexes def={edited} onChange={update} />
            <ForeignKeys type={type} def={edited} tables={tables} onChange={update} />
          </>
        )}
        {before?.rowSecurity && <RowSecuritySection type={type} security={before.rowSecurity} />}
      </div>
      {tab.design && (
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-sunken px-4 py-2">
          <p
            role="status"
            className={`min-w-0 flex-1 text-[12px] ${planned && 'problem' in planned ? 'text-danger' : 'text-muted'}`}
          >
            {planned === null
              ? 'Nothing has changed.'
              : 'problem' in planned
                ? planned.problem
                : creating
                  ? 'Not made yet.'
                  : 'Changes not run yet.'}
          </p>
          {!creating && (
            <Button onClick={() => updateTable(tab.id, { design: undefined })}>Discard</Button>
          )}
          <Button
            disabled={planned === null || 'problem' in planned}
            tooltip="Draw what these changes would do to the tables, without running anything"
            onClick={() => {
              previewEdits(connectionId, tab.id, creating ? null : before, edited).catch(
                (err: Error) =>
                  void window.api.dialog.showError('Couldn’t make the preview', err.message)
              )
            }}
          >
            Preview
          </Button>
          <Button
            variant="primary"
            disabled={planned === null || 'problem' in planned}
            onClick={() => planned && 'plan' in planned && setReview(planned.plan)}
          >
            Review SQL…
          </Button>
        </div>
      )}
      <ReviewDialog
        connectionId={connectionId}
        type={type}
        plan={review}
        title={creating ? `Create “${edited.table.name}”` : `Change “${name}”`}
        onClose={() => setReview(null)}
        onDone={() => {
          setReview(null)
          useTabs.getState().tableChanged(tab.id, {
            schema: edited.table.schema ?? schema,
            name: edited.table.name.trim()
          })
          useSession.getState().schemaChanged()
        }}
      />
    </div>
  )
}

function Section({
  title,
  onAdd,
  addLabel,
  children
}: {
  title: string
  onAdd?: () => void
  addLabel?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="mb-5">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-[12px] font-semibold tracking-wide text-muted uppercase">{title}</h3>
        {onAdd && addLabel && (
          <IconButton label={addLabel} onClick={onAdd}>
            <PlusIcon />
          </IconButton>
        )}
      </div>
      {children}
    </section>
  )
}

// What the table's row-level security does as it stands, in words.
function securityText(type: DbType, { enabled, forced, policies }: RowSecurity): string {
  if (type === 'mssql') {
    if (policies.length === 0) return 'No security policy that this account can see.'
    return enabled
      ? 'On. A filter leaves rows out of what is read, and a block refuses changes to rows.'
      : 'The policies this account can see are off, so they do nothing.'
  }
  if (!enabled) return policies.length ? 'Off, so these policies do nothing.' : 'Off.'
  const exempt = forced
    ? 'Superusers and roles with BYPASSRLS still use every row.'
    : 'The table’s owner, superusers and roles with BYPASSRLS still use every row.'
  if (policies.length === 0) return `On, with no policies, so an account sees no rows. ${exempt}`
  // Only a permissive policy lets rows be read; a restrictive one narrows what those allow.
  const readable = policies.some(
    (p) => !p.restrictive && p.using !== null && (p.applies === 'all' || p.applies === 'select')
  )
  return readable
    ? `On. An account uses only the rows these policies allow. ${exempt}`
    : `On, but no permissive policy lets rows be read, so an account sees none. ${exempt}`
}

// The table's row-level security and its policies, to read: they are changed with SQL.
function RowSecuritySection({
  type,
  security
}: {
  type: DbType
  security: RowSecurity
}): React.JSX.Element {
  const postgres = type === 'postgres'
  const rule = (sql: string | null): React.JSX.Element | null =>
    sql === null ? null : (
      <code className="font-mono text-[12px] break-words whitespace-pre-wrap">{sql}</code>
    )
  const muted = (words: string): React.JSX.Element => <span className="text-muted">{words}</span>
  // A rule the policy could have but doesn't: a permissive policy then allows nothing, and a
  // restrictive one limits nothing.
  const missing = (p: RowPolicy): React.JSX.Element =>
    muted(p.restrictive ? 'None: no limit' : 'None: no rows')
  const using = (p: RowPolicy): React.JSX.Element | null =>
    p.using === null && p.applies !== 'insert' ? missing(p) : rule(p.using)
  const check = (p: RowPolicy): React.JSX.Element | null => {
    if (p.check !== null) return rule(p.check)
    if (p.applies === 'insert') return missing(p)
    return p.applies === 'all' || p.applies === 'update' ? muted('Same as Using') : null
  }
  const cell = `${CELL} align-top select-text`
  return (
    <Section title="Row-level security">
      <p className="mb-1 text-[12px] text-muted">{securityText(type, security)}</p>
      {security.policies.length > 0 && (
        <table aria-label="Policies" className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              <th className={HEAD}>Policy</th>
              <th className={HEAD}>Applies to</th>
              {postgres ? (
                <>
                  <th className={HEAD}>Roles</th>
                  <th className={HEAD}>Kind</th>
                  <th className={HEAD}>Using</th>
                  <th className={HEAD}>With check</th>
                </>
              ) : (
                <>
                  <th className={HEAD}>State</th>
                  <th className={HEAD}>Rule</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {security.policies.map((p, i) => (
              // A SQL Server policy may have several rules on one table.
              <tr key={i} className="border-t border-line">
                <td className={cell}>{p.schema ? `${p.schema}.${p.name}` : p.name}</td>
                <td className={cell}>{p.applies}</td>
                {postgres ? (
                  <>
                    <td className={cell}>{p.roles?.join(', ')}</td>
                    <td className={cell}>{p.restrictive ? 'restrictive' : 'permissive'}</td>
                    <td className={cell}>{using(p)}</td>
                    <td className={cell}>{check(p)}</td>
                  </>
                ) : (
                  <>
                    <td className={cell}>{p.enabled ? 'on' : 'off'}</td>
                    <td className={cell}>{rule(p.using)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  )
}

// A column's type: any text, with the database's common types to pick from. The chevron shows
// them all; typing shows those that contain what was typed, and none once nothing does.
function TypeField({
  label,
  listLabel,
  value,
  types,
  onChange
}: {
  label: string
  // The chevron's name, which mustn't contain the field's: a search by label would find both.
  listLabel: string
  value: string
  types: readonly string[]
  onChange: (value: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const typed = value.trim().toLowerCase()
  const shown = all ? types : types.filter((t) => t.toLowerCase().includes(typed))
  return (
    <Autocomplete
      value={value}
      onValueChange={(next, details) => {
        if (details.reason === 'input-change') setAll(false)
        // A suggestion that is the type already, in other capitals, changes nothing: as a change
        // it would make SQLite rebuild the table.
        if (details.reason !== 'input-change' && next.toLowerCase() === value.toLowerCase()) return
        onChange(next)
      }}
      open={open && shown.length > 0}
      onOpenChange={(next, details) => {
        if (next) setAll(details.reason === 'trigger-press')
        setOpen(next)
      }}
      filter={all ? false : 'contains'}
    >
      <div className="relative min-w-32">
        <AutocompleteInput aria-label={label} className={`${INPUT} pr-6 font-mono text-[12px]`} />
        <AutocompleteTrigger aria-label={listLabel} />
      </div>
      <AutocompleteContent>
        {types.map((t) => (
          <AutocompleteItem key={t} value={t} className="font-mono text-[12px]">
            {t}
          </AutocompleteItem>
        ))}
      </AutocompleteContent>
    </Autocomplete>
  )
}

function Columns({
  type,
  def,
  readOnly,
  onChange
}: {
  type: DbType
  def: EditedTable
  readOnly: boolean
  onChange: (def: EditedTable) => void
}): React.JSX.Element {
  const comments = type !== 'sqlite' && type !== 'mssql'
  const set = (i: number, change: Partial<EditedColumn>): void =>
    onChange({ ...def, columns: def.columns.map((c, n) => (n === i ? { ...c, ...change } : c)) })
  const add = (): void => {
    const column = {
      ...newColumn(
        type,
        freeName(
          'column',
          def.columns.flatMap((c) => (c.refName === undefined ? [c.name] : [c.name, c.refName]))
        )
      ),
      id: crypto.randomUUID()
    }
    onChange({ ...def, columns: [...def.columns, column] })
  }
  const remove = (i: number): void => onChange(removeColumn(def, i))
  const toggleKey = (name: string, on: boolean): void =>
    onChange({
      ...def,
      primaryKey: on ? [...def.primaryKey, name] : def.primaryKey.filter((c) => c !== name)
    })

  return (
    <Section title="Columns" onAdd={readOnly ? undefined : add} addLabel="Add a column">
      <table aria-label="Columns" className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <th className={HEAD}>Name</th>
            <th className={HEAD}>Type</th>
            <th className={HEAD}>Not null</th>
            <th className={HEAD}>Default</th>
            <th className={HEAD}>Key</th>
            <th className={HEAD}>Auto</th>
            {comments && <th className={HEAD}>Comment</th>}
            {!readOnly && <th className={HEAD} aria-label="Remove" />}
          </tr>
        </thead>
        <tbody>
          {def.columns.map((c, i) => {
            const n = i + 1
            const fixed = readOnly || c.generated !== undefined
            return (
              <tr key={rowKey(c) || c.name} className="border-t border-line">
                <td className={CELL}>
                  <TextInput
                    aria-label={`Column ${n} name`}
                    className={`${INPUT} min-w-32`}
                    value={c.name}
                    disabled={readOnly}
                    onChange={(e) => onChange(renameColumn(def, i, e.target.value))}
                  />
                </td>
                <td className={CELL}>
                  {fixed ? (
                    <TextInput
                      aria-label={`Column ${n} type`}
                      className={`${INPUT} min-w-32 font-mono text-[12px]`}
                      value={c.generated !== undefined ? `${c.type} (generated)` : c.type}
                      disabled
                    />
                  ) : (
                    <TypeField
                      label={`Column ${n} type`}
                      listLabel={`Types for column ${n}`}
                      value={c.type}
                      types={TYPE_SUGGESTIONS[type]}
                      onChange={(value) => set(i, { type: value })}
                    />
                  )}
                </td>
                <td className={`${CELL} text-center`}>
                  <input
                    type="checkbox"
                    aria-label={`Column ${n} not null`}
                    className={CHECK}
                    checked={!c.nullable}
                    disabled={fixed}
                    onChange={(e) => set(i, { nullable: !e.target.checked })}
                  />
                </td>
                <td className={CELL}>
                  <TextInput
                    aria-label={`Column ${n} default`}
                    className={`${INPUT} min-w-28 font-mono text-[12px]`}
                    value={c.default ?? ''}
                    placeholder={c.autoIncrement ? 'Numbered' : 'None'}
                    disabled={fixed || c.autoIncrement}
                    onChange={(e) =>
                      set(i, { default: e.target.value.trim() ? e.target.value : null })
                    }
                  />
                </td>
                <td className={`${CELL} text-center`}>
                  <input
                    type="checkbox"
                    aria-label={`Column ${n} in the primary key`}
                    className={CHECK}
                    checked={def.primaryKey.includes(c.refName ?? c.name)}
                    disabled={readOnly}
                    onChange={(e) => toggleKey(c.refName ?? c.name, e.target.checked)}
                  />
                </td>
                <td className={`${CELL} text-center`}>
                  <input
                    type="checkbox"
                    aria-label={`Column ${n} numbered automatically`}
                    className={CHECK}
                    checked={c.autoIncrement}
                    disabled={fixed}
                    onChange={(e) =>
                      set(i, {
                        autoIncrement: e.target.checked,
                        ...(e.target.checked ? { default: null } : {})
                      })
                    }
                  />
                </td>
                {comments && (
                  <td className={CELL}>
                    <TextInput
                      aria-label={`Column ${n} comment`}
                      className={`${INPUT} min-w-32`}
                      value={c.comment}
                      disabled={readOnly}
                      onChange={(e) => set(i, { comment: e.target.value })}
                    />
                  </td>
                )}
                {!readOnly && (
                  <td className={CELL}>
                    <IconButton label={`Remove column ${c.name || n}`} onClick={() => remove(i)}>
                      <TrashIcon />
                    </IconButton>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
      {type === 'sqlite' && !readOnly && (
        <p className="mt-1 text-[12px] text-muted">
          Numbered automatically needs a single INTEGER primary key on SQLite.
        </p>
      )}
    </Section>
  )
}

// Column names typed with commas between them, kept as typed until they parse to other names.
function NamesInput({
  label,
  names,
  onChange
}: {
  label: string
  names: string[]
  onChange: (names: string[]) => void
}): React.JSX.Element {
  const [text, setText] = useState(names.join(', '))
  const shown = parseNames(text).join('\0') === names.join('\0') ? text : names.join(', ')
  return (
    <TextInput
      aria-label={label}
      className={`${INPUT} min-w-40`}
      value={shown}
      placeholder="column, another"
      onChange={(e) => {
        setText(e.target.value)
        onChange(parseNames(e.target.value))
      }}
    />
  )
}

function Indexes({
  def,
  onChange
}: {
  def: EditedTable
  onChange: (def: EditedTable) => void
}): React.JSX.Element {
  const set = (i: number, change: Partial<EditedIndex>): void =>
    onChange({ ...def, indexes: def.indexes.map((x, n) => (n === i ? { ...x, ...change } : x)) })
  const add = (): void => {
    const name = freeName(
      `${def.table.name || 'table'}_index`,
      def.indexes.map((x) => x.name)
    )
    onChange({
      ...def,
      indexes: [...def.indexes, { name, columns: [], unique: false, id: crypto.randomUUID() }]
    })
  }
  return (
    <Section title="Indexes" onAdd={add} addLabel="Add an index">
      {def.indexes.length === 0 ? (
        <p className="text-[12px] text-muted">None besides the primary key.</p>
      ) : (
        <table aria-label="Indexes" className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              <th className={HEAD}>Name</th>
              <th className={HEAD}>Columns</th>
              <th className={HEAD}>Unique</th>
              <th className={HEAD} aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {def.indexes.map((x, i) => (
              <tr key={rowKey(x) || x.name} className="border-t border-line">
                <td className={CELL}>
                  <TextInput
                    aria-label={`Index ${i + 1} name`}
                    className={`${INPUT} min-w-40`}
                    value={x.name}
                    disabled={x.definition !== undefined || x.constraint}
                    onChange={(e) => set(i, { name: e.target.value })}
                  />
                </td>
                <td className={CELL}>
                  {x.definition !== undefined ? (
                    <code className="text-[12px] text-muted select-text">{x.definition}</code>
                  ) : (
                    <NamesInput
                      label={`Index ${i + 1} columns`}
                      names={x.columns}
                      onChange={(columns) => set(i, { columns })}
                    />
                  )}
                </td>
                <td className={`${CELL} text-center`}>
                  <input
                    type="checkbox"
                    aria-label={`Index ${i + 1} unique`}
                    className={CHECK}
                    checked={x.unique}
                    disabled={x.definition !== undefined}
                    onChange={(e) => set(i, { unique: e.target.checked })}
                  />
                </td>
                <td className={CELL}>
                  <IconButton
                    label={`Remove index ${x.name || i + 1}`}
                    onClick={() =>
                      onChange({ ...def, indexes: def.indexes.filter((_, n) => n !== i) })
                    }
                  >
                    <TrashIcon />
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  )
}

const tableValue = (t: { schema?: string; name: string }): string =>
  `${t.schema ?? ''}\u0000${t.name}`

function ForeignKeys({
  type,
  def,
  tables,
  onChange
}: {
  type: DbType
  def: EditedTable
  tables: TableInfo[]
  onChange: (def: EditedTable) => void
}): React.JSX.Element {
  const named = type !== 'sqlite'
  const set = (i: number, change: Partial<EditedForeignKey>): void =>
    onChange({
      ...def,
      foreignKeys: def.foreignKeys.map((k, n) => (n === i ? { ...k, ...change } : k))
    })
  const add = (): void => {
    const name = named
      ? freeName(
          `${def.table.name || 'table'}_fk`,
          def.foreignKeys.map((k) => k.name)
        )
      : ''
    onChange({
      ...def,
      foreignKeys: [
        ...def.foreignKeys,
        {
          name,
          columns: [],
          references: { name: '' },
          referencedColumns: [],
          onUpdate: 'no action',
          onDelete: 'no action',
          id: crypto.randomUUID()
        }
      ]
    })
  }
  const tableItems = tables.map((t) => ({
    value: tableValue(t),
    label: t.schema ? `${t.schema}.${t.name}` : t.name
  }))
  const actionSelect = (
    label: string,
    value: FkAction,
    pick: (a: FkAction) => void
  ): React.JSX.Element => (
    <Select items={ACTION_ITEMS} value={value} onValueChange={(a) => a && pick(a)}>
      <SelectTrigger aria-label={label} className="w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ACTION_ITEMS.map((a) => (
          <SelectItem key={a.value} value={a.value}>
            {a.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
  return (
    <Section title="Foreign keys" onAdd={add} addLabel="Add a foreign key">
      {def.foreignKeys.length === 0 ? (
        <p className="text-[12px] text-muted">None.</p>
      ) : (
        <table aria-label="Foreign keys" className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              {named && <th className={HEAD}>Name</th>}
              <th className={HEAD}>Columns</th>
              <th className={HEAD}>Refers to</th>
              <th className={HEAD}>Its columns</th>
              <th className={HEAD}>On update</th>
              <th className={HEAD}>On delete</th>
              <th className={HEAD} aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {def.foreignKeys.map((k, i) => {
              const n = i + 1
              const value = k.references.name ? tableValue(k.references) : ''
              const items =
                tableItems.some((t) => t.value === value) || !value
                  ? tableItems
                  : [...tableItems, { value, label: k.references.name }]
              return (
                <tr key={rowKey(k) || `${n}`} className="border-t border-line">
                  {named && (
                    <td className={CELL}>
                      <TextInput
                        aria-label={`Foreign key ${n} name`}
                        className={`${INPUT} min-w-36`}
                        value={k.name}
                        onChange={(e) => set(i, { name: e.target.value })}
                      />
                    </td>
                  )}
                  <td className={CELL}>
                    <NamesInput
                      label={`Foreign key ${n} columns`}
                      names={k.columns}
                      onChange={(columns) => set(i, { columns })}
                    />
                  </td>
                  <td className={CELL}>
                    <Select
                      items={items}
                      value={value || null}
                      onValueChange={(v) => {
                        if (!v) return
                        const [schema, name] = v.split('\u0000')
                        set(i, { references: schema ? { schema, name } : { name } })
                      }}
                    >
                      <SelectTrigger aria-label={`Foreign key ${n} refers to`} className="w-40">
                        <SelectValue placeholder="Choose a table" />
                      </SelectTrigger>
                      <SelectContent>
                        {items.map((t) => (
                          <SelectItem key={t.value} value={t.value}>
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className={CELL}>
                    <NamesInput
                      label={`Foreign key ${n} referenced columns`}
                      names={k.referencedColumns}
                      onChange={(referencedColumns) => set(i, { referencedColumns })}
                    />
                  </td>
                  <td className={CELL}>
                    {actionSelect(`Foreign key ${n} on update`, k.onUpdate, (onUpdate) =>
                      set(i, { onUpdate })
                    )}
                  </td>
                  <td className={CELL}>
                    {actionSelect(`Foreign key ${n} on delete`, k.onDelete, (onDelete) =>
                      set(i, { onDelete })
                    )}
                  </td>
                  <td className={CELL}>
                    <IconButton
                      label={`Remove foreign key ${k.name || n}`}
                      onClick={() =>
                        onChange({ ...def, foreignKeys: def.foreignKeys.filter((_, m) => m !== i) })
                      }
                    >
                      <TrashIcon />
                    </IconButton>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Section>
  )
}
