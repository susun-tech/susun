import { describe, expect, it } from 'vitest'
import {
  canSee,
  canSeeObject,
  postgresVisible,
  visibleKeys,
  visibleTables,
  type Visible
} from './aiVisible'

const visible: Visible = {
  tables: new Set([JSON.stringify(['shop', 'orders']), JSON.stringify(['shop', 'top_sellers'])]),
  routines: new Set([JSON.stringify(['shop', 'total', 'order_id integer'])])
}

describe('what an AI account can use on PostgreSQL', () => {
  it('reads it from the catalog, by the account’s own rights', async () => {
    const asked: string[] = []
    const result = await postgresVisible({
      query: async (sql: string) => {
        asked.push(sql)
        return {
          columns: [],
          rows: sql.includes('pg_proc')
            ? [['shop', 'total', 'order_id integer']]
            : [['shop', 'orders']],
          rowCount: 1,
          durationMs: 0
        }
      }
    })
    expect(asked[0]).toMatch(/has_table_privilege\(c\.oid, 'SELECT'\) or has_any_column_privilege/)
    expect(asked[0]).toMatch(/has_schema_privilege\(n\.oid, 'USAGE'\)/)
    expect(asked[1]).toMatch(/has_function_privilege\(p\.oid, 'EXECUTE'\)/)
    expect(canSee({ schema: 'shop', name: 'orders' }, result)).toBe(true)
  })

  it('leaves out the tables it can’t select from, and keys to them', () => {
    const tables = [
      { schema: 'shop', name: 'orders', type: 'table' as const },
      { schema: 'shop', name: 'salaries', type: 'table' as const },
      { schema: 'hr', name: 'orders', type: 'table' as const }
    ]
    expect(visibleTables(tables, visible).map((t) => `${t.schema}.${t.name}`)).toEqual([
      'shop.orders'
    ])
    const key = (from: string, to: string): Parameters<typeof visibleKeys>[0][number] => ({
      name: 'k',
      table: { schema: 'shop', name: from },
      columns: ['a'],
      references: { schema: 'shop', name: to },
      referencedColumns: ['a'],
      onUpdate: 'NO ACTION',
      onDelete: 'NO ACTION'
    })
    expect(
      visibleKeys([key('orders', 'top_sellers'), key('orders', 'salaries')], visible)
    ).toHaveLength(1)
  })

  it('shows views by its rights on them, routines it can run, and triggers of tables it sees', () => {
    expect(canSeeObject({ kind: 'view', schema: 'shop', name: 'top_sellers' }, visible)).toBe(true)
    expect(canSeeObject({ kind: 'view', schema: 'shop', name: 'payroll' }, visible)).toBe(false)
    expect(
      canSeeObject(
        { kind: 'function', schema: 'shop', name: 'total', args: 'order_id integer' },
        visible
      )
    ).toBe(true)
    // An overload it can't run.
    expect(
      canSeeObject({ kind: 'function', schema: 'shop', name: 'total', args: 'text' }, visible)
    ).toBe(false)
    expect(
      canSeeObject({ kind: 'trigger', schema: 'shop', name: 'audit', table: 'orders' }, visible)
    ).toBe(true)
    expect(
      canSeeObject({ kind: 'trigger', schema: 'shop', name: 'audit', table: 'salaries' }, visible)
    ).toBe(false)
  })
})
