import { describe, expect, it } from 'vitest'
import type { ForeignKeyInfo, TableInfo } from '@shared/types'
import {
  anchorY,
  communities,
  initialViewport,
  layout,
  linkPath,
  linkSides,
  linksAmong,
  nodeSize,
  referencesOf,
  routeLink,
  tableKey,
  tablesToShow,
  titleLines
} from './model'

function fk(
  table: string,
  columns: string[],
  references: string,
  referencedColumns: string[],
  schema?: string,
  referencedSchema = schema
): ForeignKeyInfo {
  return {
    name: null,
    table: { schema, name: table },
    columns,
    references: { schema: referencedSchema, name: references },
    referencedColumns,
    onUpdate: 'NO ACTION',
    onDelete: 'NO ACTION'
  }
}

const TABLES: TableInfo[] = [
  { schema: 'public', name: 'accounts', type: 'table' },
  { schema: 'public', name: 'orders', type: 'table' },
  { schema: 'public', name: 'order_items', type: 'table' },
  { schema: 'public', name: 'products', type: 'table' },
  { schema: 'public', name: 'unlinked', type: 'table' },
  { schema: 'public', name: 'order_totals', type: 'view' },
  { schema: 'audit', name: 'events', type: 'table' }
]

const KEYS = [
  fk('orders', ['account_id'], 'accounts', ['id'], 'public'),
  fk('order_items', ['order_id'], 'orders', ['id'], 'public'),
  fk('order_items', ['product_id'], 'products', ['id'], 'public'),
  fk('events', ['order_id'], 'orders', ['id'], 'audit', 'public'),
  // A tree: an account's parent account.
  fk('accounts', ['parent_id'], 'accounts', ['id'], 'public')
]

describe('tablesToShow', () => {
  it('shows the table, then those it refers to and those referring to it, by name', () => {
    const shown = tablesToShow({ schema: 'public', name: 'orders' }, 'related', TABLES, KEYS)
    expect(shown).toEqual([
      { schema: 'public', name: 'orders' },
      { schema: 'audit', name: 'events' },
      { schema: 'public', name: 'accounts' },
      { schema: 'public', name: 'order_items' }
    ])
  })

  it('shows a table referring to itself once', () => {
    const shown = tablesToShow({ schema: 'public', name: 'accounts' }, 'related', TABLES, KEYS)
    expect(shown.map((t) => t.name)).toEqual(['accounts', 'orders'])
  })

  it('shows just the table when no foreign key links it', () => {
    const shown = tablesToShow({ schema: 'public', name: 'unlinked' }, 'related', TABLES, KEYS)
    expect(shown).toEqual([{ schema: 'public', name: 'unlinked' }])
  })

  it("shows every table of the table's schema, not views or other schemas", () => {
    const shown = tablesToShow({ schema: 'public', name: 'orders' }, 'all', TABLES, KEYS)
    expect(shown.map((t) => t.name)).toEqual([
      'orders',
      'accounts',
      'order_items',
      'products',
      'unlinked'
    ])
  })

  it('treats tables without a schema (MySQL, SQLite) as one schema', () => {
    const tables: TableInfo[] = [
      { name: 'a', type: 'table' },
      { name: 'b', type: 'table' }
    ]
    expect(tablesToShow({ name: 'b' }, 'all', tables, [])).toEqual([
      { schema: undefined, name: 'b' },
      { schema: undefined, name: 'a' }
    ])
  })
})

describe('linksAmong', () => {
  it('keeps the keys whose two tables are shown', () => {
    const shown = tablesToShow({ schema: 'public', name: 'orders' }, 'related', TABLES, KEYS)
    const links = linksAmong(shown, KEYS)
    // order_items → products is left out, since products isn't shown.
    expect(links.map((l) => `${l.key.table.name}→${l.key.references.name}`)).toEqual([
      'orders→accounts',
      'order_items→orders',
      'events→orders',
      'accounts→accounts'
    ])
    expect(links[0].source).toBe(tableKey({ schema: 'public', name: 'orders' }))
    expect(links[0].target).toBe(tableKey({ schema: 'public', name: 'accounts' }))
    expect(new Set(links.map((l) => l.id)).size).toBe(links.length)
  })
})

describe('tableKey', () => {
  it('tells apart a schema-qualified name from a name with a dot in it', () => {
    expect(tableKey({ schema: 'a', name: 'b' })).not.toBe(tableKey({ name: 'a.b' }))
  })
})

describe('nodeSize', () => {
  const column = (name: string, dataType: string): Parameters<typeof nodeSize>[1][number] => ({
    name,
    dataType,
    nullable: true,
    defaultValue: null,
    primaryKey: false
  })

  it('is tall enough for its header, a row per column (or one with none), padding and border', () => {
    expect(nodeSize({ name: 't' }, []).height).toBe(32 + 22 + 10)
    expect(nodeSize({ name: 't' }, [column('a', 'int'), column('b', 'int')]).height).toBe(
      32 + 44 + 10
    )
  })

  it('widens for long names and types, within limits', () => {
    const narrow = nodeSize({ name: 't' }, [column('id', 'int')]).width
    const wide = nodeSize({ name: 't' }, [column('description', 'character varying(255)')]).width
    const widest = nodeSize({ name: 't' }, [column('x'.repeat(200), 'text')]).width
    expect(narrow).toBe(180)
    expect(wide).toBeGreaterThan(narrow)
    expect(widest).toBe(360)
  })
})

describe('layout', () => {
  const node = (id: string, height = 100): { id: string; width: number; height: number } => ({
    id,
    width: 200,
    height
  })

  it('puts a table left of the tables referring to it', () => {
    const at = layout([node('child'), node('parent')], [{ source: 'child', target: 'parent' }])
    expect(at.get('parent')!.x + 200).toBeLessThan(at.get('child')!.x)
  })

  it('places every table, without overlaps, unlinked ones beneath the linked', () => {
    const nodes = [node('a'), node('b', 300), node('c'), node('lone1'), node('lone2'), node('self')]
    const links = [
      { source: 'b', target: 'a' },
      { source: 'c', target: 'a' },
      { source: 'self', target: 'self' }
    ]
    const at = layout(nodes, links)
    expect([...at.keys()].sort()).toEqual(['a', 'b', 'c', 'lone1', 'lone2', 'self'])
    const boxes = nodes.map((n) => ({ ...n, ...at.get(n.id)! }))
    for (const p of boxes) {
      for (const q of boxes) {
        if (p === q) continue
        const apart =
          p.x + p.width <= q.x ||
          q.x + q.width <= p.x ||
          p.y + p.height <= q.y ||
          q.y + q.height <= p.y
        expect(apart, `${p.id} overlaps ${q.id}`).toBe(true)
      }
    }
    const linkedBottom = Math.max(
      ...boxes.filter((b) => 'abc'.includes(b.id)).map((b) => b.y + b.height)
    )
    for (const id of ['lone1', 'lone2', 'self']) expect(at.get(id)!.y).toBeGreaterThan(linkedBottom)
  })

  it('lays out a diagram of only unlinked tables as a grid from the origin', () => {
    const at = layout([node('a'), node('b'), node('c'), node('d')], [])
    expect(at.get('a')).toEqual({ x: 0, y: 0 })
    expect(at.get('b')).toEqual({ x: 232, y: 0 })
    // Four tables make rows of three.
    expect(at.get('d')).toEqual({ x: 0, y: 132 })
  })

  it('wraps a column of many tables referring to one into balanced columns', () => {
    const children = Array.from({ length: 9 }, (_, i) => node(`child${i}`))
    const nodes = [node('hub'), ...children, node('grandchild')]
    const links = [
      ...children.map((c) => ({ source: c.id, target: 'hub' })),
      { source: 'grandchild', target: 'child0' }
    ]
    const at = layout(nodes, links)
    const xs = new Set(children.map((c) => at.get(c.id)!.x))
    // 9 tables of 100px make a column 1,156px tall, far taller than the diagram's area allows:
    // several columns, the same number in each.
    expect(xs.size).toBeGreaterThan(1)
    for (const x of xs) {
      expect(children.filter((c) => at.get(c.id)!.x === x)).toHaveLength(9 / xs.size)
      expect(at.get('hub')!.x + 200).toBeLessThan(x)
    }
    // The rank after it moved over, clear of the new columns.
    expect(at.get('grandchild')!.x).toBeGreaterThan(Math.max(...xs) + 200)
    const boxes = nodes.map((n) => ({ ...n, ...at.get(n.id)! }))
    for (const p of boxes) {
      for (const q of boxes) {
        if (p === q) continue
        const apart =
          p.x + p.width <= q.x ||
          q.x + q.width <= p.x ||
          p.y + p.height <= q.y ||
          q.y + q.height <= p.y
        expect(apart, `${p.id} overlaps ${q.id}`).toBe(true)
      }
    }
  })
})

describe('linkSides', () => {
  const box = (x: number): { x: number; y: number; width: number } => ({ x, y: 0, width: 100 })

  it('faces the two tables when one is to the side of the other', () => {
    expect(linkSides(box(0), box(300), false)).toEqual({ source: 'right', target: 'left' })
    expect(linkSides(box(300), box(0), false)).toEqual({ source: 'left', target: 'right' })
  })

  it('loops on the right for tables one above the other, or a table referring to itself', () => {
    expect(linkSides(box(0), box(50), false)).toEqual({ source: 'right', target: 'right' })
    expect(linkSides(box(0), box(0), true)).toEqual({ source: 'right', target: 'right' })
  })
})

describe('referencesOf', () => {
  it("names what each of the table's foreign key columns refers to", () => {
    const refs = referencesOf({ schema: 'audit', name: 'events' }, KEYS)
    expect(refs).toEqual(new Map([['order_id', ['public.orders.id']]]))
    const composite = referencesOf({ name: 'line' }, [
      fk('line', ['order_id', 'n'], 'slot', ['order_id', 'n']),
      fk('line', ['order_id'], 'orders', ['id'])
    ])
    expect(composite).toEqual(
      new Map([
        ['order_id', ['slot.order_id', 'orders.id']],
        ['n', ['slot.n']]
      ])
    )
  })
})

describe('layout of a large schema', () => {
  const node = (id: string): { id: string; width: number; height: number } => ({
    id,
    width: 200,
    height: 100
  })

  it('keeps the tables of a large schema that are linked to each other together', () => {
    // Three clusters of six (a hub and five referring to it), each hub referring to `users`.
    const names = ['a', 'b', 'c']
    const nodes = [
      node('users'),
      ...names.flatMap((n) => [node(n), ...Array.from({ length: 5 }, (_, i) => node(`${n}${i}`))])
    ]
    const links = names.flatMap((n) => [
      { source: n, target: 'users' },
      ...Array.from({ length: 5 }, (_, i) => ({ source: `${n}${i}`, target: n }))
    ])
    const at = layout(nodes, links)
    const boxes = nodes.map((n) => ({ ...n, ...at.get(n.id)! }))
    for (const p of boxes) {
      for (const q of boxes) {
        if (p === q) continue
        const apart =
          p.x + p.width <= q.x ||
          q.x + q.width <= p.x ||
          p.y + p.height <= q.y ||
          q.y + q.height <= p.y
        expect(apart, `${p.id} overlaps ${q.id}`).toBe(true)
      }
    }
    // No table of another cluster sits inside the box around a cluster.
    for (const n of names) {
      const own = boxes.filter((b) => b.id.startsWith(n))
      const left = Math.min(...own.map((b) => b.x))
      const right = Math.max(...own.map((b) => b.x + b.width))
      const top = Math.min(...own.map((b) => b.y))
      const bottom = Math.max(...own.map((b) => b.y + b.height))
      for (const other of boxes.filter((b) => !b.id.startsWith(n) && b.id !== 'users')) {
        const inside =
          other.x < right &&
          other.x + other.width > left &&
          other.y < bottom &&
          other.y + other.height > top
        expect(inside, `${other.id} is among ${n}'s tables`).toBe(false)
      }
    }
  })

  it('is wider for a wide pane than for a tall one', () => {
    const nodes = Array.from({ length: 30 }, (_, i) => node(`t${i}`))
    const links = nodes.slice(1).map((n, i) => ({ source: n.id, target: `t${Math.floor(i / 3)}` }))
    const shape = (aspect: number): number => {
      const at = layout(nodes, links, aspect)
      const boxes = nodes.map((n) => ({ ...n, ...at.get(n.id)! }))
      const width =
        Math.max(...boxes.map((b) => b.x + b.width)) - Math.min(...boxes.map((b) => b.x))
      const height =
        Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y))
      return width / height
    }
    expect(shape(2.5)).toBeGreaterThan(shape(0.7))
  })
})

describe('communities', () => {
  it('groups the tables that are linked more to each other than to the rest', () => {
    const clique = (ids: string[]): { a: string; b: string; weight: number }[] =>
      ids.flatMap((a, i) => ids.slice(i + 1).map((b) => ({ a, b, weight: 1 })))
    const ids = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'alone']
    const edges = [
      ...clique(['a1', 'a2', 'a3', 'a4']),
      ...clique(['b1', 'b2', 'b3', 'b4']),
      { a: 'a1', b: 'b1', weight: 1 }
    ]
    expect(communities(ids, edges)).toEqual([
      ['a1', 'a2', 'a3', 'a4'],
      ['b1', 'b2', 'b3', 'b4'],
      ['alone']
    ])
  })
})

describe('titleLines', () => {
  it('keeps a short name on one line', () => {
    expect(titleLines('orders', { width: 240, height: 200 }).lines).toEqual(['orders'])
  })

  it('breaks a long name after an underscore where that lets it be larger', () => {
    const one = titleLines('productcategories', { width: 240, height: 200 })
    const two = titleLines('product_categories', { width: 240, height: 200 })
    expect(two.lines).toEqual(['product_', 'categories'])
    expect(two.size).toBeGreaterThan(one.size)
  })

  it('does not break a name in a box too short for two lines to be larger', () => {
    expect(titleLines('order_items', { width: 400, height: 40 }).lines).toEqual(['order_items'])
  })
})

describe('anchorY', () => {
  const columns = [{ name: 'id' }, { name: 'account_id' }]

  it("is the middle of the column's row", () => {
    // 1 border + 32 header + 4 padding, then rows of 22.
    expect(anchorY(columns, 'id')).toBe(48)
    expect(anchorY(columns, 'account_id')).toBe(70)
  })

  it('is the middle of the header for no column, or one not shown', () => {
    expect(anchorY(columns, null)).toBe(17)
    expect(anchorY(columns, 'gone')).toBe(17)
  })
})

describe('linkPath', () => {
  it('leaves and enters level with its ends, with a foot at the key and a bar at the target', () => {
    const d = linkPath({ x: 500, y: 100 }, 'left', { x: 200, y: 40 }, 'right')
    // Out to the left of the key's table, and in from the right of the one referred to.
    expect(d.startsWith('M500 100H484C')).toBe(true)
    expect(d).toContain('216 40H200')
    // The crow's foot fans from 12px out to the table's edge; the bar is 7px off the other.
    expect(d).toContain('M488 100L500 94M488 100L500 106')
    expect(d).toContain('M207 34V46')
  })

  it('loops out to the right when both ends are on the right', () => {
    const d = linkPath({ x: 200, y: 0 }, 'right', { x: 200, y: 400 }, 'right')
    const [x1, , x2] = /C(\S+) (\S+) (\S+) (\S+)/.exec(d)!.slice(1).map(Number)
    expect(x1).toBeGreaterThan(216)
    expect(x2).toBeGreaterThan(216)
  })
})

describe('routeLink', () => {
  const box = (
    x: number,
    y: number,
    width = 200,
    height = 100
  ): { x: number; y: number; width: number; height: number } => ({ x, y, width, height })
  // The points a routed line's path goes through or bends at, without its end marks.
  const pointsOf = (d: string): { x: number; y: number }[] => {
    const line = d.slice(0, d.indexOf('M', 1))
    const numbers = [...line.matchAll(/-?\d+(\.\d+)?/g)].map((m) => Number(m[0]))
    return numbers.flatMap((x, i) => (i % 2 === 0 ? [{ x, y: numbers[i + 1] }] : []))
  }

  it('curved, is the curve between facing sides whatever is in the way', () => {
    const source = box(800, 0)
    const target = box(0, 0)
    const between = box(400, -100, 200, 300)
    expect(routeLink(source, 48, target, 48, false, [source, target, between], 'curved')).toBe(
      linkPath({ x: 800, y: 48 }, 'left', { x: 200, y: 48 }, 'right')
    )
  })

  it('angled, steps midway between tables that face each other', () => {
    const source = box(600, 100)
    const target = box(0, 0)
    const d = routeLink(source, 48, target, 48, false, [source, target], 'angled')
    expect(d).not.toContain('C')
    const points = pointsOf(d)
    expect(points[0]).toEqual({ x: 600, y: 148 })
    expect(points[points.length - 1]).toEqual({ x: 200, y: 48 })
    // Level, then upright at x = 400, then level: every point is on one of those three lines.
    for (const p of points) expect(p.y === 148 || p.y === 48 || p.x === 400).toBe(true)
  })

  it('angled, is one straight line between level ends', () => {
    const source = box(600, 0)
    const target = box(0, 0)
    expect(pointsOf(routeLink(source, 48, target, 48, false, [source, target], 'angled'))).toEqual([
      { x: 600, y: 48 },
      { x: 200, y: 48 }
    ])
  })

  it('angled, goes around a table that is in the way, by the shorter side', () => {
    const source = box(800, 0)
    const target = box(0, 0)
    // The table in the way reaches far up, and only a little below the line.
    const between = box(400, -1000, 200, 1100)
    const d = routeLink(source, 48, target, 48, false, [source, target, between], 'angled')
    const points = pointsOf(d)
    expect(points[0]).toEqual({ x: 800, y: 48 })
    expect(points[points.length - 1]).toEqual({ x: 200, y: 48 })
    // No point of it is in the table or within 4px of it, and it passes beneath.
    for (const p of points) {
      const inside = p.x > 396 && p.x < 604 && p.y > -1004 && p.y < 104
      expect(inside, `${p.x},${p.y} is in the table`).toBe(false)
    }
    expect(points.some((p) => p.y >= 100)).toBe(true)
    expect(points.every((p) => p.y > -100)).toBe(true)
  })

  it("angled, loops a table's line to itself out and back", () => {
    const table = box(0, 0)
    const points = pointsOf(routeLink(table, 70, table, 48, true, [table], 'angled'))
    expect(points[0]).toEqual({ x: 200, y: 70 })
    expect(points[points.length - 1]).toEqual({ x: 200, y: 48 })
    expect(Math.max(...points.map((p) => p.x))).toBe(232)
  })

  it('angled, still draws a line to a table that is walled in', () => {
    const source = box(1000, 0)
    const target = box(0, 0)
    const walls = [box(-300, -300, 800, 250), box(-300, 150, 800, 250), box(250, -100, 100, 300)]
    const d = routeLink(source, 48, target, 48, false, [source, target, ...walls], 'angled')
    expect(pointsOf(d)[0]).toEqual({ x: 1000, y: 48 })
  })
})

describe('initialViewport', () => {
  const pane = { width: 800, height: 600 }
  type Box = { id: string; x: number; y: number; width: number; height: number }
  const box = (id: string, x: number, y: number, width = 200, height = 100): Box => ({
    id,
    x,
    y,
    width,
    height
  })

  it('centres a small diagram at 100%, not larger', () => {
    expect(initialViewport([box('a', 0, 0), box('b', 300, 0)], 'a', pane, 'read')).toEqual({
      x: 150,
      y: 250,
      zoom: 1
    })
  })

  it('fits a diagram that is readable when fitted', () => {
    // 1,000px wide in 800 - 48: 75%.
    const view = initialViewport([box('a', 0, 0), box('b', 800, 300)], 'a', pane, 'read')
    expect(view.zoom).toBeCloseTo(0.752)
    expect(view.x).toBe(24)
  })

  it('opens a diagram too big to read fitted at 80%, centred on its own table', () => {
    const boxes = [box('a', 0, 0), box('own', 2000, 1000), box('c', 4000, 2000)]
    expect(initialViewport(boxes, 'own', pane, 'read')).toEqual({
      x: 400 - 2100 * 0.8,
      y: 300 - 1050 * 0.8,
      zoom: 0.8
    })
  })

  it('shows all of a whole schema even when that is too small to read', () => {
    const boxes = [box('a', 0, 0), box('own', 1000, 500), box('c', 2800, 1400)]
    const view = initialViewport(boxes, 'own', pane, 'overview')
    // 3,000px wide in 800 - 48.
    expect(view.zoom).toBeCloseTo(752 / 3000)
    expect(view.x).toBe(24)
  })

  it('opens a schema too big to show whole even as names on its own table', () => {
    const boxes = [box('a', 0, 0), box('own', 5000, 3000), box('c', 10000, 6000)]
    expect(initialViewport(boxes, 'own', pane, 'overview').zoom).toBe(0.8)
  })

  it('shows the top of an own table taller than the pane', () => {
    const boxes = [box('a', 0, 0), box('own', 3000, 500, 200, 1000), box('c', 6000, 0)]
    expect(initialViewport(boxes, 'own', pane, 'read').y).toBe(24 - 500 * 0.8)
  })
})
