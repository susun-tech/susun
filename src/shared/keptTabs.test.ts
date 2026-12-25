import { describe, expect, it } from 'vitest'
import {
  keptFiles,
  keptTabsOf,
  mergeKept,
  parseKept,
  tidy,
  withFiles,
  type KeptLayout,
  type KeptPane,
  type KeptQuery
} from './keptTabs'

const query = (title: string, sql?: string, more: Partial<KeptQuery> = {}): KeptQuery => ({
  type: 'query',
  title,
  editorFraction: 0.4,
  ...(sql !== undefined && { sql }),
  ...more
})
const pane = (...tabs: KeptPane['tabs']): KeptPane => ({ type: 'pane', tabs })

describe('tidy', () => {
  it('gives an empty pane’s space to the others', () => {
    const a = pane(query('a', '1'))
    const b = pane(query('b', '2'))
    expect(
      tidy({ type: 'split', direction: 'row', children: [a, pane(), b], sizes: [0.25, 0.5, 0.25] })
    ).toEqual({ type: 'split', direction: 'row', children: [a, b], sizes: [0.5, 0.5] })
  })

  it('puts the last pane of a split in its place, merging a split of the same direction', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((t) => pane(query(t, t)))
    const inner: KeptLayout = {
      type: 'split',
      direction: 'row',
      children: [b, c],
      sizes: [0.5, 0.5]
    }
    expect(
      tidy({
        type: 'split',
        direction: 'row',
        children: [
          a,
          { type: 'split', direction: 'column', children: [pane(), inner], sizes: [0.5, 0.5] }
        ],
        sizes: [0.5, 0.5]
      })
    ).toEqual({ type: 'split', direction: 'row', children: [a, b, c], sizes: [0.5, 0.25, 0.25] })
  })

  it('is null without tabs', () => {
    expect(tidy(pane())).toBeNull()
    expect(
      tidy({ type: 'split', direction: 'row', children: [pane(), pane()], sizes: [0.5, 0.5] })
    ).toBeNull()
  })
})

describe('parseKept', () => {
  it('reads back what was stored', () => {
    const layout: KeptLayout = {
      type: 'split',
      direction: 'column',
      children: [
        pane(
          query('Query 1', 'select 1', { showing: true }),
          query('orders.sql', undefined, { file: { path: '/q/orders.sql' } })
        ),
        {
          type: 'pane',
          focused: true,
          tabs: [
            {
              type: 'table',
              table: { schema: 'public', name: 'orders' },
              view: 'data',
              order: { column: 'id', direction: 'desc' },
              filter: { column: 'status', operator: '=', value: 'paid' }
            },
            {
              type: 'diagram',
              table: { name: 'orders' },
              scope: 'all',
              positions: { orders: { x: 1, y: 2 } }
            },
            { type: 'server', view: 'variables', showing: true }
          ]
        }
      ],
      sizes: [0.3, 0.7]
    }
    expect(parseKept(JSON.stringify(layout))).toEqual(layout)
  })

  it('leaves out tabs it can’t read, and the panes left empty', () => {
    const good = query('Query 1', 'select 1')
    expect(
      parseKept(
        JSON.stringify({
          type: 'split',
          direction: 'row',
          children: [
            { type: 'pane', tabs: [{ type: 'notebook' }, good, null, { type: 'table' }] },
            { type: 'pane', tabs: [{ type: 'server', view: 'weather' }] },
            { type: 'grid' }
          ],
          sizes: [0.5, 0.3, 0.2]
        })
      )
    ).toEqual(pane(good))
  })

  it('evens out sizes that make no sense, and drops a filter it doesn’t know', () => {
    const json = JSON.stringify({
      type: 'split',
      direction: 'row',
      children: [
        pane(query('a', '')),
        {
          type: 'pane',
          tabs: [
            {
              type: 'table',
              table: { name: 't' },
              view: 'data',
              filter: { column: 'a', operator: 'sounds like', value: 'b' }
            }
          ]
        }
      ],
      sizes: [1]
    })
    expect(parseKept(json)).toMatchObject({ sizes: [0.5, 0.5] })
    expect(keptTabsOf(parseKept(json)!)[1]).toEqual({
      type: 'table',
      table: { name: 't' },
      view: 'data'
    })
  })

  it('is null for anything else', () => {
    for (const json of ['', '{', 'null', '[]', '{"type":"pane"}', '{"type":"pane","tabs":[]}']) {
      expect(parseKept(json)).toBeNull()
    }
  })
})

describe('mergeKept', () => {
  it('is the one window’s tabs as they were', () => {
    const only = pane(query('Query 1', 'select 1'))
    expect(mergeKept([only])).toBe(only)
    expect(mergeKept([])).toBeNull()
  })

  it('adds other windows’ SQL to the newest’s first pane, numbering its titles on', () => {
    const newest: KeptLayout = {
      type: 'split',
      direction: 'row',
      children: [
        pane(query('Query 1', 'select 1', { showing: true })),
        pane(query('Query 2', 'select 2'))
      ],
      sizes: [0.5, 0.5]
    }
    const other = pane(
      query('Query 1', 'select 3', { showing: true }),
      query('Query 4', '  \n'),
      { type: 'table', table: { name: 'orders' }, view: 'data' },
      query('Notes', 'select 5')
    )
    const merged = mergeKept([newest, other])!
    expect(keptTabsOf(merged)).toEqual([
      query('Query 1', 'select 1', { showing: true }),
      query('Query 3', 'select 3'),
      query('Notes', 'select 5'),
      query('Query 2', 'select 2')
    ])
  })

  it('opens a file once, but keeps another window’s changes to it', () => {
    const file = { path: '/q/a.sql' }
    const merged = mergeKept([
      pane(query('a.sql', undefined, { file })),
      pane(query('a.sql', undefined, { file })),
      pane(query('a.sql', 'select 2', { file: { ...file, savedSql: 'select 1' } }))
    ])!
    expect(keptTabsOf(merged).map((t) => t.type === 'query' && t.sql)).toEqual([
      undefined,
      'select 2'
    ])
  })
})

describe('withFiles', () => {
  const path = '/q/a.sql'
  const files = (text: string | null) => (): Promise<string | null> => Promise.resolve(text)

  it('gives a tab with no changes what its file has now', async () => {
    const layout = pane(query('a.sql', undefined, { file: { path } }))
    expect(keptFiles(layout)).toEqual([path])
    expect(await withFiles(layout, files('select 2'))).toEqual(
      pane(query('a.sql', 'select 2', { file: { path, savedSql: 'select 2' } }))
    )
    // Nothing unsaved goes with it.
    expect(await withFiles(layout, files(null))).toBeNull()
  })

  it('keeps a tab’s own changes, on the file while that is as the tab knew it', async () => {
    const tab = query('a.sql', 'mine', { initialSql: 'mine', file: { path, savedSql: 'old' } })
    expect(await withFiles(pane(tab), files('old'))).toEqual(pane(tab))
    // Kept by an older Susun with the file's own line ends and byte order mark.
    const older = { ...tab, file: { path, savedSql: '\ufeffold\r\n' } }
    expect(await withFiles(pane(older), files('old\n'))).toEqual(
      pane({ ...tab, file: { path, savedSql: 'old\n' } })
    )
    // Saved elsewhere with the same SQL: nothing is unsaved.
    expect(await withFiles(pane(tab), files('mine'))).toEqual(
      pane({ ...tab, file: { path, savedSql: 'mine' } })
    )
    // Changed by someone else, or gone: Save must ask where to.
    for (const text of ['theirs', null]) {
      expect(await withFiles(pane(tab), files(text))).toEqual(pane(query('a.sql', 'mine')))
    }
  })
})
