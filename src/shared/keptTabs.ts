// A window's open tabs as Susun keeps them for a connection, so that they come back the next time
// it is connected to (src/main/kept.ts stores them, store/kept.ts in the renderer makes them and
// opens them again). What a tab read from the database is never kept: not a result, a row or a
// count. Pure, so both sides use it and it is unit-tested.
import { SERVER_VIEWS, type ServerView } from './server'
import { FILTER_OPERATORS, type Filter, type Order } from './sql'
import type { TableRef } from './types'

interface Kept {
  // It is the tab showing in its pane.
  showing?: true
}

export interface KeptQuery extends Kept {
  type: 'query'
  title: string
  // Left out while the tab is as its file is, which is then read again (`withFiles`).
  sql?: string
  // What it was opened with from elsewhere (see QueryTabState).
  initialSql?: string
  editorFraction: number
  // The .sql file it is on. `savedSql` is what the file held when last read or written, kept with a
  // tab that has changes of its own, to tell whether the file has changed since too.
  file?: { path: string; savedSql?: string }
}

export interface KeptTable extends Kept {
  type: 'table'
  table: TableRef
  view: 'data' | 'structure'
  order?: Order
  filter?: Filter
  isView?: true
}

export interface KeptDiagram extends Kept {
  type: 'diagram'
  table: TableRef
  scope: 'related' | 'all'
  positions?: Record<string, { x: number; y: number }>
}

export interface KeptServer extends Kept {
  type: 'server'
  view: ServerView
}

export type KeptTab = KeptQuery | KeptTable | KeptDiagram | KeptServer

export interface KeptPane {
  type: 'pane'
  // In tab bar order; at least one.
  tabs: KeptTab[]
  focused?: true
}

export interface KeptSplit {
  type: 'split'
  direction: 'row' | 'column'
  // At least two, none of them a split of the same direction.
  children: KeptLayout[]
  sizes: number[]
}

// How the tab area is split into panes, and each pane's tabs.
export type KeptLayout = KeptPane | KeptSplit

export function keptPanes(layout: KeptLayout): KeptPane[] {
  return layout.type === 'pane' ? [layout] : layout.children.flatMap(keptPanes)
}

export function keptTabsOf(layout: KeptLayout): KeptTab[] {
  return keptPanes(layout).flatMap((p) => p.tabs)
}

// The layout without the panes that have no tabs, their space given to the others in their split;
// null if none has any. A split left with one child is that child, and one left inside a split of
// the same direction is merged into it.
export function tidy(layout: KeptLayout): KeptLayout | null {
  if (layout.type === 'pane') return layout.tabs.length > 0 ? layout : null
  const children: KeptLayout[] = []
  const sizes: number[] = []
  layout.children.forEach((child, i) => {
    const next = tidy(child)
    if (!next) return
    if (next.type === 'split' && next.direction === layout.direction) {
      children.push(...next.children)
      sizes.push(...next.sizes.map((s) => s * layout.sizes[i]))
    } else {
      children.push(next)
      sizes.push(layout.sizes[i])
    }
  })
  if (children.length < 2) return children[0] ?? null
  const total = sizes.reduce((a, b) => a + b, 0)
  return { ...layout, children, sizes: sizes.map((s) => s / total) }
}

// The layout with each tab as `change` makes it, or without it where that gives null.
function mapTabs(layout: KeptLayout, change: (tab: KeptTab) => KeptTab | null): KeptLayout | null {
  const map = (node: KeptLayout): KeptLayout =>
    node.type === 'pane'
      ? { ...node, tabs: node.tabs.map(change).filter((t) => t !== null) }
      : { ...node, children: node.children.map(map) }
  return tidy(map(layout))
}

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

function tableRef(value: unknown): TableRef | null {
  if (!isObject(value) || !isText(value.name)) return null
  return { ...(isText(value.schema) && { schema: value.schema }), name: value.name }
}

function readOrder(value: unknown): Order | undefined {
  if (!isObject(value) || !isText(value.column)) return undefined
  const { column, direction } = value
  return direction === 'asc' || direction === 'desc' ? { column, direction } : undefined
}

function readFilter(value: unknown): Filter | undefined {
  if (!isObject(value) || !isText(value.column) || !isText(value.value)) return undefined
  const operator = FILTER_OPERATORS.find((o) => o === value.operator)
  return operator && { column: value.column, operator, value: value.value }
}

function readPositions(value: unknown): KeptDiagram['positions'] {
  if (!isObject(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, at]) =>
      isObject(at) && isNumber(at.x) && isNumber(at.y) ? [[key, { x: at.x, y: at.y }]] : []
    )
  )
}

function readTab(value: unknown): KeptTab | null {
  if (!isObject(value)) return null
  const showing = value.showing === true ? { showing: true as const } : {}
  switch (value.type) {
    case 'query': {
      const { title, sql, initialSql, editorFraction, file } = value
      const path = isObject(file) && isText(file.path) ? file.path : undefined
      const savedSql = isObject(file) && isText(file.savedSql) ? file.savedSql : undefined
      if (!isText(title) || (!isText(sql) && path === undefined)) return null
      return {
        type: 'query',
        title,
        ...(isText(sql) && { sql }),
        ...(isText(initialSql) && { initialSql }),
        editorFraction: isNumber(editorFraction) ? editorFraction : 0.4,
        ...(path !== undefined && {
          file: { path, ...(savedSql !== undefined && { savedSql }) }
        }),
        ...showing
      }
    }
    case 'table': {
      const table = tableRef(value.table)
      if (!table) return null
      const order = readOrder(value.order)
      const filter = readFilter(value.filter)
      return {
        type: 'table',
        table,
        view: value.view === 'structure' ? 'structure' : 'data',
        ...(order && { order }),
        ...(filter && { filter }),
        ...(value.isView === true && { isView: true as const }),
        ...showing
      }
    }
    case 'diagram': {
      const table = tableRef(value.table)
      if (!table) return null
      const positions = readPositions(value.positions)
      return {
        type: 'diagram',
        table,
        scope: value.scope === 'all' ? 'all' : 'related',
        ...(positions && { positions }),
        ...showing
      }
    }
    case 'server': {
      const view = SERVER_VIEWS.find((v) => v === value.view)
      return view ? { type: 'server', view, ...showing } : null
    }
    default:
      return null
  }
}

function readLayout(value: unknown): KeptLayout | null {
  if (!isObject(value)) return null
  if (value.type === 'pane') {
    if (!Array.isArray(value.tabs)) return null
    return {
      type: 'pane',
      tabs: value.tabs.map(readTab).filter((t) => t !== null),
      ...(value.focused === true && { focused: true as const })
    }
  }
  if (value.type !== 'split' || !Array.isArray(value.children)) return null
  const sizes = Array.isArray(value.sizes) ? (value.sizes as unknown[]) : []
  // A child that can't be read is an empty pane, which `tidy` takes out along with its size.
  const children = value.children.map(
    (child): KeptLayout => readLayout(child) ?? { type: 'pane', tabs: [] }
  )
  const sound = sizes.length === children.length && sizes.every((s) => isNumber(s) && s > 0)
  return {
    type: 'split',
    direction: value.direction === 'column' ? 'column' : 'row',
    children,
    sizes: sound ? (sizes as number[]) : children.map(() => 1 / children.length)
  }
}

// The tabs from their stored JSON, leaving out what this version can't read (a kind of tab from a
// newer one, say). Null if nothing is left.
export function parseKept(json: string): KeptLayout | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const layout = readLayout(value)
  return layout && tidy(layout)
}

// A new query tab's title: "Query" and the lowest number not used, as VS Code numbers its untitled
// files. With every query tab closed, the next is Query 1 again.
export function freeQueryTitle(used: ReadonlySet<string>): string {
  let n = 1
  while (used.has(`Query ${n}`)) n++
  return `Query ${n}`
}

// One window's tabs out of those several windows left behind, newest first: the newest as it was,
// with the query tabs of the others after its first pane's, so no SQL is left where the user won't
// see it. Their other tabs are only places in the database, and are left out.
export function mergeKept(layouts: KeptLayout[]): KeptLayout | null {
  const [newest, ...others] = layouts
  if (!newest) return null
  const open = keptTabsOf(newest).filter((t) => t.type === 'query')
  const titles = new Set(open.map((t) => t.title))
  // A file is open in one tab, unless another has changes of its own to it.
  const files = new Set(open.map((t) => t.file?.path))
  const more: KeptQuery[] = []
  for (const tab of others.flatMap(keptTabsOf)) {
    if (tab.type !== 'query') continue
    if (tab.sql === undefined ? files.has(tab.file?.path) : tab.sql.trim() === '') continue
    const title =
      /^Query \d+$/.test(tab.title) && titles.has(tab.title) ? freeQueryTitle(titles) : tab.title
    titles.add(title)
    files.add(tab.file?.path)
    const moved: KeptQuery = { ...tab, title }
    delete moved.showing
    more.push(moved)
  }
  if (more.length === 0) return newest
  const first = keptPanes(newest)[0]
  const add = (node: KeptLayout): KeptLayout =>
    node === first
      ? { ...first, tabs: [...first.tabs, ...more] }
      : node.type === 'split'
        ? { ...node, children: node.children.map(add) }
        : node
  return add(newest)
}

// The .sql files the tabs are on.
export function keptFiles(layout: KeptLayout): string[] {
  return keptTabsOf(layout).flatMap((t) => (t.type === 'query' && t.file ? [t.file.path] : []))
}

// The layout with each tab on a file as the file is now, each read by `read` (null if it can't be).
// A tab with no changes of its own has what the file has, and is left out if that can't be read. A
// tab with changes keeps them, and stays on the file only if the file is still as the tab knew it:
// otherwise saving would write over what someone else wrote, so the tab is on no file, under the
// same title, and Save asks where to.
export async function withFiles(
  layout: KeptLayout,
  read: (path: string) => Promise<string | null>
): Promise<KeptLayout | null> {
  const paths = [...new Set(keptFiles(layout))]
  const texts = new Map(
    await Promise.all(paths.map(async (path) => [path, await read(path)] as const))
  )
  return mapTabs(layout, (tab) => {
    if (tab.type !== 'query' || !tab.file) return tab
    const { path } = tab.file
    // Kept by 0.9.0 or older as the file's own text; `read` gives it as the editor has it.
    const savedSql = tab.file.savedSql?.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
    const text = texts.get(path) ?? null
    if (tab.sql === undefined) {
      return text === null ? null : { ...tab, sql: text, file: { path, savedSql: text } }
    }
    if (text !== null && (text === savedSql || text === tab.sql)) {
      return { ...tab, file: { path, savedSql: text } }
    }
    const loose: KeptQuery = { ...tab }
    delete loose.file
    delete loose.initialSql
    return loose
  })
}
