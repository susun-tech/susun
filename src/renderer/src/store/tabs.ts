import { create } from 'zustand'
import type { SqlFile } from '@shared/api'
import type { EditedTable } from '@shared/ddl'
import { freeQueryTitle } from '@shared/keptTabs'
import type { RowsDone } from '@shared/rowsDone'
import type { SchemaPreview } from '@shared/schemaDiff'
import type { ServerView } from '@shared/server'
import type { Statement } from '@shared/split'
import type { Filter, Order } from '@shared/sql'
import type { QueryResult, TableInfo, TableRef } from '@shared/types'
import {
  findPane,
  insertPane,
  newPane,
  paneOfTab,
  panesOf,
  removePane,
  resizeSplit,
  updatePane,
  type LayoutNode,
  type Pane,
  type Side
} from './panes'

// One statement of a run, with where it is in the editor and how it went. `cancelled` marks the
// error of a statement stopped by Cancel. `done` is what it did to its rows, where that is known:
// kept here so the SQL, which may be long, is read for it once.
export type StatementRun = Statement &
  ({ result: QueryResult; done?: RowsDone } | { error: string; cancelled?: boolean })

// The latest run of a query tab. It lives here rather than in the tab's component, which unmounts
// when another tab is activated in its pane, or the tab moves to another pane. `id` is new for each run.
export interface QueryRun {
  id: number
  state: 'running' | 'done' | 'failed' | 'cancelled'
  // How many statements the run has.
  total: number
  // Those that have run, in order. After a failure the last one has the error, and the statements
  // after it didn't run. Cancel stops the running statement (which then has an error) or, between
  // statements, the next one from starting.
  statements: StatementRun[]
  // Cancel has been asked for and the run hasn't stopped yet.
  cancelling?: boolean
  // Why asking to cancel failed, if it did.
  cancelError?: string
  // The tab's session is being opened, before the first statement runs.
  connecting?: boolean
  // Why the tab's session couldn't be opened, in which case no statement ran.
  connectError?: string
  // What the results pane shows, once chosen: a statement's rows (its index in `statements`) or
  // the list of statements.
  view?: number | 'statements'
}

// The row selected in a tab's grid, which the Row panel shows: as read, with a table tab's unsaved
// changes applied. It is kept here because the tab's grid unmounts with the tab.
export interface SelectedRow {
  // A table tab's row, by its id in the grid (a page reloads, so its rows are new arrays). A query
  // result's rows stay as they are in the store, so `values` itself finds the row.
  id?: string
  columns: string[]
  values: unknown[]
}

export interface QueryTabState {
  id: string
  type: 'query'
  title: string
  sql: string
  run?: QueryRun
  selectedRow?: SelectedRow
  // The tab's own database session (see `DbApi.openSession`), once its first run has opened it.
  sessionId?: string
  // The editor's share of the tab's height; the results get the rest.
  editorFraction: number
  // The SQL it was opened with from elsewhere (a history entry, a table's menu), if any: until it
  // changes, closing the tab loses nothing, so it isn't unsaved.
  initialSql?: string
  // The AI's tab (features/agent): its SQL is the AI's, so closing it loses nothing of the
  // user's, and its session is read-only.
  ai?: true
  // The .sql file the tab was opened from or last saved to, and the SQL as read or written then,
  // which tells whether the tab has unsaved changes. A tab on a file is titled with its name.
  file?: { path: string; savedSql: string }
}

export interface TableTabState {
  id: string
  type: 'table'
  title: string
  table: TableRef
  // What the tab shows: the table's rows, or its columns.
  view: TableView
  // Which page of rows (from 0), in what order and with what filter. Without an order the rows
  // are in primary key order, where there is one.
  page: number
  order?: Order
  filter?: Filter
  selectedRow?: SelectedRow
  // Changed cells not saved yet, by row (the row's key values as JSON). They outlast paging,
  // sorting and filtering, since a row is found by its primary key, not its place.
  edits?: Record<string, RowEdit>
  // Rows added and not saved yet, in the order they were. They show after every page's rows.
  added?: AddedRow[]
  // The changes are being saved, and can't change meanwhile.
  saving?: true
  // The table is a view, whose rows can only be read.
  isView?: true
  // The Structure view's changes not run yet: the table as edited (features/table/structure).
  design?: EditedTable
  // A table not made yet (New table): only its Structure view shows, and `design` is all of it.
  creating?: true
}

// A row's unsaved changes: its primary key as read, which the UPDATE finds it by, and the new values
// by column (a string as typed, or null for NULL). A row marked to be deleted keeps its new values,
// for if it is restored.
export interface RowEdit {
  key: { column: string; value: unknown }[]
  changes: Record<string, string | null>
  deleted?: true
}

// A row not in the database yet: its id in the grid, and the values given, by column. The other
// columns get their defaults.
export interface AddedRow {
  id: string
  values: Record<string, string | null>
}

export type TableView = 'data' | 'structure'

// What the table tab can change about itself.
export type TableTabChanges = Partial<
  Pick<
    TableTabState,
    'view' | 'page' | 'order' | 'filter' | 'edits' | 'added' | 'saving' | 'design'
  >
>

// An ER diagram: the tables around `table`, with their columns and the foreign keys between them.
export interface DiagramTabState {
  id: string
  type: 'diagram'
  title: string
  // The table it was opened on, which it is drawn around.
  table: TableRef
  scope: DiagramScope
  // Where the user has dragged tables to, by table key (`tableKey` in features/diagram/model.ts);
  // the others are where the layout puts them.
  positions?: Record<string, { x: number; y: number }>
  // The pan and zoom as the user left them. Until they move it, the diagram fits the tab.
  viewport?: { x: number; y: number; zoom: number }
  // Set on a preview: the diagram of what a change would do to the tables (see DiagramPreview).
  preview?: DiagramPreview
  // A diagram has no rows to select (declared so any tab's `selectedRow` can be read).
  selectedRow?: never
}

// Which side of a change a preview shows: the tables as they are, as the change would leave them,
// or both at once with what differs marked.
export type PreviewMode = 'before' | 'changes' | 'after'

// A preview of a change to the tables, drawn as a diagram: of a table's unsaved edits in the
// Structure view, or of a script tried in a transaction and rolled back. It is a picture of the
// moment it was asked for: neither the edits nor the database are followed afterwards.
export interface DiagramPreview {
  // The tab the change is from, whose next preview replaces this one.
  sourceId: string
  // What the change is, for the header: a table's name, or a query tab's title.
  of: string
  // How the change was worked out, in a sentence, for the header.
  how: string
  mode: PreviewMode
  data: SchemaPreview
  // When it was made, which tells one preview from the next from the same tab.
  made: number
}

// The tables a diagram shows: its table and those a foreign key links it to, or every table in its
// schema (on MySQL and SQLite, its database).
export type DiagramScope = 'related' | 'all'

export type DiagramTabChanges = Partial<
  Pick<DiagramTabState, 'scope' | 'positions' | 'viewport' | 'preview'>
>

// The Server tab (features/server): the server's processes, variables, status and accounts. A
// window has at most one.
export interface ServerTabState {
  id: string
  type: 'server'
  title: string
  view: ServerView
  // It has no rows to select (declared so any tab's `selectedRow` can be read).
  selectedRow?: never
}

export type Tab = QueryTabState | TableTabState | DiagramTabState | ServerTabState

export interface TabsState {
  tabs: Tab[]
  // How the tab area is split into panes, and each pane's tabs.
  root: LayoutNode
  // The pane that New query and the sidebar open tabs in, and whose active tab the sidebar
  // highlights. Clicking in a pane focuses it.
  focusedPaneId: string
  // The pane filling the tab area, the others hidden, if one is maximized. It is always the focused
  // pane: focusing another (or closing it, or splitting, which focuses the new pane) restores the
  // layout. Kept so by a subscriber.
  maximizedPaneId: string | null
  // The editor share a new query tab starts with: the last one set.
  editorFraction: number
  // In the given pane, or else the focused one, with the SQL if given.
  openQuery: (paneId?: string, sql?: string) => void
  // Puts the AI's SQL in its tab, titled “AI query”, and returns the tab's id: the one it has, if
  // that isn't running a query (left where it is, so the user's place isn't taken from them), or
  // else a new one in the focused pane.
  openAiQuery: (sql: string) => string
  // Opens a query tab on the file in the focused pane, or activates the tab already open on it.
  openFile: (file: SqlFile) => void
  // The tab has been saved to the file, with this SQL.
  setFile: (id: string, file: NonNullable<QueryTabState['file']>) => void
  // Activates the table's tab if it is open (the focused pane's, or else another pane's), showing
  // `view` if given.
  openTable: (table: TableRef & { type?: TableInfo['type'] }, view?: TableView) => void
  updateTable: (id: string, changes: TableTabChanges) => void
  // Activates the Server tab, opening it in the focused pane if it isn't open, on `view` if given.
  openServer: (view?: ServerView) => void
  setServerView: (id: string, view: ServerView) => void
  // Opens a tab for a new table, on its Structure view, starting from `design`.
  openNewTable: (design: EditedTable) => void
  // The tab's table was made, or renamed, as `table`: the tab is now on it, with no changes left.
  tableChanged: (id: string, table: TableRef) => void
  // Activates a diagram tab on the table if one is open (the focused pane's, or else another
  // pane's), or opens one in the focused pane.
  openDiagram: (table: TableRef) => void
  // Opens a preview drawn around `table`, in place of the one already open from the same tab.
  openPreview: (table: TableRef, preview: DiagramPreview) => void
  updateDiagram: (id: string, changes: DiagramTabChanges) => void
  // Activates the tab in its pane, and focuses the pane.
  activate: (tabId: string) => void
  focusPane: (paneId: string) => void
  // Closing a pane's last tab removes the pane, unless it is the only one.
  close: (tabId: string) => void
  // Opens a copy of the tab in a new pane on `side` of the tab's pane: a table tab on the same
  // table, or a new query tab with the same SQL (and, once it runs, its own session).
  split: (tabId: string, side: Side) => void
  // Moves the tab into a new pane on `side` of its pane, unless it is the pane's only tab.
  moveToNewPane: (tabId: string, side: Side) => void
  // Moves the tab into the pane at `index` among its tabs (in its own pane, a reorder), activating
  // it there and focusing the pane. A pane it leaves empty is removed.
  moveTab: (tabId: string, paneId: string, index: number) => void
  // Moves the tab into a new pane on `side` of the pane, focusing it; not a pane's only tab to a side
  // of its own pane. A pane it leaves empty is removed.
  moveTabToSide: (tabId: string, paneId: string, side: Side) => void
  resize: (splitId: string, sizes: number[]) => void
  // Maximizes the pane and focuses it, or restores the layout if it is maximized. Does nothing while
  // there is only one pane.
  toggleMaximize: (paneId: string) => void
  setSql: (id: string, sql: string) => void
  setEditorFraction: (id: string, fraction: number) => void
  // These do nothing if the tab has been closed.
  setRun: (id: string, run: QueryRun) => void
  setRunView: (id: string, view: NonNullable<QueryRun['view']>) => void
  setSession: (id: string, sessionId: string) => void
  selectRow: (id: string, row: SelectedRow | undefined) => void
  // Drops what the tabs read from the database, after a switch of account, since it was read as
  // the old one: each query tab's run with its results, and the row each tab has selected, which
  // the Row panel shows. Unsaved SQL and unsaved changes to a table stay, and so does a run that
  // goes on (`outlastsSwitch`). (A table tab's page is its component's, which follows the
  // session's `accountSwitches`.)
  forgetRows: (moved: string[]) => void
  reset: () => void
}

function clampEditorFraction(fraction: number): number {
  return Math.min(0.85, Math.max(0.15, fraction))
}

// The last part of a file's path, e.g. "orders.sql".
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

export function sameTable(a: TableRef, b: TableRef): boolean {
  return a.name === b.name && (a.schema ?? null) === (b.schema ?? null)
}

// The focused pane's active tab.
export function focusedTab(s: TabsState): Tab | undefined {
  const activeId = findPane(s.root, s.focusedPaneId)?.activeId
  return activeId ? s.tabs.find((t) => t.id === activeId) : undefined
}

// Whether the tab's run goes on after a switch of account, which moved the sessions `moved` to the
// new login: only the AI's, still going, whose session wasn't moved. That one reads as an account
// of the AI's own, which isn't the user's to switch. (One still opening its session has read
// nothing yet, and logs in as it should by now.)
export function outlastsSwitch(tab: QueryTabState, moved: string[]): boolean {
  if (!tab.ai || tab.run?.state !== 'running') return false
  return tab.sessionId === undefined || !moved.includes(tab.sessionId)
}

// The row the Row panel shows for the tab: none while a table tab shows its structure, where its
// rows aren't to be seen.
export function shownRow(tab: Tab | undefined): SelectedRow | undefined {
  if (!tab || tab.type === 'diagram' || tab.type === 'server') return undefined
  return tab.type === 'table' && tab.view !== 'data' ? undefined : tab.selectedRow
}

type Layout = Pick<TabsState, 'root' | 'focusedPaneId'>

function initial(): Pick<TabsState, 'tabs' | 'maximizedPaneId'> & Layout {
  const pane = newPane()
  return { tabs: [], root: pane, focusedPaneId: pane.id, maximizedPaneId: null }
}

// The pane to open a tab in: the given one, or else the focused one.
function targetPane(s: TabsState, paneId?: string): Pane {
  return findPane(s.root, paneId ?? s.focusedPaneId) ?? panesOf(s.root)[0]
}

// Adds the tab at the end of the pane's tabs and activates it, focusing the pane.
function addTab(s: TabsState, paneId: string, tabId: string): Layout {
  return {
    root: updatePane(s.root, paneId, (p) => ({
      ...p,
      tabIds: [...p.tabIds, tabId],
      activeId: tabId
    })),
    focusedPaneId: paneId
  }
}

// Takes the tab out of its pane; if it was active, the tab to its right (or else left) becomes
// active. A pane left empty is removed, unless it is the only one, and the focus moves to the
// pane before it (or else after).
function removeTab(s: TabsState, tabId: string): Layout {
  const pane = paneOfTab(s.root, tabId)
  if (!pane) return s
  const index = pane.tabIds.indexOf(tabId)
  const tabIds = pane.tabIds.filter((id) => id !== tabId)
  const activeId =
    pane.activeId === tabId ? (tabIds[index] ?? tabIds[index - 1] ?? null) : pane.activeId
  const root = updatePane(s.root, pane.id, (p) => ({ ...p, tabIds, activeId }))
  if (tabIds.length > 0 || root.type === 'pane') return { root, focusedPaneId: s.focusedPaneId }
  const order = panesOf(root)
  const at = order.findIndex((p) => p.id === pane.id)
  const focusedPaneId =
    s.focusedPaneId === pane.id ? (order[at - 1] ?? order[at + 1]).id : s.focusedPaneId
  return { root: removePane(root, pane.id), focusedPaneId }
}

function newQueryTab(s: TabsState, sql = '', editorFraction = s.editorFraction): QueryTabState {
  return {
    id: crypto.randomUUID(),
    type: 'query',
    title: freeQueryTitle(new Set(s.tabs.map((t) => t.title))),
    sql,
    editorFraction
  }
}

function updateTableTab(
  s: TabsState,
  id: string,
  update: (tab: TableTabState) => TableTabState
): Pick<TabsState, 'tabs'> {
  return { tabs: s.tabs.map((t) => (t.id === id && t.type === 'table' ? update(t) : t)) }
}

function updateDiagramTab(
  s: TabsState,
  id: string,
  update: (tab: DiagramTabState) => DiagramTabState
): Pick<TabsState, 'tabs'> {
  return { tabs: s.tabs.map((t) => (t.id === id && t.type === 'diagram' ? update(t) : t)) }
}

function updateQueryTab(
  s: TabsState,
  id: string,
  update: (tab: QueryTabState) => QueryTabState
): Pick<TabsState, 'tabs'> {
  return { tabs: s.tabs.map((t) => (t.id === id && t.type === 'query' ? update(t) : t)) }
}

export const useTabs = create<TabsState>()((set, get) => ({
  ...initial(),
  editorFraction: 0.4,

  openQuery: (paneId, sql) =>
    set((s) => {
      const tab = { ...newQueryTab(s, sql), ...(sql && { initialSql: sql }) }
      return {
        tabs: [...s.tabs, tab],
        ...addTab(s, targetPane(s, paneId).id, tab.id)
      }
    }),

  openAiQuery: (sql) => {
    const s = get()
    const existing = s.tabs.find(
      (t) => t.type === 'query' && t.ai && t.run?.state !== 'running' && paneOfTab(s.root, t.id)
    )
    if (existing) {
      set({
        tabs: s.tabs.map((t) =>
          t === existing ? { ...t, sql, run: undefined, selectedRow: undefined } : t
        )
      })
      return existing.id
    }
    const tab: QueryTabState = { ...newQueryTab(s, sql), title: 'AI query', ai: true }
    set({ tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) })
    return tab.id
  },

  openFile: (file) =>
    set((s) => {
      const existing = s.tabs.find((t) => t.type === 'query' && t.file?.path === file.path)
      const pane = existing && paneOfTab(s.root, existing.id)
      if (existing && pane) {
        return {
          root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: existing.id })),
          focusedPaneId: pane.id
        }
      }
      const tab: QueryTabState = {
        ...newQueryTab(s, file.sql),
        title: fileName(file.path),
        file: { path: file.path, savedSql: file.sql }
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  setFile: (id, file) =>
    set((s) => updateQueryTab(s, id, (t) => ({ ...t, file, title: fileName(file.path) }))),

  openTable: (table, view) =>
    set((s) => {
      const open = s.tabs.filter((t) => t.type === 'table' && sameTable(t.table, table))
      const focused = findPane(s.root, s.focusedPaneId)
      const existing = open.find((t) => focused?.tabIds.includes(t.id)) ?? open[0]
      const pane = existing && paneOfTab(s.root, existing.id)
      if (existing && pane) {
        return {
          ...(view && updateTableTab(s, existing.id, (t) => ({ ...t, view }))),
          root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: existing.id })),
          focusedPaneId: pane.id
        }
      }
      const tab: Tab = {
        id: crypto.randomUUID(),
        type: 'table',
        title: table.name,
        table: { schema: table.schema, name: table.name },
        view: view ?? 'data',
        page: 0,
        ...(table.type === 'view' && { isView: true })
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  openServer: (view) =>
    set((s) => {
      const existing = s.tabs.find((t) => t.type === 'server')
      const pane = existing && paneOfTab(s.root, existing.id)
      if (existing && pane) {
        return {
          tabs: view
            ? s.tabs.map((t) => (t.id === existing.id && t.type === 'server' ? { ...t, view } : t))
            : s.tabs,
          root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: existing.id })),
          focusedPaneId: pane.id
        }
      }
      const tab: Tab = {
        id: crypto.randomUUID(),
        type: 'server',
        title: 'Server',
        view: view ?? 'processes'
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  setServerView: (id, view) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && t.type === 'server' ? { ...t, view } : t))
    })),

  openNewTable: (design) =>
    set((s) => {
      const tab: Tab = {
        id: crypto.randomUUID(),
        type: 'table',
        title: 'New table',
        table: design.table,
        view: 'structure',
        page: 0,
        design,
        creating: true
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  tableChanged: (id, table) =>
    set((s) =>
      updateTableTab(s, id, (t) => ({
        ...t,
        table: { schema: table.schema, name: table.name },
        title: table.name,
        design: undefined,
        creating: undefined
      }))
    ),

  openDiagram: (table) =>
    set((s) => {
      const open = s.tabs.filter(
        (t) => t.type === 'diagram' && !t.preview && sameTable(t.table, table)
      )
      const focused = findPane(s.root, s.focusedPaneId)
      const existing = open.find((t) => focused?.tabIds.includes(t.id)) ?? open[0]
      const pane = existing && paneOfTab(s.root, existing.id)
      if (existing && pane) {
        return {
          root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: existing.id })),
          focusedPaneId: pane.id
        }
      }
      const tab: Tab = {
        id: crypto.randomUUID(),
        type: 'diagram',
        title: `ER: ${table.name}`,
        table: { schema: table.schema, name: table.name },
        scope: 'related'
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  openPreview: (table, preview) =>
    set((s) => {
      const own = { schema: table.schema, name: table.name }
      const existing = s.tabs.find(
        (t) => t.type === 'diagram' && t.preview?.sourceId === preview.sourceId
      )
      const pane = existing && paneOfTab(s.root, existing.id)
      if (existing && pane) {
        return {
          // Other tables, so laid out afresh; the side being looked at stays.
          tabs: s.tabs.map((t) =>
            t.id === existing.id && t.type === 'diagram'
              ? {
                  ...t,
                  table: own,
                  title: `Preview: ${preview.of}`,
                  positions: undefined,
                  viewport: undefined,
                  preview: { ...preview, mode: t.preview?.mode ?? preview.mode }
                }
              : t
          ),
          root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: existing.id })),
          focusedPaneId: pane.id
        }
      }
      const tab: Tab = {
        id: crypto.randomUUID(),
        type: 'diagram',
        title: `Preview: ${preview.of}`,
        table: own,
        scope: 'related',
        preview
      }
      return { tabs: [...s.tabs, tab], ...addTab(s, targetPane(s).id, tab.id) }
    }),

  updateDiagram: (id, changes) =>
    set((s) => updateDiagramTab(s, id, (t) => ({ ...t, ...changes }))),

  activate: (tabId) =>
    set((s) => {
      const pane = paneOfTab(s.root, tabId)
      if (!pane) return s
      return {
        root: updatePane(s.root, pane.id, (p) => ({ ...p, activeId: tabId })),
        focusedPaneId: pane.id
      }
    }),

  // Returning the same state skips notifying, since a click anywhere in a pane focuses it.
  focusPane: (paneId) =>
    set((s) =>
      s.focusedPaneId === paneId || !findPane(s.root, paneId) ? s : { focusedPaneId: paneId }
    ),

  close: (tabId) =>
    set((s) => ({ tabs: s.tabs.filter((t) => t.id !== tabId), ...removeTab(s, tabId) })),

  split: (tabId, side) => {
    // A window has one Server tab: splitting it moves it.
    const pane = paneOfTab(get().root, tabId)
    if (pane && get().tabs.find((t) => t.id === tabId)?.type === 'server') {
      get().moveTabToSide(tabId, pane.id, side)
      return
    }
    set((s) => {
      const tab = s.tabs.find((t) => t.id === tabId)
      const pane = paneOfTab(s.root, tabId)
      if (!tab || !pane) return s
      // A copy of a query tab on a file is on the same file (saving either writes it).
      const copy: Tab =
        tab.type === 'query'
          ? {
              ...newQueryTab(s, tab.sql, tab.editorFraction),
              ...(tab.file && { title: tab.title, file: tab.file })
            }
          : tab.type === 'table'
            ? // The copy shows the same table, without the original's unsaved changes to its rows
              // or structure, which a copy could later apply to the table as it no longer is. A
              // New table's copy is a copy of its draft, as a query tab's is of its SQL.
              tab.creating
              ? { ...tab, id: crypto.randomUUID() }
              : {
                  ...tab,
                  id: crypto.randomUUID(),
                  edits: undefined,
                  added: undefined,
                  saving: undefined,
                  design: undefined
                }
            : tab.type === 'diagram'
              ? // The copy fits its own pane.
                // A preview's copy is its own, so the next preview doesn't replace both.
                {
                  ...tab,
                  id: crypto.randomUUID(),
                  viewport: undefined,
                  ...(tab.preview && { preview: { ...tab.preview, sourceId: crypto.randomUUID() } })
                }
              : { ...tab, id: crypto.randomUUID() }
      const target = newPane([copy.id])
      return {
        tabs: [...s.tabs, copy],
        root: insertPane(s.root, pane.id, side, target),
        focusedPaneId: target.id
      }
    })
  },

  moveToNewPane: (tabId, side) =>
    set((s) => {
      const pane = paneOfTab(s.root, tabId)
      if (!pane || pane.tabIds.length < 2) return s
      const target = newPane([tabId])
      const { root } = removeTab(s, tabId)
      return { root: insertPane(root, pane.id, side, target), focusedPaneId: target.id }
    }),

  moveTab: (tabId, paneId, index) =>
    set((s) => {
      const from = paneOfTab(s.root, tabId)
      if (!from || !findPane(s.root, paneId)) return s
      if (from.id === paneId) {
        const old = from.tabIds.indexOf(tabId)
        const tabIds = from.tabIds.filter((id) => id !== tabId)
        // `index` counts the tab's own place, which is gone once it's taken out.
        tabIds.splice(
          Math.min(tabIds.length, Math.max(0, index > old ? index - 1 : index)),
          0,
          tabId
        )
        return {
          root: updatePane(s.root, paneId, (p) => ({ ...p, tabIds, activeId: tabId })),
          focusedPaneId: paneId
        }
      }
      const { root } = removeTab(s, tabId)
      const to = findPane(root, paneId)
      if (!to) return s
      const tabIds = [...to.tabIds]
      tabIds.splice(Math.min(tabIds.length, Math.max(0, index)), 0, tabId)
      return {
        root: updatePane(root, paneId, (p) => ({ ...p, tabIds, activeId: tabId })),
        focusedPaneId: paneId
      }
    }),

  moveTabToSide: (tabId, paneId, side) =>
    set((s) => {
      const from = paneOfTab(s.root, tabId)
      if (!from || !findPane(s.root, paneId)) return s
      if (from.id === paneId && from.tabIds.length < 2) return s
      const target = newPane([tabId])
      const { root } = removeTab(s, tabId)
      if (!findPane(root, paneId)) return s
      return { root: insertPane(root, paneId, side, target), focusedPaneId: target.id }
    }),

  resize: (splitId, sizes) => set((s) => ({ root: resizeSplit(s.root, splitId, sizes) })),

  toggleMaximize: (paneId) =>
    set((s) => {
      if (s.root.type === 'pane' || !findPane(s.root, paneId)) return s
      return {
        maximizedPaneId: s.maximizedPaneId === paneId ? null : paneId,
        focusedPaneId: paneId
      }
    }),

  updateTable: (id, changes) => set((s) => updateTableTab(s, id, (t) => ({ ...t, ...changes }))),

  setSql: (id, sql) => set((s) => updateQueryTab(s, id, (t) => ({ ...t, sql }))),

  setEditorFraction: (id, fraction) =>
    set((s) => {
      const editorFraction = clampEditorFraction(fraction)
      return { editorFraction, ...updateQueryTab(s, id, (t) => ({ ...t, editorFraction })) }
    }),

  // A new run's rows are new, so the old selection goes (not on an update to the same run).
  setRun: (id, run) =>
    set((s) =>
      updateQueryTab(s, id, (t) => ({
        ...t,
        run,
        selectedRow: t.run?.id === run.id ? t.selectedRow : undefined
      }))
    ),

  setRunView: (id, view) =>
    set((s) =>
      updateQueryTab(s, id, (t) =>
        t.run ? { ...t, run: { ...t.run, view }, selectedRow: undefined } : t
      )
    ),

  setSession: (id, sessionId) => set((s) => updateQueryTab(s, id, (t) => ({ ...t, sessionId }))),

  selectRow: (id, selectedRow) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id && (t.type === 'query' || t.type === 'table') ? { ...t, selectedRow } : t
      )
    })),

  forgetRows: (moved) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.type === 'table'
          ? { ...t, selectedRow: undefined }
          : t.type === 'query' && !outlastsSwitch(t, moved)
            ? { ...t, run: undefined, selectedRow: undefined }
            : t
      )
    })),

  reset: () => set(initial())
}))

useTabs.subscribe((s) => {
  if (s.maximizedPaneId === null) return
  if (s.maximizedPaneId !== s.focusedPaneId || s.root.type === 'pane') {
    useTabs.setState({ maximizedPaneId: null })
  }
})
