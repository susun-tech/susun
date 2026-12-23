import { beforeEach, describe, expect, it } from 'vitest'
import { keptPanes, keptTabsOf } from '@shared/keptTabs'
import type { EditedTable } from '@shared/ddl'
import { keptLayout, reopened } from './kept'
import { panesOf } from './panes'
import { focusedTab, useTabs, type DiagramPreview } from './tabs'

const state = useTabs.getState
const books = { schema: 'public', name: 'books' }

// What comes back after the tabs as they are now are kept.
function comeBack(noTables = false): void {
  const layout = keptLayout(state(), noTables)
  state().reset()
  if (layout) useTabs.setState(reopened(JSON.parse(JSON.stringify(layout))))
}

const shape = (): { titles: string[]; showing: string | undefined }[] => {
  const title = (id: string | null): string | undefined =>
    state().tabs.find((t) => t.id === id)?.title
  return panesOf(state().root).map((p) => ({
    titles: p.tabIds.map((id) => title(id) ?? '?'),
    showing: title(p.activeId)
  }))
}

beforeEach(() => state().reset())

describe('kept tabs', () => {
  it('come back in their panes, on the tabs that were showing', () => {
    state().openQuery(undefined, 'select 1')
    state().openTable(books)
    state().openQuery()
    state().moveToNewPane(focusedTab(state())!.id, 'right')
    state().openDiagram(books)
    state().openServer('variables')
    state().activate(state().tabs[1].id)
    const before = shape()
    const old = state().tabs.map((t) => t.id)
    comeBack()
    expect(shape()).toEqual(before)
    expect(before).toEqual([
      { titles: ['Query 1', 'books'], showing: 'books' },
      { titles: ['Query 2', 'ER: books', 'Server'], showing: 'Server' }
    ])
    expect(focusedTab(state())?.title).toBe('books')
    expect(state().tabs.some((t) => old.includes(t.id))).toBe(false)
  })

  it('bring SQL, a table’s filter and order, and dragged diagram tables, but nothing read', () => {
    state().openQuery(undefined, 'select 1')
    const queryId = state().tabs[0].id
    state().setSql(queryId, 'select 2')
    state().setSession(queryId, 'session')
    state().setRun(queryId, { id: 1, state: 'done', total: 0, statements: [] })
    state().selectRow(queryId, { columns: ['secret'], values: ['value'] })
    state().openTable({ ...books, type: 'view' })
    const tableId = state().tabs[1].id
    state().updateTable(tableId, {
      page: 3,
      order: { column: 'title', direction: 'desc' },
      filter: { column: 'id', operator: '>', value: '5' },
      edits: { '[1]': { key: [{ column: 'id', value: 1 }], changes: { title: 'secret' } } }
    })
    state().openDiagram(books)
    state().updateDiagram(state().tabs[2].id, {
      scope: 'all',
      positions: { books: { x: 5, y: 6 } },
      viewport: { x: 0, y: 0, zoom: 2 }
    })
    expect(JSON.stringify(keptLayout(state()))).not.toMatch(/secret|session/)
    comeBack()
    const [query, table, diagram] = state().tabs
    expect(query).toMatchObject({ sql: 'select 2', initialSql: 'select 1' })
    expect(query).not.toHaveProperty('run')
    expect(table).toMatchObject({
      table: books,
      isView: true,
      page: 0,
      order: { column: 'title', direction: 'desc' },
      filter: { column: 'id', operator: '>', value: '5' }
    })
    expect(table).not.toHaveProperty('edits')
    expect(diagram).toMatchObject({ scope: 'all', positions: { books: { x: 5, y: 6 } } })
    expect(diagram).not.toHaveProperty('viewport')
  })

  it('leave out the AI’s tab, previews and tables not made yet, and a pane of only those', () => {
    state().openQuery(undefined, 'select 1')
    state().openAiQuery('select 2')
    state().openPreview(books, { sourceId: 'x', of: 'books' } as DiagramPreview)
    state().moveToNewPane(focusedTab(state())!.id, 'right')
    state().openNewTable({ table: { name: '' } } as EditedTable)
    comeBack()
    expect(shape()).toEqual([{ titles: ['Query 1'], showing: 'Query 1' }])
  })

  it('of an in-memory database are only its SQL', () => {
    state().openTable(books)
    state().openQuery(undefined, 'select 1')
    state().openDiagram(books)
    comeBack(true)
    expect(shape()).toEqual([{ titles: ['Query 1'], showing: 'Query 1' }])
  })

  it('are none when no tab is open', () => {
    expect(keptLayout(state())).toBeNull()
  })

  it('on a file leave its SQL to the file, unless the tab has changes', () => {
    state().openFile({ path: '/q/a.sql', sql: 'select 1' })
    const kept = (): unknown => keptTabsOf(keptLayout(state())!)[0]
    expect(kept()).toMatchObject({ title: 'a.sql', file: { path: '/q/a.sql' } })
    expect(JSON.stringify(kept())).not.toContain('select 1')
    state().setSql(state().tabs[0].id, 'select 2')
    expect(kept()).toMatchObject({
      sql: 'select 2',
      file: { path: '/q/a.sql', savedSql: 'select 1' }
    })
    expect(keptPanes(keptLayout(state())!)).toHaveLength(1)
  })
})
