import { tidy, type KeptLayout, type KeptTab } from '@shared/keptTabs'
import { newPane, panesOf, type LayoutNode } from './panes'
import type { Session } from './session'
import { useTabs, type Tab, type TabsState } from './tabs'

// The window's tabs as they are kept for the next time its connection is connected to, and back
// (see src/shared/keptTabs.ts).

type Layout = Pick<TabsState, 'tabs' | 'root' | 'focusedPaneId'>

// The tab as it is kept, or null for one that isn't: the AI's query tab, whose SQL isn't the
// user's; a preview, a picture of a moment that has passed; and a table not made yet, whose draft
// is unsaved work that is asked about, like changed rows. In an in-memory SQLite database
// (`noTables`) the tables go with the connection, so only the SQL is worth keeping.
function keep(tab: Tab, noTables: boolean): KeptTab | null {
  switch (tab.type) {
    case 'query': {
      if (tab.ai) return null
      const { title, sql, initialSql, editorFraction, file } = tab
      const common = { type: 'query' as const, title, editorFraction, initialSql }
      if (!file) return { ...common, sql }
      return sql === file.savedSql
        ? { ...common, file: { path: file.path } }
        : { ...common, sql, file }
    }
    case 'table': {
      if (tab.creating || noTables) return null
      const { table, view, order, filter, isView } = tab
      return { type: 'table', table, view, order, filter, isView }
    }
    case 'diagram': {
      if (tab.preview || noTables) return null
      return { type: 'diagram', table: tab.table, scope: tab.scope, positions: tab.positions }
    }
    case 'server':
      return { type: 'server', view: tab.view }
  }
}

export function keptLayout(s: Layout, noTables = false): KeptLayout | null {
  const tabs = new Map(s.tabs.map((t) => [t.id, t]))
  const node = (n: LayoutNode): KeptLayout => {
    if (n.type === 'split') {
      return {
        type: 'split',
        direction: n.direction,
        children: n.children.map(node),
        sizes: n.sizes
      }
    }
    return {
      type: 'pane',
      tabs: n.tabIds.flatMap((id) => {
        const tab = tabs.get(id)
        const kept = tab && keep(tab, noTables)
        return kept ? [{ ...kept, ...(id === n.activeId && { showing: true as const }) }] : []
      }),
      ...(n.id === s.focusedPaneId && { focused: true as const })
    }
  }
  return tidy(node(s.root))
}

// The kept tab open again. A table tab starts on its first page, since there may be fewer now, and
// a diagram fits its pane, which may be of another size.
function reopen(kept: KeptTab): Tab {
  const id = crypto.randomUUID()
  switch (kept.type) {
    case 'query': {
      const { title, sql = '', initialSql, editorFraction, file } = kept
      return {
        id,
        type: 'query',
        title,
        sql,
        initialSql,
        editorFraction,
        ...(file && { file: { path: file.path, savedSql: file.savedSql ?? sql } })
      }
    }
    case 'table': {
      const { table, view, order, filter, isView } = kept
      return { id, type: 'table', title: table.name, table, view, page: 0, order, filter, isView }
    }
    case 'diagram': {
      const { table, scope, positions } = kept
      return { id, type: 'diagram', title: `ER: ${table.name}`, table, scope, positions }
    }
    case 'server':
      return { id, type: 'server', title: 'Server', view: kept.view }
  }
}

export function reopened(layout: KeptLayout): Layout {
  const tabs: Tab[] = []
  let focusedPaneId: string | undefined
  const node = (n: KeptLayout): LayoutNode => {
    if (n.type === 'split') {
      return {
        type: 'split',
        id: crypto.randomUUID(),
        direction: n.direction,
        children: n.children.map(node),
        sizes: n.sizes
      }
    }
    const own = n.tabs.map(reopen)
    tabs.push(...own)
    const pane = newPane(own.map((t) => t.id))
    // The tab showing may not have been kept (a preview, say): then the pane shows its first.
    const showing = own[n.tabs.findIndex((t) => t.showing)]
    if (showing) pane.activeId = showing.id
    if (n.focused) focusedPaneId = pane.id
    return pane
  }
  const root = node(layout)
  return { tabs, root, focusedPaneId: focusedPaneId ?? panesOf(root)[0].id }
}

// Keeps the window's tabs, as they are at the call, for the session's connection. Resolves to
// whether they will come back: not when the setting is off, or if keeping them failed.
export function keepTabs({ connectionId, config }: Session): Promise<boolean> {
  const inMemory = config.type === 'sqlite' && config.file === ':memory:'
  const layout = keptLayout(useTabs.getState(), inMemory)
  return window.api.tabs.keep(connectionId, layout).catch((err: Error) => {
    console.error('keeping the tabs failed:', err.message)
    return false
  })
}

// How long after a change the tabs are kept, so that typing doesn't write at every key: about as
// much as a crash can lose. Leaving the connection keeps them at once.
const KEEP_AFTER_MS = 1000

// Keeps the tabs as they change, while there is a connection. `session` says which it is.
export function followTabs(session: () => Session | null): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  useTabs.subscribe(() => {
    timer ??= setTimeout(() => {
      timer = undefined
      const current = session()
      if (current) void keepTabs(current)
    }, KEEP_AFTER_MS)
  })
}
