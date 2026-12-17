import { describe, expect, it } from 'vitest'
import {
  allEntries,
  commandEntries,
  fileEntries,
  openingGroups,
  tableEntries,
  tabEntries,
  type PaletteState
} from './entries'

const base: PaletteState = {
  dbType: 'postgres',
  mac: true,
  tabs: [],
  paneCount: 1,
  maximized: false,
  tables: [],
  files: []
}

const ids = (state: PaletteState): string[] =>
  commandEntries(state).map((e) => e.value.replace('command:', ''))

describe('commandEntries', () => {
  it('with no tab open, lists only what needs none', () => {
    expect(ids(base)).toEqual([
      'new-query',
      'open',
      'show-tables',
      'show-objects',
      'show-saved',
      'show-history',
      'show-ai',
      'server-tools',
      'edit-connection',
      'disconnect',
      'settings'
    ])
  })

  it('adds a query tab’s own commands when one is in front, first', () => {
    const state = {
      ...base,
      tabs: [{ id: 'q', title: 'Query 1', type: 'query' as const }],
      focusedTabId: 'q'
    }
    expect(ids(state).slice(0, 3)).toEqual(['run', 'preview', 'reformat'])
    expect(ids(state)).toEqual(
      expect.arrayContaining(['save', 'save-as', 'split-right', 'close-tab'])
    )
    expect(ids(state)).not.toContain('table-structure')
  })

  it('leaves Preview out where the button refuses: MySQL, and an AI app’s tab', () => {
    const tab = { id: 'q', title: 'Query 1', type: 'query' as const }
    expect(ids({ ...base, dbType: 'mysql', tabs: [tab], focusedTabId: 'q' })).not.toContain(
      'preview'
    )
    expect(ids({ ...base, tabs: [{ ...tab, ai: true }], focusedTabId: 'q' })).not.toContain(
      'preview'
    )
  })

  it('names the table of the table tab in front, and has no query commands', () => {
    const state = {
      ...base,
      tabs: [
        {
          id: 't',
          title: 'books',
          type: 'table' as const,
          table: { schema: 'shop', name: 'books' }
        }
      ],
      focusedTabId: 't'
    }
    const labels = commandEntries(state).map((e) => e.label)
    expect(labels).toEqual(
      expect.arrayContaining([
        'Show Data of shop.books',
        'Show Structure of shop.books',
        'Open ER Diagram of shop.books'
      ])
    )
    expect(ids(state)).not.toContain('run')
    expect(ids(state)).not.toContain('save')
  })

  it('offers to maximize only with several panes, and to restore once maximized', () => {
    expect(ids(base)).not.toContain('maximize')
    const label = (maximized: boolean): string | undefined =>
      commandEntries({ ...base, paneCount: 2, maximized }).find(
        (e) => e.value === 'command:maximize'
      )?.label
    expect(label(false)).toBe('Maximize Pane')
    expect(label(true)).toBe('Restore Panes')
  })

  it('shows the menu’s own shortcuts, written for the platform', () => {
    const shortcut = (mac: boolean, id: string): string | undefined =>
      commandEntries({ ...base, mac }).find((e) => e.value === `command:${id}`)?.shortcut
    expect(shortcut(true, 'new-query')).toBe('⌘T')
    expect(shortcut(false, 'new-query')).toBe('Ctrl+T')
    expect(shortcut(true, 'settings')).toBe('⌘,')
    expect(shortcut(true, 'disconnect')).toBeUndefined()
  })
})

describe('the places', () => {
  it('lists the open tabs other than the one in front', () => {
    const state = {
      ...base,
      tabs: [
        { id: 'a', title: 'Query 1', type: 'query' as const },
        { id: 'b', title: 'books', type: 'table' as const }
      ],
      focusedTabId: 'a'
    }
    expect(tabEntries(state)).toEqual([
      { value: 'tab:b', label: 'books', hint: 'Open tab', target: { kind: 'tab', tabId: 'b' } }
    ])
  })

  it('lists tables and views, a schema’s table found as schema.table too', () => {
    const tables = [
      { name: 'books', type: 'table' as const },
      { schema: 'shop', name: 'books', type: 'table' as const },
      { schema: 'shop', name: 'titles', type: 'view' as const }
    ]
    const entries = tableEntries({ ...base, tables })
    expect(entries.map((e) => [e.label, e.hint, e.keywords])).toEqual([
      ['books', 'Table', undefined],
      ['books', 'Table in shop', ['shop.books']],
      ['titles', 'View in shop', ['shop.titles']]
    ])
    // Two tables of one name in different schemas are different entries.
    expect(new Set(entries.map((e) => e.value)).size).toBe(3)
  })

  it('lists saved queries by file name, leaving out those no longer there', () => {
    const files = [
      { path: '/work/reports/monthly.sql', usedAt: 2, missing: false },
      { path: 'C:\\work\\old.sql', usedAt: 1, missing: false },
      { path: '/work/gone.sql', usedAt: 0, missing: true }
    ]
    expect(fileEntries({ ...base, files }).map((e) => e.label)).toEqual(['monthly.sql', 'old.sql'])
  })
})

describe('what shows', () => {
  const state: PaletteState = {
    ...base,
    tabs: [
      { id: 'a', title: 'Query 1', type: 'query' },
      { id: 'b', title: 'books', type: 'table' }
    ],
    focusedTabId: 'a',
    tables: [{ name: 'books', type: 'table' }],
    files: [{ path: '/work/monthly.sql', usedAt: 1, missing: false }]
  }

  it('before a search: the other tabs, then the commands, and no tables', () => {
    const groups = openingGroups(state)
    expect(groups.map((g) => g.label)).toEqual(['Open tabs', 'Commands'])
    expect(groups.flatMap((g) => g.entries).some((e) => e.target.kind === 'table')).toBe(false)
    // With no other tab, no empty group.
    expect(openingGroups(base).map((g) => g.label)).toEqual(['Commands'])
  })

  it('a search looks through everything, each entry with a value of its own', () => {
    const all = allEntries(state)
    expect(all.map((e) => e.target.kind)).toEqual(
      expect.arrayContaining(['table', 'tab', 'file', 'command'])
    )
    expect(new Set(all.map((e) => e.value)).size).toBe(all.length)
  })
})
