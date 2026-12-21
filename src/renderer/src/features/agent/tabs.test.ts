import { beforeEach, describe, expect, it } from 'vitest'
import { panesOf } from '@renderer/store/panes'
import { useTabs, type QueryRun } from '@renderer/store/tabs'
import { listTabs, pickTab, tabContents } from './tabs'

const state = (): ReturnType<typeof useTabs.getState> => useTabs.getState()
const listed = (): unknown[] => listTabs(state()).map((t) => t.listed)

beforeEach(() => {
  state().reset()
  state().openQuery()
  state().openTable({ schema: 'public', name: 'orders' })
  state().openQuery()
})

describe('listing tabs for an AI app', () => {
  it('numbers them along the tab bar and marks the one in front', () => {
    expect(listed()).toEqual([
      { tab: 1, title: 'Query 1', kind: 'query' },
      { tab: 2, title: 'orders', kind: 'table', table: 'public.orders' },
      { tab: 3, title: 'Query 2', kind: 'query', showing: true, inFront: true }
    ])
  })

  it('numbers through the panes in reading order, as the user sees them', () => {
    const [first, , third] = state().tabs.map((t) => t.id)
    // Query 2 moves to a pane on the left, then Query 1 is dragged to the end of the first pane.
    state().moveToNewPane(third, 'left')
    const right = panesOf(state().root)[1]
    state().moveTab(first, right.id, 2)
    expect(listed()).toEqual([
      { tab: 1, pane: 1, title: 'Query 2', kind: 'query', showing: true },
      { tab: 2, pane: 2, title: 'orders', kind: 'table', table: 'public.orders' },
      { tab: 3, pane: 2, title: 'Query 1', kind: 'query', showing: true, inFront: true }
    ])
  })

  it('says which file a query tab is on, by name only, and which tab is the AI’s', () => {
    state().openFile({ path: '/Users/someone/work/report.sql', sql: 'select 1' })
    state().openAiQuery('select 2')
    expect(listed().slice(3)).toEqual([
      { tab: 4, title: 'report.sql', kind: 'query', file: 'report.sql' },
      { tab: 5, title: 'AI query', kind: 'query', ai: true, showing: true, inFront: true }
    ])
  })
})

describe('telling an AI with an account of its own', () => {
  it('leaves change previews out, as if none had opened', () => {
    const before = listTabs(state(), false)
    expect(before.map((t) => t.listed)).toEqual(listed())
    const source = state().tabs[2].id
    state().openPreview({ schema: 'hr', name: 'secret' }, {
      sourceId: source,
      of: 'Query 2',
      how: '',
      mode: 'changes',
      data: { before: [], after: [] },
      made: 0
    } as never)
    // Told to an AI that uses the user's own account.
    expect(listed()).toHaveLength(4)
    expect(listTabs(state(), false)).toEqual(before)
    expect(pickTab(state(), undefined, false).tab.id).toBe(source)
    expect(() => pickTab(state(), 4, false)).toThrow(/no tab 4: 3 tabs are open/)
    // A pane holding nothing but the preview isn't counted either, and the user, who is on it,
    // is said to be on the tab it came from.
    const preview = state().tabs[3].id
    state().moveToNewPane(preview, 'left')
    expect(listTabs(state(), false)).toEqual(before)
    expect(pickTab(state(), undefined, false).tab.id).toBe(source)
  })

  it('still shows a tab in a pane whose preview came from another pane', () => {
    const [first, , source] = state().tabs.map((t) => t.id)
    state().openPreview({ schema: 'hr', name: 'secret' }, {
      sourceId: source,
      of: 'Query 2',
      how: '',
      mode: 'changes',
      data: { before: [], after: [] },
      made: 0
    } as never)
    // The preview goes to a pane of its own, and Query 1 joins it there, behind it.
    const preview = state().tabs[3].id
    state().moveToNewPane(preview, 'left')
    const left = panesOf(state().root)[0]
    state().moveTab(first, left.id, 0)
    state().activate(preview)
    expect(listTabs(state(), false).map((t) => t.listed)).toEqual([
      { tab: 1, pane: 1, title: 'Query 1', kind: 'query', showing: true, inFront: true },
      { tab: 2, pane: 2, title: 'orders', kind: 'table', table: 'public.orders' },
      { tab: 3, pane: 2, title: 'Query 2', kind: 'query', showing: true }
    ])
    expect(pickTab(state(), undefined, false).tab.id).toBe(first)
  })
})

describe('picking a tab', () => {
  it('takes a number, or the tab the user is on', () => {
    expect(pickTab(state(), 2).tab.title).toBe('orders')
    expect(pickTab(state(), '1').tab.title).toBe('Query 1')
    expect(pickTab(state(), undefined).tab.title).toBe('Query 2')
  })

  it('says what is open when the number is wrong', () => {
    expect(() => pickTab(state(), 9)).toThrow(/no tab 9: 3 tabs are open/)
    state().reset()
    expect(() => pickTab(state(), undefined)).toThrow(/No tab is open/)
  })
})

describe('what an AI app reads of a tab', () => {
  const run: QueryRun = {
    id: 1,
    state: 'failed',
    total: 3,
    statements: [
      {
        sql: 'select * from customers',
        from: 0,
        to: 23,
        line: 1,
        result: {
          columns: ['name', 'card'],
          rows: [['Ada', '4111 1111 1111 1111']],
          rowCount: 1
        } as never
      },
      {
        sql: 'selec 1',
        from: 25,
        to: 32,
        line: 2,
        error: 'syntax error at or near "selec"\nFailing row contains (Ada)'
      }
    ]
  }

  it('gives a query tab’s SQL, selection and errors, and never the user’s rows', () => {
    const id = state().tabs[0].id
    state().setSql(id, 'select * from customers;\nselec 1;\nselect 2')
    state().setRun(id, run)
    const { tab, listed } = pickTab(state(), 1)
    const contents = tabContents(tab, listed, 'postgres', 'selec 1')
    expect(contents).toEqual({
      tab: 1,
      title: 'Query 1',
      kind: 'query',
      sql: 'select * from customers;\nselec 1;\nselect 2',
      selectedText: 'selec 1',
      lastRun: {
        state: 'failed',
        statements: [
          { sql: 'select * from customers', rowCount: 1 },
          { sql: 'selec 1', error: 'syntax error at or near "selec"' }
        ],
        notRun: 1
      },
      note: expect.stringMatching(/not shared/)
    })
    expect(JSON.stringify(contents)).not.toMatch(/Ada|4111|"card"/)
  })

  it('says what a table tab shows, without its rows', () => {
    const { tab, listed } = pickTab(state(), 2)
    expect(tabContents(tab, listed, 'postgres')).toEqual({
      tab: 2,
      title: 'orders',
      kind: 'table',
      table: 'public.orders',
      view: 'data',
      page: 1,
      note: expect.stringMatching(/not shared/)
    })
  })

  it('cuts very long SQL short', () => {
    const id = state().tabs[0].id
    state().setSql(id, 'x'.repeat(60_000))
    const { tab, listed } = pickTab(state(), 1)
    const { sql } = tabContents(tab, listed, 'postgres') as { sql: string }
    expect(sql.length).toBeLessThan(50_100)
    expect(sql).toMatch(/60,000 characters in all/)
  })
})
