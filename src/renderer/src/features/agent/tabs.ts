import { hideSecrets, mentionsSecret, PASSWORD_ERROR, scrubError } from '@shared/secrets'
import type { DbType, TableRef } from '@shared/types'
import { panesOf } from '@renderer/store/panes'
import { fileName, type Tab, type TabsState } from '@renderer/store/tabs'

// The open tabs as an AI app is told of them: numbered as the user sees them, so that “my second
// tab” or “the tab on the right” can be found. And what it may read of one: a query tab's SQL and
// how its last run went, but never the rows the user's own run read.

// The most SQL of one tab that goes to the model.
const MAX_SQL_CHARS = 50_000

type Layout = Pick<TabsState, 'tabs' | 'root' | 'focusedPaneId'>

export interface ListedTab {
  // Its number: from 1, through the panes in reading order and along each pane's tab bar.
  tab: number
  // Its pane's number, in reading order (left to right, top to bottom). Left out with one pane.
  pane?: number
  title: string
  kind: Tab['type']
  table?: string
  // The .sql file a query tab is on.
  file?: string
  // An AI app's own query tab.
  ai?: true
  // It is the tab showing in its pane.
  showing?: true
  // It is the tab the user is on: the one showing in the pane they last used.
  inFront?: true
}

const label = (table: TableRef): string =>
  table.schema ? `${table.schema}.${table.name}` : table.name

// The SQL as it goes to the model: secrets hidden or the statement left out (hideSecrets), and a
// long script cut short.
export function cut(whole: string, type: DbType): string {
  const sql = hideSecrets(whole, type)
  return sql.length > MAX_SQL_CHARS
    ? `${sql.slice(0, MAX_SQL_CHARS)}… (${sql.length.toLocaleString()} characters in all)`
    : sql
}

// The panes as an AI with an account of its own is told of them: without the change previews, as if
// none had opened. A preview ran as the user, and which table it shows, or that there is one at
// all, says how a script the AI may have written went. In its place shows the tab it came from,
// or where that tab is in another pane (or closed), the last of the pane's own, so that every pane
// still has a tab showing. A pane holding only previews isn't counted, and when the user is on
// it, they are said to be on the pane its preview came from.
function withoutPreviews(s: Layout): { panes: ReturnType<typeof panesOf>; focusedPaneId: string } {
  const previews = new Map(
    s.tabs.flatMap((t) => (t.type === 'diagram' && t.preview ? [[t.id, t.preview.sourceId]] : []))
  )
  const all = panesOf(s.root)
  const panes = all
    .filter((p) => p.tabIds.length === 0 || p.tabIds.some((id) => !previews.has(id)))
    .map((p) => {
      const tabIds = p.tabIds.filter((id) => !previews.has(id))
      const source = p.activeId ? previews.get(p.activeId) : undefined
      const activeId =
        p.activeId && previews.has(p.activeId)
          ? source && tabIds.includes(source)
            ? source
            : (tabIds.at(-1) ?? null)
          : p.activeId
      return { ...p, tabIds, activeId }
    })
  if (panes.some((p) => p.id === s.focusedPaneId)) return { panes, focusedPaneId: s.focusedPaneId }
  const left = all.find((p) => p.id === s.focusedPaneId)
  const source = left?.activeId ? previews.get(left.activeId) : undefined
  const home = (source && panes.find((p) => p.tabIds.includes(source))) || panes[0]
  return { panes, focusedPaneId: home?.id ?? s.focusedPaneId }
}

// Every open tab with its number, in that order; `previews` says whether to tell of change
// previews too (only an AI that uses the user's own account is told).
export function listTabs(s: Layout, previews = true): { id: string; listed: ListedTab }[] {
  const { panes, focusedPaneId } = previews
    ? { panes: panesOf(s.root), focusedPaneId: s.focusedPaneId }
    : withoutPreviews(s)
  const out: { id: string; listed: ListedTab }[] = []
  panes.forEach((pane, at) => {
    for (const id of pane.tabIds) {
      const tab = s.tabs.find((t) => t.id === id)
      if (!tab) continue
      const showing = pane.activeId === id
      out.push({
        id,
        listed: {
          tab: out.length + 1,
          ...(panes.length > 1 && { pane: at + 1 }),
          title: tab.title,
          kind: tab.type,
          ...((tab.type === 'table' || tab.type === 'diagram') && { table: label(tab.table) }),
          ...(tab.type === 'query' && tab.file && { file: fileName(tab.file.path) }),
          ...(tab.type === 'query' && tab.ai && { ai: true as const }),
          ...(showing && { showing: true as const }),
          ...(showing && pane.id === focusedPaneId && { inFront: true as const })
        }
      })
    }
  })
  return out
}

// The tab with that number, or the one the user is on when no number is given. Throws, in words
// for the model, when there is none.
export function pickTab(
  s: Layout,
  given: unknown,
  previews = true
): { tab: Tab; listed: ListedTab } {
  const number = typeof given === 'string' && given.trim() ? Number(given) : given
  const all = listTabs(s, previews)
  if (all.length === 0) throw new Error('No tab is open in Susun.')
  const found =
    number === undefined || number === null
      ? all.find((t) => t.listed.inFront)
      : all.find((t) => t.listed.tab === number)
  const tab = found && s.tabs.find((t) => t.id === found.id)
  if (!found || !tab) {
    throw new Error(
      number === undefined || number === null
        ? 'The pane the user is on has no tab. Call get_state and give a tab’s number.'
        : `There is no tab ${typeof number === 'number' ? number : JSON.stringify(number)}: ${all.length === 1 ? 'only one tab is' : `${all.length} tabs are`} open. Call get_state for their numbers, which change as tabs open, close and move.`
    )
  }
  return { tab, listed: found.listed }
}

// What an AI app may read of a tab. `selection` is the text selected in a query tab's editor.
export function tabContents(
  tab: Tab,
  listed: ListedTab,
  type: DbType,
  selection?: string
): unknown {
  if (tab.type === 'table') {
    return {
      ...listed,
      view: tab.view,
      ...(tab.view === 'data' && {
        page: tab.page + 1,
        ...(tab.order && { order: tab.order }),
        // A filter on a password's column: its value hidden.
        ...(tab.filter && {
          filter: mentionsSecret(tab.filter.column) ? { ...tab.filter, value: '•••' } : tab.filter
        })
      }),
      note: 'The rows the user sees are not shared. Use run_query to read the table yourself.'
    }
  }
  if (tab.type === 'diagram') {
    return {
      ...listed,
      scope: tab.scope,
      ...(tab.preview && { note: `A preview of what ${tab.preview.of} would change.` })
    }
  }
  if (tab.type === 'server') {
    return { ...listed, view: tab.view, note: 'The server’s tools; what they show is not shared.' }
  }

  const run = tab.run
  // Of the user's own run, only an error's first line, with the values it quotes from a row taken
  // out: what follows it may quote a row.
  const error = (message: string): string => (tab.ai ? message : scrubError(message.split('\n')[0]))
  return {
    ...listed,
    sql: cut(tab.sql, type),
    ...(selection && { selectedText: cut(selection, type) }),
    ...(run && {
      lastRun: {
        state: run.state,
        ...(run.connectError && { error: error(run.connectError) }),
        statements: run.statements.map((s) => {
          if ('error' in s) {
            return {
              sql: cut(s.sql, type),
              error: mentionsSecret(s.sql) ? PASSWORD_ERROR : error(s.error)
            }
          }
          const { columns, rows, rowCount } = s.result
          return columns.length === 0
            ? { sql: cut(s.sql, type), rowsChanged: rowCount ?? 0 }
            : { sql: cut(s.sql, type), rowCount: rowCount ?? `more than ${rows.length}` }
        }),
        ...(run.total > run.statements.length &&
          run.state !== 'running' && {
            notRun: run.total - run.statements.length
          })
      }
    }),
    ...(!tab.ai &&
      run && {
        note: 'The rows of the user’s own run are not shared. Use run_query to read data yourself.'
      })
  }
}
