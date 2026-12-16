import { describe, expect, it } from 'vitest'
import { startEditing, renameColumn, type ColumnDef, type TableDef } from './ddl'
import { countChanges, describeCounts, diffSchema, editedSides } from './schemaDiff'

function column(name: string, type = 'integer', more: Partial<ColumnDef> = {}): ColumnDef {
  return { name, type, nullable: true, default: null, autoIncrement: false, comment: '', ...more }
}

function table(name: string, columns: ColumnDef[], more: Partial<TableDef> = {}): TableDef {
  return { table: { name }, columns, primaryKey: [], indexes: [], foreignKeys: [], ...more }
}

const customers = table('customers', [column('id'), column('email', 'text')], {
  primaryKey: ['id']
})
const orders = table(
  'orders',
  [column('id'), column('customer_id'), column('status', 'text'), column('note', 'text')],
  {
    primaryKey: ['id'],
    indexes: [{ name: 'orders_status', columns: ['status'], unique: false }],
    foreignKeys: [
      {
        name: 'orders_customer',
        columns: ['customer_id'],
        references: { name: 'customers' },
        referencedColumns: ['id'],
        onUpdate: 'no action',
        onDelete: 'no action'
      }
    ]
  }
)

describe('diffSchema', () => {
  it('finds nothing in two sides that match', () => {
    const diffs = diffSchema([customers, orders], [customers, orders])
    expect(diffs.map((d) => d.status)).toEqual(['same', 'same'])
    expect(describeCounts(countChanges(diffs))).toEqual([])
  })

  it('tells added and removed tables, without counting what they hold', () => {
    const payments = table('payments', [column('id'), column('order_id')])
    const diffs = diffSchema([customers, orders], [customers, payments])
    expect(diffs.map((d) => [d.table.name, d.status])).toEqual([
      ['customers', 'same'],
      ['payments', 'added'],
      ['orders', 'removed']
    ])
    expect(diffs[1].columns.map((c) => c.status)).toEqual(['same', 'same'])
    expect(describeCounts(countChanges(diffs))).toEqual(['1 table added', '1 table removed'])
  })

  it('puts a removed column after the one it followed, and a new one where it is', () => {
    const after = {
      ...orders,
      columns: [column('id'), column('customer_id'), column('placed_at', 'timestamptz')]
    }
    const [diff] = diffSchema([orders], [{ ...after, indexes: [] }])
    expect(diff.status).toBe('changed')
    expect(diff.columns.map((c) => [c.name, c.status])).toEqual([
      ['id', 'same'],
      ['customer_id', 'same'],
      ['status', 'removed'],
      ['note', 'removed'],
      ['placed_at', 'added']
    ])
    expect(diff.indexes.map((i) => [i.name, i.status])).toEqual([['orders_status', 'removed']])
    expect(describeCounts(countChanges([diff]))).toEqual([
      '1 column added',
      '2 columns removed',
      '1 index removed'
    ])
  })

  it('says what changed about a column', () => {
    const after = {
      ...orders,
      primaryKey: ['id', 'status'],
      columns: [
        column('id', 'bigint'),
        column('customer_id', 'integer', { nullable: false }),
        column('status', 'text', { default: "'new'" }),
        column('note', 'text', { comment: 'For the courier' })
      ]
    }
    const [diff] = diffSchema([orders], [after])
    expect(diff.columns.map((c) => c.notes)).toEqual([
      ['type integer → bigint'],
      ['now NOT NULL'],
      ["default none → 'new'", 'added to the primary key'],
      ['comment changed']
    ])
    expect(diff.columns.every((c) => c.status === 'changed')).toBe(true)
  })

  it('says what changed about an index and a foreign key', () => {
    const after: TableDef = {
      ...orders,
      indexes: [
        { name: 'orders_status', columns: ['status', 'id'], unique: true },
        { name: 'orders_note', columns: ['note'], unique: false }
      ],
      foreignKeys: [{ ...orders.foreignKeys[0], onDelete: 'cascade' }]
    }
    const [diff] = diffSchema([orders], [after])
    expect(diff.indexes.map((i) => [i.name, i.status, i.notes])).toEqual([
      ['orders_status', 'changed', ['columns status → status, id', 'now unique']],
      ['orders_note', 'added', []]
    ])
    expect(diff.foreignKeys.map((k) => [k.status, k.notes])).toEqual([
      ['changed', ['on delete no action → cascade']]
    ])
  })

  it("tells SQLite's unnamed foreign keys apart by what they join", () => {
    const key = { ...orders.foreignKeys[0], name: '' }
    const other = { ...key, columns: ['id'] }
    const [diff] = diffSchema(
      [{ ...orders, foreignKeys: [key] }],
      [{ ...orders, foreignKeys: [other, { ...key, onDelete: 'set null' as const }] }]
    )
    expect(diff.foreignKeys.map((k) => k.status)).toEqual(['added', 'changed'])
  })

  it('takes a column that went and one that came for two columns, unless told of a rename', () => {
    const after = {
      ...orders,
      columns: orders.columns.map((c) => (c.name === 'note' ? { ...c, name: 'remark' } : c))
    }
    const [apart] = diffSchema([orders], [after])
    expect(apart.columns.slice(-2).map((c) => [c.name, c.status])).toEqual([
      ['note', 'removed'],
      ['remark', 'added']
    ])
    const [renamed] = diffSchema(
      [orders],
      [after],
      [{ from: orders.table, to: orders.table, columns: { remark: 'note' }, indexes: {} }]
    )
    expect(renamed.columns.at(-1)).toMatchObject({
      name: 'remark',
      was: 'note',
      status: 'changed',
      notes: ['renamed from note']
    })
  })
})

describe('editedSides', () => {
  it('knows a renamed column, table and index, and leaves what follows the rename unchanged', () => {
    let edited = renameColumn(startEditing(orders), 2, 'state')
    edited = {
      ...edited,
      table: { name: ' purchases ' },
      indexes: edited.indexes.map((i) => ({ ...i, name: 'purchases_state' }))
    }
    const sides = editedSides(orders, edited)
    const [diff] = diffSchema(sides.before, sides.after, sides.renames)
    expect(diff).toMatchObject({
      status: 'changed',
      table: { name: 'purchases' },
      was: orders.table
    })
    expect(diff.columns.find((c) => c.name === 'state')).toMatchObject({
      was: 'status',
      notes: ['renamed from status']
    })
    // The index is on the same column, under its new name: only the index's name changed.
    expect(diff.indexes).toMatchObject([
      { name: 'purchases_state', was: 'orders_status', notes: ['renamed from orders_status'] }
    ])
    expect(describeCounts(countChanges([diff]))).toEqual([
      '1 table renamed',
      '1 column changed',
      '1 index changed'
    ])
  })

  it('has no before for a table being made', () => {
    const sides = editedSides(null, startEditing(customers))
    expect(sides.before).toEqual([])
    expect(diffSchema(sides.before, sides.after).map((d) => d.status)).toEqual(['added'])
    expect(sides.after[0].columns[0]).toEqual(customers.columns[0])
  })
})
