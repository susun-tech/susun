import { beforeEach, describe, expect, it } from 'vitest'
import { panesOf } from './panes'
import { shownRow, useTabs, type QueryRun, type Tab } from './tabs'

// Three query tabs in one pane, then whatever a test arranges.
function setup(): string[] {
  useTabs.getState().reset()
  for (let i = 0; i < 3; i++) useTabs.getState().openQuery()
  return useTabs.getState().tabs.map((t) => t.id)
}

const panes = (): { tabs: string[]; active: string | null }[] =>
  panesOf(useTabs.getState().root).map((p) => ({ tabs: p.tabIds, active: p.activeId }))

describe('moving tabs', () => {
  let a: string, b: string, c: string
  beforeEach(() => {
    ;[a, b, c] = setup()
  })

  it('reorders within a pane, counting the tab’s own place', () => {
    useTabs.getState().moveTab(a, panesOf(useTabs.getState().root)[0].id, 3)
    expect(panes()).toEqual([{ tabs: [b, c, a], active: a }])
    const pane = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTab(a, pane, 0)
    expect(panes()).toEqual([{ tabs: [a, b, c], active: a }])
    useTabs.getState().moveTab(c, pane, 1)
    expect(panes()).toEqual([{ tabs: [a, c, b], active: c }])
  })

  it('moves a tab into another pane at a place, and focuses it', () => {
    const first = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTabToSide(c, first, 'right')
    const second = panesOf(useTabs.getState().root)[1].id
    useTabs.getState().moveTab(a, second, 0)
    expect(panes()).toEqual([
      { tabs: [b], active: b },
      { tabs: [a, c], active: a }
    ])
    expect(useTabs.getState().focusedPaneId).toBe(second)
  })

  it('removes a pane its last tab leaves', () => {
    const first = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTabToSide(c, first, 'down')
    const second = panesOf(useTabs.getState().root)[1].id
    useTabs.getState().moveTab(c, first, 1)
    expect(panes()).toEqual([{ tabs: [a, c, b], active: c }])
    expect(useTabs.getState().root.type).toBe('pane')
    expect(useTabs.getState().focusedPaneId).not.toBe(second)
  })

  it('splits beside another pane, on any side', () => {
    const first = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTabToSide(b, first, 'left')
    expect(panes().map((p) => p.tabs)).toEqual([[b], [a, c]])
    const root = useTabs.getState().root
    expect(root.type === 'split' && root.direction).toBe('row')
    useTabs.getState().moveTabToSide(c, first, 'up')
    expect(panes().map((p) => p.tabs)).toEqual([[b], [c], [a]])
  })

  it('doesn’t split a pane by its only tab', () => {
    const first = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTabToSide(c, first, 'right')
    const second = panesOf(useTabs.getState().root)[1].id
    const before = useTabs.getState().root
    useTabs.getState().moveTabToSide(c, second, 'down')
    expect(useTabs.getState().root).toBe(before)
  })

  it('moves a pane’s only tab beside another pane, removing its old pane', () => {
    const first = panesOf(useTabs.getState().root)[0].id
    useTabs.getState().moveTabToSide(c, first, 'right')
    useTabs.getState().moveTabToSide(c, first, 'down')
    expect(panes().map((p) => p.tabs)).toEqual([[a, b], [c]])
    const root = useTabs.getState().root
    expect(root.type === 'split' && root.direction).toBe('column')
  })
})

describe('the selected row', () => {
  const row = { columns: ['a'], values: [1] }
  const run = (id: number): QueryRun => ({ id, state: 'done', total: 1, statements: [] })
  const tab = (): Tab => useTabs.getState().tabs[0]

  beforeEach(() => useTabs.getState().reset())

  it('stays through updates to the same run, and goes with a new run', () => {
    const { openQuery, selectRow, setRun } = useTabs.getState()
    openQuery()
    setRun(tab().id, run(1))
    selectRow(tab().id, row)
    setRun(tab().id, { ...run(1), cancelling: true })
    expect(tab().selectedRow).toBe(row)
    setRun(tab().id, run(2))
    expect(tab().selectedRow).toBeUndefined()
  })

  it('goes when a script shows another result', () => {
    const { openQuery, selectRow, setRun, setRunView } = useTabs.getState()
    openQuery()
    setRun(tab().id, run(1))
    selectRow(tab().id, row)
    setRunView(tab().id, 'statements')
    expect(tab().selectedRow).toBeUndefined()
  })

  it("is shown for a table's data, not its structure, and comes back with the data", () => {
    const { openTable, selectRow, updateTable } = useTabs.getState()
    openTable({ name: 't' })
    selectRow(tab().id, row)
    expect(shownRow(tab())).toBe(row)
    updateTable(tab().id, { view: 'structure' })
    expect(shownRow(tab())).toBeUndefined()
    updateTable(tab().id, { view: 'data' })
    expect(shownRow(tab())).toBe(row)
  })

  it('is kept per tab', () => {
    const { openQuery, selectRow } = useTabs.getState()
    openQuery()
    openQuery()
    const [first, second] = useTabs.getState().tabs
    selectRow(first.id, row)
    expect(useTabs.getState().tabs[0].selectedRow).toBe(row)
    expect(useTabs.getState().tabs[1].selectedRow).toBeUndefined()
    expect(second.selectedRow).toBeUndefined()
  })
})

describe('switching account', () => {
  beforeEach(() => useTabs.getState().reset())

  it("drops table tabs' selected rows, read as the old account, and keeps unsaved changes", () => {
    const { openTable, selectRow, updateTable, forgetRows } = useTabs.getState()
    openTable({ name: 't' })
    const { id } = useTabs.getState().tabs[0]
    const edits = { '[1]': { key: [{ column: 'id', value: 1 }], changes: { a: 'x' } } }
    selectRow(id, { columns: ['a'], values: [1] })
    updateTable(id, { edits })
    forgetRows([])
    const tab = useTabs.getState().tabs[0]
    expect(tab.selectedRow).toBeUndefined()
    expect(tab.type === 'table' && tab.edits).toEqual(edits)
  })

  it("drops query tabs' results and keeps their SQL", () => {
    const { openQuery, setSql, setRun, selectRow, forgetRows } = useTabs.getState()
    openQuery()
    const { id } = useTabs.getState().tabs[0]
    setSql(id, 'select 1')
    setRun(id, { id: 1, state: 'done', total: 1, statements: [] })
    selectRow(id, { columns: ['a'], values: [1] })
    forgetRows([])
    const tab = useTabs.getState().tabs[0]
    expect(tab.type === 'query' && tab.run).toBeUndefined()
    expect(tab.selectedRow).toBeUndefined()
    expect(tab.type === 'query' && tab.sql).toBe('select 1')
  })

  it("keeps an AI's run still going unless its session was moved to the new account", () => {
    const { openAiQuery, openQuery, setRun, setSession, forgetRows } = useTabs.getState()
    const running: QueryRun = { id: 1, state: 'running', total: 1, statements: [] }
    const runOf = (id: string): QueryRun | undefined => {
      const tab = useTabs.getState().tabs.find((t) => t.id === id)
      return tab?.type === 'query' ? tab.run : undefined
    }
    const ai = openAiQuery('select 1')
    // Its session still opening, then open on an account of its own.
    setRun(ai, running)
    forgetRows(['other'])
    expect(runOf(ai)).toBe(running)
    setSession(ai, 'ai')
    forgetRows(['other'])
    expect(runOf(ai)).toBe(running)
    // On the user's account, which was switched.
    forgetRows(['other', 'ai'])
    expect(runOf(ai)).toBeUndefined()
    // A finished one is dropped as any other tab's.
    setRun(ai, { ...running, state: 'done' })
    forgetRows([])
    expect(runOf(ai)).toBeUndefined()
    // The user's own run always is, wherever its session has got to.
    openQuery()
    const own = useTabs.getState().tabs[1].id
    setRun(own, running)
    forgetRows([])
    expect(runOf(own)).toBeUndefined()
  })
})

describe('splitting', () => {
  beforeEach(() => {
    setup()
  })

  it('copies a table tab without its unsaved structure', () => {
    const design = {
      table: { name: 't' },
      columns: [],
      primaryKey: [],
      indexes: [],
      foreignKeys: []
    }
    useTabs.getState().openTable({ name: 't' })
    const id = useTabs.getState().tabs.at(-1)?.id ?? ''
    useTabs.getState().updateTable(id, { design })
    useTabs.getState().split(id, 'right')
    const copy = useTabs.getState().tabs.at(-1) as Tab
    expect(copy.type === 'table' && copy.design).toBe(undefined)
  })

  it('moves the Server tab rather than make a second', () => {
    useTabs.getState().openServer()
    const server = useTabs.getState().tabs.at(-1)?.id ?? ''
    useTabs.getState().split(server, 'right')
    expect(useTabs.getState().tabs.filter((t) => t.type === 'server')).toHaveLength(1)
    expect(panes().at(-1)).toEqual({ tabs: [server], active: server })
  })
})

describe('numbering query tabs', () => {
  const titles = (): string[] => useTabs.getState().tabs.map((t) => t.title)

  it('counts up from Query 1', () => {
    setup()
    expect(titles()).toEqual(['Query 1', 'Query 2', 'Query 3'])
  })

  it('takes the lowest number no open tab has', () => {
    const [, b] = setup()
    useTabs.getState().close(b)
    useTabs.getState().openQuery()
    expect(titles()).toEqual(['Query 1', 'Query 3', 'Query 2'])
    useTabs.getState().openQuery()
    expect(titles().at(-1)).toBe('Query 4')
  })

  it('starts again at Query 1 once every query tab is closed', () => {
    for (const id of setup()) useTabs.getState().close(id)
    useTabs.getState().openQuery()
    expect(titles()).toEqual(['Query 1'])
  })

  it('gives a split copy a number of its own, and the file’s name to a file’s copy', () => {
    const [a] = setup()
    useTabs.getState().split(a, 'right')
    expect(titles().at(-1)).toBe('Query 4')
    useTabs.getState().openFile({ path: '/work/report.sql', sql: 'select 1' })
    const file = useTabs.getState().tabs.at(-1)!
    useTabs.getState().split(file.id, 'right')
    expect(titles().slice(-2)).toEqual(['report.sql', 'report.sql'])
    useTabs.getState().openQuery()
    expect(titles().at(-1)).toBe('Query 5')
  })
})
