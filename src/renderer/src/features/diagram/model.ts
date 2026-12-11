import dagre from '@dagrejs/dagre'
import type { ColumnInfo, ForeignKeyInfo, TableInfo, TableRef } from '@shared/types'
import type { DiagramScope } from '@renderer/store/tabs'

// What an ER diagram shows and where: which tables, the foreign keys between them, each table's
// size, the layout, and the lines' shapes. Pure, so it can be tested; Canvas draws it.

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

// A table's id in the diagram (its node id, and its key in a tab's `positions`).
export function tableKey(table: TableRef): string {
  return JSON.stringify([table.schema ?? null, table.name])
}

function same(a: TableRef, b: TableRef): boolean {
  return a.name === b.name && (a.schema ?? null) === (b.schema ?? null)
}

function byName(a: TableRef, b: TableRef): number {
  return (a.schema ?? '').localeCompare(b.schema ?? '') || a.name.localeCompare(b.name)
}

// The diagram's tables, its own first. 'related' adds the tables its foreign keys refer to and those
// whose foreign keys refer to it, by name; 'all' adds the other tables (not views) of its schema, in
// the order listed.
export function tablesToShow(
  table: TableRef,
  scope: DiagramScope,
  tables: TableInfo[],
  keys: ForeignKeyInfo[]
): TableRef[] {
  const own = { schema: table.schema, name: table.name }
  if (scope === 'all') {
    const others = tables.filter(
      (t) => t.type === 'table' && (t.schema ?? null) === (own.schema ?? null) && !same(t, own)
    )
    return [own, ...others.map((t) => ({ schema: t.schema, name: t.name }))]
  }
  const related = new Map<string, TableRef>()
  for (const key of keys) {
    if (same(key.table, own)) related.set(tableKey(key.references), key.references)
    if (same(key.references, own)) related.set(tableKey(key.table), key.table)
  }
  related.delete(tableKey(own))
  return [own, ...[...related.values()].sort(byName)]
}

// A foreign key drawn in the diagram, from the table that has it (`source`) to the table it refers
// to (`target`), both table keys.
export interface Link {
  id: string
  key: ForeignKeyInfo
  source: string
  target: string
}

// The foreign keys between the shown tables.
export function linksAmong(shown: TableRef[], keys: ForeignKeyInfo[]): Link[] {
  const ids = new Set(shown.map(tableKey))
  return keys.flatMap((key, i) => {
    const source = tableKey(key.table)
    const target = tableKey(key.references)
    if (!ids.has(source) || !ids.has(target)) return []
    return [{ id: `fk${i}`, key, source, target }]
  })
}

// A table's box: its name in a header, then a row per column with its type. Text isn't measured
// (the layout runs before anything renders), so the width is estimated from the longest line,
// within limits; a longer name or type is cut short with an ellipsis.
const HEADER_HEIGHT = 32
const ROW_HEIGHT = 22
const BODY_PADDING = 4
const BORDER = 1
const MIN_WIDTH = 180
const MAX_WIDTH = 360
// Average widths of a character of 12px system text and 11px monospace, a little generous.
const SANS_CHAR = 7
const MONO_CHAR = 6.7

export function nodeSize(table: TableRef, columns: ColumnInfo[]): Size {
  const title = (table.schema ? table.schema.length + 1 : 0) + table.name.length
  // The header's icon and padding; a row's key icon, padding and the gap before its type.
  let width = title * SANS_CHAR + 48
  for (const c of columns) {
    width = Math.max(width, c.name.length * SANS_CHAR + c.dataType.length * MONO_CHAR + 64)
  }
  return {
    width: Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))),
    height: HEADER_HEIGHT + Math.max(1, columns.length) * ROW_HEIGHT + (BODY_PADDING + BORDER) * 2
  }
}

const NODE_GAP = 32
const RANK_GAP = 80
// Between groups of tables, wide enough that the groups read as groups.
const GROUP_GAP = 96
// Width to height: the shape a diagram aims for unless it's told its pane's, wider than tall as a
// window is.
const ASPECT = 1.6
// With more linked tables than this, they are laid out in groups.
const GROUP_FROM = 12

type Box = { id: string } & Size
type Ends = { source: string; target: string }

// Some tables laid out together: where each is from the block's top-left corner, and its size.
type Block = Size & { at: Map<string, Point> }

function blockOf(positions: Map<string, Point>, boxes: Box[]): Block {
  const left = Math.min(...boxes.map((b) => positions.get(b.id)?.x ?? 0))
  const top = Math.min(...boxes.map((b) => positions.get(b.id)?.y ?? 0))
  const at = new Map<string, Point>()
  let width = 0
  let height = 0
  for (const box of boxes) {
    const p = positions.get(box.id) ?? { x: 0, y: 0 }
    at.set(box.id, { x: p.x - left, y: p.y - top })
    width = Math.max(width, p.x - left + box.width)
    height = Math.max(height, p.y - top + box.height)
  }
  return { at, width, height }
}

// Places the tables. A few linked tables are one layered drawing (`layoutLinked`). A whole schema
// drawn that way is a tangle, since most tables refer to a few (accounts, users), so more than
// GROUP_FROM are first split into groups that refer mostly to each other (`communities`), each
// drawn on its own, and the groups are then packed together with those that share foreign keys
// side by side (`arrange`). Tables with no foreign keys (or only to themselves) go in a grid
// beneath, as wide as the rest. `aspect` is the shape to aim for, width to height: the pane's, so
// that the drawing fits it as large as it can. Positions are top-left corners.
export function layout(nodes: Box[], links: Ends[], aspect = ASPECT): Map<string, Point> {
  const real = links.filter((l) => l.source !== l.target)
  const linkedIds = new Set(real.flatMap((l) => [l.source, l.target]))
  const linked = nodes.filter((n) => linkedIds.has(n.id))
  const unlinked = nodes.filter((n) => !linkedIds.has(n.id))
  const positions = new Map<string, Point>()

  // A link counts for less the more tables refer to its target: a key to `accounts` says little
  // about what a table belongs with, and a key to `orders` from its line items says a lot.
  const referrers = new Map<string, number>()
  for (const l of real) referrers.set(l.target, (referrers.get(l.target) ?? 0) + 1)
  const weighed = real.map((l) => ({
    a: l.source,
    b: l.target,
    weight: 1 / Math.sqrt(referrers.get(l.target) ?? 1)
  }))

  const ids = linked.map((n) => n.id)
  const groups = linked.length > GROUP_FROM ? communities(ids, weighed) : [ids]
  const groupOf = new Map<string, number>()
  groups.forEach((group, i) => group.forEach((id) => groupOf.set(id, i)))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const blocks = groups
    .filter((group) => group.length > 0)
    .map((group) => {
      const boxes = group.flatMap((id) => byId.get(id) ?? [])
      const inside = real.filter(
        (l) => groupOf.get(l.source) === groupOf.get(l.target) && group.includes(l.source)
      )
      return blockOf(layoutLinked(boxes, inside, aspect), boxes)
    })
  const between = blocks.map(() => blocks.map(() => 0))
  for (const l of weighed) {
    const a = groupOf.get(l.a)
    const b = groupOf.get(l.b)
    if (a === undefined || b === undefined || a === b) continue
    between[a][b] += l.weight
    between[b][a] += l.weight
  }
  const origins = arrange(blocks, between, aspect)
  let right = 0
  let bottom = 0
  blocks.forEach((block, i) => {
    for (const [id, p] of block.at) {
      positions.set(id, { x: Math.round(origins[i].x + p.x), y: Math.round(origins[i].y + p.y) })
    }
    right = Math.max(right, origins[i].x + block.width)
    bottom = Math.max(bottom, origins[i].y + block.height)
  })

  if (unlinked.length === 0) return positions
  const columnWidth = Math.max(...unlinked.map((n) => n.width)) + NODE_GAP
  const perRow =
    blocks.length > 0
      ? Math.max(1, Math.floor((right + NODE_GAP) / columnWidth))
      : Math.ceil(Math.sqrt(unlinked.length * aspect))
  let y = blocks.length > 0 ? Math.round(bottom) + GROUP_GAP : 0
  for (let i = 0; i < unlinked.length; i += perRow) {
    const row = unlinked.slice(i, i + perRow)
    row.forEach((n, j) => positions.set(n.id, { x: j * columnWidth, y }))
    y += Math.max(...row.map((n) => n.height)) + NODE_GAP
  }
  return positions
}

// Splits the tables into groups whose links are mostly within the group, by the Louvain method:
// each table moves to the neighbouring group that most raises the modularity (the weight of links
// inside groups, less what chance would put there), until none moves; then the groups are taken as
// single nodes and it starts again, until nothing merges. Tables are visited in the order given
// and a tie keeps the table where it is, so the same tables always give the same groups. A group
// lists its tables in the order given, and the groups are in the order of their first tables.
export function communities(
  ids: string[],
  edges: { a: string; b: string; weight: number }[],
  resolution = 1
): string[][] {
  const index = new Map(ids.map((id, i) => [id, i]))
  let members = ids.map((_, i) => [i])
  // Each node's links, by the other node. A node's link to itself (a merged group's inner links)
  // holds twice their weight, so a row's sum is the node's degree.
  let rows = ids.map(() => new Map<number, number>())
  let total = 0
  for (const e of edges) {
    const a = index.get(e.a)
    const b = index.get(e.b)
    if (a === undefined || b === undefined || a === b) continue
    rows[a].set(b, (rows[a].get(b) ?? 0) + e.weight)
    rows[b].set(a, (rows[b].get(a) ?? 0) + e.weight)
    total += 2 * e.weight
  }
  while (total > 0) {
    const degree = rows.map((row) => [...row.values()].reduce((sum, w) => sum + w, 0))
    const group = rows.map((_, i) => i)
    const groupDegree = [...degree]
    let merged = false
    for (let moved = true; moved;) {
      moved = false
      for (let i = 0; i < rows.length; i++) {
        const own = group[i]
        const towards = new Map<number, number>()
        for (const [j, w] of rows[i]) {
          if (j !== i) towards.set(group[j], (towards.get(group[j]) ?? 0) + w)
        }
        groupDegree[own] -= degree[i]
        const gain = (g: number): number =>
          (towards.get(g) ?? 0) - (resolution * groupDegree[g] * degree[i]) / total
        let best = own
        for (const g of towards.keys()) if (gain(g) > gain(best) + 1e-9) best = g
        groupDegree[best] += degree[i]
        if (best !== own) {
          group[i] = best
          moved = true
          merged = true
        }
      }
    }
    if (!merged) break
    const kept = [...new Set(group)]
    const place = new Map(kept.map((g, k) => [g, k]))
    const nextMembers = kept.map((): number[] => [])
    const nextRows = kept.map(() => new Map<number, number>())
    rows.forEach((row, i) => {
      const g = place.get(group[i]) ?? 0
      nextMembers[g].push(...members[i])
      for (const [j, w] of row) {
        const h = place.get(group[j]) ?? 0
        nextRows[g].set(h, (nextRows[g].get(h) ?? 0) + w)
      }
    })
    members = nextMembers
    rows = nextRows
  }
  return members
    .map((group) => group.sort((a, b) => a - b))
    .sort((a, b) => a[0] - b[0])
    .map((group) => group.map((i) => ids[i]))
}

type Rect = Point & Size

// Packs the blocks without overlap, GROUP_GAP apart, and returns their top-left corners. The
// block most tied to the others goes first; then, each time, the block most tied to those placed
// goes beside one of them (on any side, lined up with its top, middle or bottom), wherever it is
// nearest the blocks it shares links with while growing the drawing least beyond `aspect`.
// `between[a][b]` is how strongly blocks a and b are tied.
function arrange(blocks: Size[], between: number[][], aspect: number): Point[] {
  // How much keeping the drawing small counts against keeping tied blocks near. No one weight
  // suits every schema, so a few are tried and the most compact drawing kept.
  let best: Point[] = []
  let least = Infinity
  for (const tight of [1, 2, 4, 8, 16]) {
    const points = arrangeWith(blocks, between, aspect, tight)
    const width =
      Math.max(...points.map((p, i) => p.x + blocks[i].width)) - Math.min(...points.map((p) => p.x))
    const height =
      Math.max(...points.map((p, i) => p.y + blocks[i].height)) -
      Math.min(...points.map((p) => p.y))
    const size = Math.max(width / aspect, height)
    if (size < least - 1e-9) {
      best = points
      least = size
    }
  }
  return best
}

function arrangeWith(blocks: Size[], between: number[][], aspect: number, tight: number): Point[] {
  const placed = new Map<number, Rect>()
  const tie = (i: number): number => between[i].reduce((sum, w) => sum + w, 0)
  const area = (i: number): number => blocks[i].width * blocks[i].height
  const extent = (rects: Rect[]): number => {
    if (rects.length === 0) return 0
    const left = Math.min(...rects.map((r) => r.x))
    const top = Math.min(...rects.map((r) => r.y))
    const width = Math.max(...rects.map((r) => r.x + r.width)) - left
    const height = Math.max(...rects.map((r) => r.y + r.height)) - top
    return Math.max(width / aspect, height)
  }
  const centre = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
  const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

  while (placed.size < blocks.length) {
    const rest = blocks.map((_, i) => i).filter((i) => !placed.has(i))
    const tied = (i: number): number =>
      placed.size === 0 ? tie(i) : [...placed.keys()].reduce((sum, j) => sum + between[i][j], 0)
    const next = rest.reduce((best, i) =>
      tied(i) > tied(best) + 1e-9 ||
      (Math.abs(tied(i) - tied(best)) <= 1e-9 && area(i) > area(best))
        ? i
        : best
    )
    const { width, height } = blocks[next]
    if (placed.size === 0) {
      placed.set(next, { x: 0, y: 0, width, height })
      continue
    }
    const rects = [...placed.values()]
    const before = extent(rects)
    const middle = centre({
      x: Math.min(...rects.map((r) => r.x)),
      y: Math.min(...rects.map((r) => r.y)),
      width: Math.max(...rects.map((r) => r.x + r.width)) - Math.min(...rects.map((r) => r.x)),
      height: Math.max(...rects.map((r) => r.y + r.height)) - Math.min(...rects.map((r) => r.y))
    })
    const pull = tied(next)
    let best: Rect | null = null
    let bestCost = Infinity
    for (const p of rects) {
      const ys = [p.y, p.y + (p.height - height) / 2, p.y + p.height - height]
      const xs = [p.x, p.x + (p.width - width) / 2, p.x + p.width - width]
      const spots: Point[] = [
        ...ys.map((y) => ({ x: p.x + p.width + GROUP_GAP, y })),
        ...ys.map((y) => ({ x: p.x - GROUP_GAP - width, y })),
        ...xs.map((x) => ({ x, y: p.y + p.height + GROUP_GAP })),
        ...xs.map((x) => ({ x, y: p.y - GROUP_GAP - height }))
      ]
      for (const spot of spots) {
        const rect = { ...spot, width, height }
        const clear = rects.every(
          (r) =>
            rect.x >= r.x + r.width + GROUP_GAP - 1 ||
            r.x >= rect.x + width + GROUP_GAP - 1 ||
            rect.y >= r.y + r.height + GROUP_GAP - 1 ||
            r.y >= rect.y + height + GROUP_GAP - 1
        )
        if (!clear) continue
        let near = 0
        if (pull > 0) {
          for (const [j, r] of placed) {
            near += (between[next][j] / pull) * apart(centre(rect), centre(r))
          }
        }
        const cost =
          tight * (extent([...rects, rect]) - before) + near + 0.15 * apart(centre(rect), middle)
        if (cost < bestCost - 1e-9) {
          best = rect
          bestCost = cost
        }
      }
    }
    // There is always room beside the rightmost block.
    placed.set(
      next,
      best ?? { x: Math.max(...rects.map((r) => r.x + r.width)) + GROUP_GAP, y: 0, width, height }
    )
  }
  const left = Math.min(...[...placed.values()].map((r) => r.x))
  const top = Math.min(...[...placed.values()].map((r) => r.y))
  return blocks.map((_, i) => {
    const r = placed.get(i) ?? { x: 0, y: 0 }
    return { x: r.x - left, y: r.y - top }
  })
}

// A table with its centre as dagre placed it.
type Ranked = { box: Box; x: number; y: number }

// dagre lays linked tables out in ranks, left to right, a table left of the tables referring
// to it. Many tables referring to one make one rank, a column too tall to read once the diagram
// is zoomed out to fit the tab; so a rank taller than the drawing should be (for its tables'
// total area at `aspect`) is wrapped into balanced columns side by side, in dagre's order, and the
// ranks to its right move over. Other ranks stay as dagre put them.
function layoutLinked(boxes: Box[], links: Ends[], aspect: number): Map<string, Point> {
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'LR', nodesep: NODE_GAP, ranksep: RANK_GAP, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const n of boxes) g.setNode(n.id, { width: n.width, height: n.height })
  for (const l of links) if (l.source !== l.target) g.setEdge(l.target, l.source)
  dagre.layout(g)

  // A rank's tables share a centre line.
  const byRank = Map.groupBy(
    boxes.map((box): Ranked => ({ box, ...g.node(box.id) })),
    (r) => Math.round(r.x)
  )
  const ranks = [...byRank.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, rank]) => rank.sort((a, b) => a.y - b.y))
  const stacked = (rank: Ranked[]): number =>
    rank.reduce((sum, r) => sum + r.box.height, 0) + NODE_GAP * (rank.length - 1)
  const area = boxes.reduce((sum, n) => sum + (n.width + NODE_GAP) * (n.height + NODE_GAP), 0)
  const maxHeight = Math.max(Math.sqrt(area / aspect), ...boxes.map((n) => n.height))

  const positions = new Map<string, Point>()
  let shift = 0
  for (const rank of ranks) {
    const width = Math.max(...rank.map((r) => r.box.width))
    const height = stacked(rank)
    if (height <= maxHeight) {
      for (const { box, x, y } of rank) {
        positions.set(box.id, {
          x: Math.round(x - box.width / 2 + shift),
          y: Math.round(y - box.height / 2)
        })
      }
      continue
    }
    // As many columns as it takes, each started once the last is about its share of the height.
    const count = Math.ceil(height / maxHeight)
    const share = height / count
    const columns: Ranked[][] = []
    let used = Infinity
    for (const r of rank) {
      if (columns.length < count && used + NODE_GAP + r.box.height / 2 > share) {
        columns.push([r])
        used = r.box.height
      } else {
        columns[columns.length - 1].push(r)
        used += NODE_GAP + r.box.height
      }
    }
    const first = rank[0]
    const last = rank[rank.length - 1]
    const middle = (first.y - first.box.height / 2 + last.y + last.box.height / 2) / 2
    const left = first.x - width / 2 + shift
    let x = left
    for (const column of columns) {
      const columnWidth = Math.max(...column.map((r) => r.box.width))
      let y = middle - stacked(column) / 2
      for (const { box } of column) {
        positions.set(box.id, {
          x: Math.round(x + (columnWidth - box.width) / 2),
          y: Math.round(y)
        })
        y += box.height + NODE_GAP
      }
      x += columnWidth + NODE_GAP
    }
    shift += x - NODE_GAP - left - width
  }
  return positions
}

export interface Viewport extends Point {
  zoom: number
}

// Below this zoom a table's text is too small to read, so a table shows only its name, as large
// as fits its box (see `titleSize`).
export const FAR_ZOOM = 0.55
// The zoom a diagram too big to fit opens at, on its own table.
const START_ZOOM = 0.8
// The furthest out a diagram opens to show all of itself.
const MIN_FIT = 0.2
// Space around a fitted diagram, in screen pixels.
export const FIT_MARGIN = 24

// The box around all the tables.
export function boundsOf(boxes: (Point & Size)[]): {
  left: number
  top: number
  right: number
  bottom: number
} {
  return {
    left: Math.min(...boxes.map((b) => b.x)),
    top: Math.min(...boxes.map((b) => b.y)),
    right: Math.max(...boxes.map((b) => b.x + b.width)),
    bottom: Math.max(...boxes.map((b) => b.y + b.height))
  }
}

// Where a diagram opens (the pan in screen pixels, and the zoom) in a pane of `pane`'s size: all of
// it, centred, never over 100%, if that leaves it readable. If it doesn't, what the diagram is for
// decides: one of a table and its neighbours ('read') opens at START_ZOOM centred on its own table
// (top-aligned if that is taller than the pane), and one of a whole schema ('overview') still
// shows all of itself, as names, unless that would take a zoom below MIN_FIT.
export function initialViewport(
  boxes: (Point & Size & { id: string })[],
  ownId: string,
  pane: Size,
  prefer: 'read' | 'overview'
): Viewport {
  const { left, top, right, bottom } = boundsOf(boxes)
  const width = right - left
  const height = bottom - top
  const fit = Math.min(
    1,
    (pane.width - FIT_MARGIN * 2) / width,
    (pane.height - FIT_MARGIN * 2) / height
  )
  if (fit >= FAR_ZOOM || (prefer === 'overview' && fit >= MIN_FIT)) {
    return {
      x: Math.round((pane.width - width * fit) / 2 - left * fit),
      y: Math.round((pane.height - height * fit) / 2 - top * fit),
      zoom: fit
    }
  }
  const own = boxes.find((b) => b.id === ownId) ?? boxes[0]
  const zoom = START_ZOOM
  const tall = own.height * zoom > pane.height - FIT_MARGIN * 2
  return {
    x: Math.round(pane.width / 2 - (own.x + own.width / 2) * zoom),
    y: Math.round(
      tall ? FIT_MARGIN - own.y * zoom : pane.height / 2 - (own.y + own.height / 2) * zoom
    ),
    zoom
  }
}

// A table's name as written across its box when the diagram is zoomed too far out to read
// anything smaller: on up to three lines, broken after underscores wherever that lets it be
// largest, and the size in pixels that fits. (An average character of the bold text is taken as
// 0.62 of its size wide, a line as 1.15 of it high.)
export function titleLines(name: string, size: Size): { lines: string[]; size: number } {
  const words = name.split(/(?<=_)(?=.)/)
  const fits = (lines: string[]): number =>
    Math.min(
      (size.width - 20) / (Math.max(...lines.map((l) => l.length)) * 0.62),
      (size.height - 12) / (lines.length * 1.15)
    )
  let best = [name]
  const join = (from: number, to: number): string => words.slice(from, to).join('')
  for (let i = 1; i < words.length; i++) {
    const two = [join(0, i), join(i, words.length)]
    if (fits(two) > fits(best)) best = two
    for (let j = i + 1; j < words.length; j++) {
      const three = [join(0, i), join(i, j), join(j, words.length)]
      if (fits(three) > fits(best)) best = three
    }
  }
  return { lines: best, size: Math.floor(Math.max(8, Math.min(96, fits(best)))) }
}

// A table that more tables than this refer to is a hub (accounts, users): in a diagram of many
// tables its lines are drawn fainter, so those that say more can be followed.
export const HUB_FROM = 5

export type Side = 'left' | 'right'

// Which sides of the two tables a link leaves and enters: facing each other when one is wholly to
// the side of the other, or else (one above the other, or a table referring to itself) both on the
// right, so the line loops out and back.
export function linkSides(
  source: Point & { width: number },
  target: Point & { width: number },
  self: boolean
): { source: Side; target: Side } {
  if (!self && source.x + source.width < target.x) return { source: 'right', target: 'left' }
  if (!self && target.x + target.width < source.x) return { source: 'left', target: 'right' }
  return { source: 'right', target: 'right' }
}

// How far down a table's box a line attaches: the middle of the column's row, or of the header
// for a column that isn't among those shown (null, or one that couldn't be read).
export function anchorY(columns: { name: string }[], column: string | null): number {
  const row = column === null ? -1 : columns.findIndex((c) => c.name === column)
  if (row < 0) return BORDER + HEADER_HEIGHT / 2
  return BORDER + HEADER_HEIGHT + BODY_PADDING + row * ROW_HEIGHT + ROW_HEIGHT / 2
}

// How far a line runs straight out of a table before it turns, which is where its end mark goes.
const STUB = 16
// How far a line routed around a table keeps from it, and how near a direct one may pass.
const CLEAR = 12
const NEAR = 4
// The most tables one route is worked out around: those nearest the line.
const MAX_WALLS = 48
// The radius of a routed line's corners.
const CORNER = 20

const n = (value: number): string => String(Math.round(value * 10) / 10)

interface Curve {
  start: Point
  c1: Point
  c2: Point
  end: Point
}

// The curve between the ends of a line's two stubs.
function curveBetween(from: Point, fromSide: Side, to: Point, toSide: Side): Curve {
  const a = fromSide === 'right' ? 1 : -1
  const b = toSide === 'right' ? 1 : -1
  const ax = from.x + a * STUB
  const bx = to.x + b * STUB
  // Lines that leave and enter on the same side loop out further the further apart their ends.
  const reach =
    fromSide === toSide
      ? Math.max(32, Math.min(120, Math.abs(to.y - from.y) / 2))
      : Math.max(24, Math.abs(bx - ax) / 2)
  return {
    start: { x: ax, y: from.y },
    c1: { x: ax + a * reach, y: from.y },
    c2: { x: bx + b * reach, y: to.y },
    end: { x: bx, y: to.y }
  }
}

// A line's end marks, as path segments: a crow's foot (many) at `from`, a bar (one) at `to`.
function endMarks(from: Point, fromSide: Side, to: Point, toSide: Side): string {
  const a = fromSide === 'right' ? 1 : -1
  const b = toSide === 'right' ? 1 : -1
  const foot = from.x + a * 12
  const many = `M${n(foot)} ${n(from.y)}L${n(from.x)} ${n(from.y - 6)}M${n(foot)} ${n(from.y)}L${n(from.x)} ${n(from.y + 6)}`
  const bar = to.x + b * 7
  return `${many}M${n(bar)} ${n(to.y - 6)}V${n(to.y + 6)}`
}

// A foreign key's line as an SVG path, from `from` (on the `fromSide` edge of the table that has
// the key) to `to` (on the table it refers to): straight out of each table, and a curve between.
// Its ends are drawn in the same path: a crow's foot (many) at `from`, a bar (one) at `to`.
export function linkPath(from: Point, fromSide: Side, to: Point, toSide: Side): string {
  const { start, c1, c2, end } = curveBetween(from, fromSide, to, toSide)
  const line = `M${n(from.x)} ${n(from.y)}H${n(start.x)}C${n(c1.x)} ${n(c1.y)} ${n(c2.x)} ${n(c2.y)} ${n(end.x)} ${n(end.y)}H${n(to.x)}`
  return line + endMarks(from, fromSide, to, toSide)
}

// Points along a curve, close enough together to stand for it.
function alongCurve({ start, c1, c2, end }: Curve): Point[] {
  const points: Point[] = []
  const steps = 24
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    points.push({
      x: u * u * u * start.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * end.x,
      y: u * u * u * start.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * end.y
    })
  }
  return points
}

function lengthOf(points: Point[]): number {
  let length = 0
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return length
}

const grown = (r: Rect, pad: number): Rect => ({
  x: r.x - pad,
  y: r.y - pad,
  width: r.width + pad * 2,
  height: r.height + pad * 2
})

// Whether a point is inside a box, not on its edge.
function holds(r: Rect, p: Point): boolean {
  return (
    p.x > r.x + 0.01 &&
    p.x < r.x + r.width - 0.01 &&
    p.y > r.y + 0.01 &&
    p.y < r.y + r.height - 0.01
  )
}

// Whether the straight line from p to q passes through the inside of a box. Running along its edge
// doesn't count.
function crosses(p: Point, q: Point, r: Rect): boolean {
  let t0 = 0
  let t1 = 1
  const clip = (from: number, by: number, low: number, high: number): boolean => {
    if (Math.abs(by) < 1e-9) return from > low && from < high
    const a = (low - from) / by
    const b = (high - from) / by
    t0 = Math.max(t0, Math.min(a, b))
    t1 = Math.min(t1, Math.max(a, b))
    return t1 - t0 > 1e-9
  }
  return (
    clip(p.x, q.x - p.x, r.x + 0.01, r.x + r.width - 0.01) &&
    clip(p.y, q.y - p.y, r.y + 0.01, r.y + r.height - 0.01)
  )
}

// Whether a line through these points passes clear of every box. A box an end is already inside
// can't be avoided, so it doesn't count.
function isClear(points: Point[], boxes: Rect[]): boolean {
  const first = points[0]
  const last = points[points.length - 1]
  const walls = boxes.filter((r) => !holds(r, first) && !holds(r, last))
  for (let i = 1; i < points.length; i++) {
    if (walls.some((r) => crosses(points[i - 1], points[i], r))) return false
  }
  return true
}

// The shortest way from a to b that passes through no box, as the points it turns at (a and b
// included), or null if there is none. It turns only at the boxes' corners, as a shortest way
// around boxes always does, and is searched for with A*, working out which corners can see each
// other only as the search needs to know.
function wayAround(a: Point, b: Point, boxes: Rect[]): Point[] | null {
  const gap = (p: Point, q: Point): number => Math.hypot(p.x - q.x, p.y - q.y)
  const nodes: Point[] = [a, b]
  for (const r of boxes) {
    for (const corner of [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x, y: r.y + r.height },
      { x: r.x + r.width, y: r.y + r.height }
    ]) {
      if (!boxes.some((other) => other !== r && holds(other, corner))) nodes.push(corner)
    }
  }
  const cost = nodes.map(() => Infinity)
  const via = nodes.map(() => -1)
  const done = nodes.map(() => false)
  cost[0] = 0
  for (;;) {
    let current = -1
    let least = Infinity
    for (let i = 0; i < nodes.length; i++) {
      if (done[i] || cost[i] === Infinity) continue
      const guess = cost[i] + gap(nodes[i], b)
      if (guess < least) {
        least = guess
        current = i
      }
    }
    if (current === -1) return null
    if (current === 1) break
    done[current] = true
    for (let j = 1; j < nodes.length; j++) {
      if (done[j]) continue
      const through = cost[current] + gap(nodes[current], nodes[j])
      if (through >= cost[j] || through + gap(nodes[j], b) >= cost[1]) continue
      if (boxes.some((r) => crosses(nodes[current], nodes[j], r))) continue
      cost[j] = through
      via[j] = current
    }
  }
  const way: Point[] = []
  for (let i = 1; i !== -1; i = via[i]) way.unshift(nodes[i])
  return way
}

// How far a point is from the straight line between a and b.
function offLine(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const span = dx * dx + dy * dy
  const t = span === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / span))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

// What a line from a to b is routed around: the tables nearest it, each with CLEAR of room
// around it, or less where an end is already nearer than that.
function wallsFor(a: Point, b: Point, boxes: Rect[]): Rect[] {
  const walls: Rect[] = []
  for (const r of boxes) {
    const wall = [CLEAR, NEAR, 0]
      .map((pad) => grown(r, pad))
      .find((w) => !holds(w, a) && !holds(w, b))
    if (wall) walls.push(wall)
  }
  const centre = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
  return walls
    .map((wall) => ({ wall, far: offLine(centre(wall), a, b) }))
    .sort((p, q) => p.far - q.far)
    .slice(0, MAX_WALLS)
    .map((w) => w.wall)
}

// A path through the points, in straight lines with rounded corners.
function roundedPath(points: Point[]): string {
  const kept = points.filter(
    (p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 0.5
  )
  let d = `M${n(kept[0].x)} ${n(kept[0].y)}`
  for (let i = 1; i < kept.length - 1; i++) {
    const [before, corner, after] = [kept[i - 1], kept[i], kept[i + 1]]
    const into = Math.hypot(corner.x - before.x, corner.y - before.y)
    const out = Math.hypot(after.x - corner.x, after.y - corner.y)
    const radius = Math.min(CORNER, into / 2, out / 2)
    const p = {
      x: corner.x - ((corner.x - before.x) / into) * radius,
      y: corner.y - ((corner.y - before.y) / into) * radius
    }
    const q = {
      x: corner.x + ((after.x - corner.x) / out) * radius,
      y: corner.y + ((after.y - corner.y) / out) * radius
    }
    d += `L${n(p.x)} ${n(p.y)}Q${n(corner.x)} ${n(corner.y)} ${n(q.x)} ${n(q.y)}`
  }
  const last = kept[kept.length - 1]
  return `${d}L${n(last.x)} ${n(last.y)}`
}

const SIDES: Side[] = ['right', 'left']

// A foreign key's line as an SVG path, from the table that has the key (`source`, `sourceY` down
// it: see `anchorY`) to the one it refers to. It is `linkPath`'s curve between the sides
// `linkSides` picks whenever that passes clear of every table in `boxes` (all of them, these two
// included). When it doesn't, the line goes around the tables instead: of the four pairs of sides
// it could leave and enter by, the pair with the shortest clear way, a curve if one is clear and
// otherwise straight lines turning at the corners of the tables in the way.
export function routeLink(
  source: Rect,
  sourceY: number,
  target: Rect,
  targetY: number,
  self: boolean,
  boxes: Rect[]
): string {
  const ends = (sides: { source: Side; target: Side }): { from: Point; to: Point } => ({
    from: { x: source.x + (sides.source === 'right' ? source.width : 0), y: source.y + sourceY },
    to: { x: target.x + (sides.target === 'right' ? target.width : 0), y: target.y + targetY }
  })
  const first = linkSides(source, target, self)
  const direct = (sides: { source: Side; target: Side }): string => {
    const { from, to } = ends(sides)
    return linkPath(from, sides.source, to, sides.target)
  }
  if (self) return direct(first)
  const near = boxes.map((r) => grown(r, NEAR))
  let best: { path: string; length: number } | null = null
  const pairs = [first, ...SIDES.flatMap((s) => SIDES.map((t) => ({ source: s, target: t })))]
  for (const [i, sides] of pairs.entries()) {
    if (i > 0 && sides.source === first.source && sides.target === first.target) continue
    const { from, to } = ends(sides)
    const curve = curveBetween(from, sides.source, to, sides.target)
    const points = alongCurve(curve)
    let option: { path: string; length: number } | null = null
    if (isClear(points, near)) {
      if (i === 0) return direct(first)
      option = { path: direct(sides), length: lengthOf(points) }
    } else {
      const way = wayAround(curve.start, curve.end, wallsFor(curve.start, curve.end, boxes))
      if (way) {
        option = {
          path: roundedPath([from, ...way, to]) + endMarks(from, sides.source, to, sides.target),
          length: lengthOf(way)
        }
      }
    }
    if (option && (!best || option.length < best.length - 1e-6)) best = option
  }
  return best?.path ?? direct(first)
}

// What a table's column refers to, if it is in a foreign key: e.g. `accounts.id`, or for a key of
// several columns, each of them. Shown on the column's row.
export function referencesOf(table: TableRef, keys: ForeignKeyInfo[]): Map<string, string[]> {
  const refs = new Map<string, string[]>()
  for (const key of keys) {
    if (!same(key.table, table)) continue
    const name = key.references.schema
      ? `${key.references.schema}.${key.references.name}`
      : key.references.name
    key.columns.forEach((column, i) => {
      const target = `${name}.${key.referencedColumns[i] ?? '?'}`
      refs.set(column, [...(refs.get(column) ?? []), target])
    })
  }
  return refs
}
