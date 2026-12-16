import { describe, expect, it } from 'vitest'
import type { ColumnDef, ForeignKeyDef, TableDef } from '@shared/ddl'
import type { SchemaPreview } from '@shared/schemaDiff'
import type { ColumnInfo, ForeignKeyInfo } from '@shared/types'
import { previewModel, previewSize, rowText, rowsIn, shownIn } from './preview'

function column(name: string, type = 'integer'): ColumnDef {
  return { name, type, nullable: true, default: null, autoIncrement: false, comment: '' }
}

function info(name: string, primaryKey = false): ColumnInfo {
  return { name, dataType: 'integer', nullable: true, defaultValue: null, primaryKey }
}

function key(column: string, table: string, name = `${column}_fk`): ForeignKeyDef {
  return {
    name,
    columns: [column],
    references: { name: table },
    referencedColumns: ['id'],
    onUpdate: 'no action',
    onDelete: 'no action'
  }
}

function keyInfo(table: string, column: string, to: string): ForeignKeyInfo {
  return {
    name: `${table}_${column}`,
    table: { name: table },
    columns: [column],
    references: { name: to },
    referencedColumns: ['id'],
    onUpdate: 'NO ACTION',
    onDelete: 'NO ACTION'
  }
}

function def(name: string, columns: ColumnDef[], foreignKeys: ForeignKeyDef[] = []): TableDef {
  return { table: { name }, columns, primaryKey: ['id'], indexes: [], foreignKeys }
}

// A shop: orders refer to customers, order_items to orders and products; tags stand alone.
const database: Pick<SchemaPreview, 'tables' | 'keys'> = {
  tables: [
    { table: { name: 'customers' }, columns: [info('id', true), info('email')] },
    { table: { name: 'orders' }, columns: [info('id', true), info('customer_id')] },
    { table: { name: 'order_items' }, columns: [info('id', true), info('order_id')] },
    { table: { name: 'products' }, columns: [info('id', true)] },
    { table: { name: 'tags' }, columns: [info('id', true)] }
  ],
  keys: [
    keyInfo('orders', 'customer_id', 'customers'),
    keyInfo('order_items', 'order_id', 'orders')
  ]
}

const ordersBefore = def(
  'orders',
  [column('id'), column('customer_id')],
  [key('customer_id', 'customers')]
)

describe('previewModel', () => {
  // orders gains a column and a key to products, and a payments table arrives that refers to it.
  const data: SchemaPreview = {
    ...database,
    before: [ordersBefore],
    after: [
      def(
        'orders',
        [column('id'), column('customer_id'), column('product_id')],
        [key('customer_id', 'customers'), key('product_id', 'products')]
      ),
      def('payments', [column('id'), column('order_id')], [key('order_id', 'orders')])
    ],
    renames: []
  }

  it('draws the touched tables and those joined to them, with each line’s status', () => {
    const model = previewModel(data, 'related')
    expect(model.tables.map((t) => [t.table.name, t.status])).toEqual([
      ['orders', 'changed'],
      ['payments', 'added'],
      ['customers', 'same'],
      ['order_items', 'same'],
      ['products', 'same']
    ])
    const named = model.lines.map((l) => {
      const name = (id: string): string => (JSON.parse(id) as [null, string])[1]
      return `${name(l.source)}.${l.from} → ${name(l.target)}.${l.to}: ${l.status}`
    })
    expect(named).toEqual([
      'orders.customer_id → customers.id: same',
      'orders.product_id → products.id: added',
      'payments.order_id → orders.id: added',
      'order_items.order_id → orders.id: same'
    ])
  })

  it('adds the rest of the schema when asked for all of it', () => {
    expect(previewModel(data, 'all').tables.map((t) => t.table.name)).toContain('tags')
    expect(previewModel(data, 'related').tables.map((t) => t.table.name)).not.toContain('tags')
  })

  it('marks a new column, and which columns a key uses on each side', () => {
    const orders = previewModel(data, 'related').tables[0]
    expect(orders.rows.map((r) => [r.id, r.status, r.linkBefore, r.linkAfter])).toEqual([
      ['id', 'same', false, false],
      ['customer_id', 'same', true, true],
      ['product_id', 'added', false, true]
    ])
    expect(rowsIn(orders.rows, 'before').map((r) => r.id)).toEqual(['id', 'customer_id'])
    expect(rowsIn(orders.rows, 'after')).toHaveLength(3)
  })

  it('has a removed table’s lines go with it, and lists a changed index only among changes', () => {
    const model = previewModel(
      {
        ...database,
        // Nothing else refers to orders here, or it couldn't be dropped.
        keys: database.keys.slice(0, 1),
        before: [
          ordersBefore,
          {
            ...def('tags', [column('id')]),
            indexes: [{ name: 'tags_i', columns: ['id'], unique: false }]
          }
        ],
        after: [def('tags', [column('id')])],
        renames: []
      },
      'related'
    )
    expect(model.tables.map((t) => [t.table.name, t.status])).toEqual([
      ['tags', 'changed'],
      ['orders', 'removed'],
      ['customers', 'same']
    ])
    expect(model.lines.map((l) => l.status)).toEqual(['removed'])
    const tags = model.tables[0]
    expect(rowsIn(tags.rows, 'changes').map((r) => r.id)).toEqual(['id', 'index:tags_i'])
    expect(rowsIn(tags.rows, 'before').map((r) => r.id)).toEqual(['id'])
  })

  it('keeps one line for a key whose column was renamed, and two for one that moved', () => {
    const renamed = previewModel(
      {
        ...database,
        before: [ordersBefore],
        after: [
          def(
            'orders',
            [column('id'), column('buyer_id')],
            [key('buyer_id', 'customers', 'customer_id_fk')]
          )
        ],
        renames: [
          {
            from: { name: 'orders' },
            to: { name: 'orders' },
            columns: { buyer_id: 'customer_id' },
            indexes: {}
          }
        ]
      },
      'related'
    )
    expect(renamed.lines.filter((l) => l.source === renamed.tables[0].id)).toMatchObject([
      { from: 'buyer_id', to: 'id', status: 'same' }
    ])
    const moved = previewModel(
      {
        ...database,
        before: [ordersBefore],
        after: [
          def(
            'orders',
            [column('id'), column('customer_id')],
            [key('customer_id', 'products', 'customer_id_fk')]
          )
        ],
        renames: []
      },
      'related'
    )
    const own = moved.lines.filter((l) => l.source === moved.tables[0].id)
    expect(own.map((l) => l.status).sort()).toEqual(['added', 'removed'])
  })
})

describe('what a side shows', () => {
  it('leaves an added thing out before and a removed one out after', () => {
    expect(shownIn('added', 'before')).toBe(false)
    expect(shownIn('removed', 'after')).toBe(false)
    expect(shownIn('added', 'changes') && shownIn('removed', 'changes')).toBe(true)
  })

  it('writes both sides of a changed row among the changes', () => {
    const [table] = previewModel(
      {
        ...database,
        before: [ordersBefore],
        after: [
          def(
            'orders',
            [column('id', 'bigint'), column('customer_id')],
            [key('customer_id', 'customers')]
          )
        ],
        renames: []
      },
      'related'
    ).tables
    const id = table.rows[0]
    expect(rowText(id, 'before')).toEqual({ name: 'id', detail: 'integer' })
    expect(rowText(id, 'changes')).toEqual({ name: 'id', detail: 'integer → bigint' })
    expect(rowText(id, 'after')).toEqual({ name: 'id', detail: 'bigint' })
  })

  it('makes a box as tall as each side’s rows, and one width for all three', () => {
    const [orders] = previewModel(
      { ...database, before: [ordersBefore], after: [def('orders', [column('id')])], renames: [] },
      'related'
    ).tables
    const size = previewSize(orders)
    expect(size.heights.before).toBeGreaterThan(size.heights.after)
    expect(size.heights.changes).toBe(size.heights.before)
    expect(size.width).toBeGreaterThanOrEqual(180)
  })
})
