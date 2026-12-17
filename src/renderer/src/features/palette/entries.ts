// What the command palette lists, worked out from what is open: pure, so it is unit-tested.
import { MENU_COMMANDS, SETTINGS, shortcutText, type MenuCommand } from '@shared/commands'
import type { DbType, QueryFileEntry, TableInfo, TableRef } from '@shared/types'

// The sidebar's views, as its activity bar names them.
export const SIDEBAR_VIEWS = {
  tables: 'Tables',
  objects: 'Views and Routines',
  saved: 'Saved Queries',
  history: 'Recent Queries',
  ai: 'AI Activity'
} as const

export type PaletteCommand =
  | Exclude<MenuCommand, 'palette'>
  | 'settings'
  | 'run'
  | 'preview'
  | 'split-right'
  | 'maximize'
  | 'table-data'
  | 'table-structure'
  | 'table-diagram'
  | `show-${keyof typeof SIDEBAR_VIEWS}`
  | 'server-tools'
  | 'edit-connection'
  | 'disconnect'

// What choosing an entry does (carried out in actions.ts).
export type PaletteTarget =
  | { kind: 'command'; id: PaletteCommand }
  | { kind: 'tab'; tabId: string }
  | { kind: 'table'; table: TableInfo }
  | { kind: 'file'; path: string }

export interface PaletteEntry {
  // Unique among the entries.
  value: string
  label: string
  // Shown beside the label, muted: a table's schema, a file's folder.
  hint?: string
  // A command's shortcut, as people read it.
  shortcut?: string
  // More words that find it.
  keywords?: string[]
  target: PaletteTarget
}

// As much of a tab as the palette needs.
export interface PaletteTab {
  id: string
  title: string
  type: 'query' | 'table' | 'diagram' | 'server'
  // A query tab an AI app's SQL is in: its session only reads.
  ai?: boolean
  // A table tab's table (not while it is a table being made).
  table?: TableRef
}

export interface PaletteState {
  dbType: DbType
  mac: boolean
  tabs: PaletteTab[]
  focusedTabId?: string
  paneCount: number
  maximized: boolean
  tables: TableInfo[]
  files: QueryFileEntry[]
}

// The shortcuts of the commands no menu has (QueryTab.tsx and workspace/shortcuts.ts).
const RUN_KEYS = 'CmdOrCtrl+Enter'
const SPLIT_KEYS = 'CmdOrCtrl+\\'

function shownName(table: TableRef): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name
}

// The commands that apply now, in the order shown before anything is typed. One that doesn't
// apply (Run with no query tab) is left out rather than shown disabled.
export function commandEntries(state: PaletteState): PaletteEntry[] {
  const { mac } = state
  const focused = state.tabs.find((tab) => tab.id === state.focusedTabId)
  const query = focused?.type === 'query' ? focused : undefined
  const table = focused?.type === 'table' ? focused.table : undefined
  const entries: PaletteEntry[] = []
  const add = (
    id: PaletteCommand,
    label: string,
    accelerator?: string,
    keywords?: string[]
  ): void => {
    entries.push({
      value: `command:${id}`,
      label,
      ...(accelerator && { shortcut: shortcutText(accelerator, mac) }),
      ...(keywords && { keywords }),
      target: { kind: 'command', id }
    })
  }
  const menu = (id: Exclude<MenuCommand, 'palette'>, keywords?: string[]): void => {
    const { label, long, accelerator } = MENU_COMMANDS[id]
    add(id, long ?? label, accelerator, keywords)
  }

  if (query) {
    add('run', 'Run Query', RUN_KEYS, ['execute'])
    // As the Preview button: not for an AI app's tab, and MySQL's DDL can't be rolled back.
    if (!query.ai && state.dbType !== 'mysql')
      add('preview', 'Preview Changes', undefined, ['diagram'])
    menu('reformat', ['format', 'beautify', 'tidy'])
  }
  menu('new-query', ['tab', 'sql'])
  menu('open', ['file'])
  if (query) {
    menu('save')
    menu('save-as')
  }
  if (table) {
    const name = shownName(table)
    add('table-data', `Show Data of ${name}`, undefined, ['rows'])
    add('table-structure', `Show Structure of ${name}`, undefined, ['columns', 'indexes', 'design'])
    add('table-diagram', `Open ER Diagram of ${name}`, undefined, ['relations', 'foreign keys'])
  }
  if (focused) {
    add('split-right', 'Split Tab to the Right', SPLIT_KEYS, ['pane'])
    menu('close-tab')
  }
  if (state.paneCount > 1) {
    add('maximize', state.maximized ? 'Restore Panes' : 'Maximize Pane', undefined, ['zoom'])
  }
  for (const [id, label] of Object.entries(SIDEBAR_VIEWS)) {
    add(`show-${id as keyof typeof SIDEBAR_VIEWS}`, `Sidebar: ${label}`)
  }
  add('server-tools', 'Server Tools', undefined, ['processes', 'variables', 'users', 'status'])
  add('edit-connection', 'Edit Connection')
  add('disconnect', 'Disconnect', undefined, ['close connection'])
  add('settings', SETTINGS.label, SETTINGS.accelerator, ['preferences', 'options'])
  return entries
}

// The open tabs other than the one in front, in the order given.
export function tabEntries(state: PaletteState): PaletteEntry[] {
  return state.tabs
    .filter((tab) => tab.id !== state.focusedTabId)
    .map((tab) => ({
      value: `tab:${tab.id}`,
      label: tab.title,
      hint: 'Open tab',
      target: { kind: 'tab', tabId: tab.id }
    }))
}

// The connection's tables and views. A table in a schema is found by its name alone, or as
// schema.table.
export function tableEntries(state: PaletteState): PaletteEntry[] {
  return state.tables.map((table) => {
    const kind = table.type === 'view' ? 'View' : 'Table'
    return {
      value: `table:${JSON.stringify([table.schema ?? null, table.name])}`,
      label: table.name,
      hint: table.schema ? `${kind} in ${table.schema}` : kind,
      ...(table.schema && { keywords: [shownName(table)] }),
      target: { kind: 'table', table }
    }
  })
}

// The connection's saved queries that are still there, most recently used first as listed.
export function fileEntries(state: PaletteState): PaletteEntry[] {
  return state.files
    .filter((file) => !file.missing)
    .map((file) => {
      const cut = Math.max(file.path.lastIndexOf('/'), file.path.lastIndexOf('\\'))
      return {
        value: `file:${file.path}`,
        label: file.path.slice(cut + 1),
        hint: 'Saved query',
        target: { kind: 'file', path: file.path }
      }
    })
}

export interface PaletteGroup {
  label: string
  entries: PaletteEntry[]
}

// What shows before anything is typed: the other open tabs, then the commands. Tables and saved
// queries, which may be many, wait for a search.
export function openingGroups(state: PaletteState): PaletteGroup[] {
  return [
    { label: 'Open tabs', entries: tabEntries(state) },
    { label: 'Commands', entries: commandEntries(state) }
  ].filter((group) => group.entries.length > 0)
}

// Everything a search looks through.
export function allEntries(state: PaletteState): PaletteEntry[] {
  return [
    ...tableEntries(state),
    ...tabEntries(state),
    ...fileEntries(state),
    ...commandEntries(state)
  ]
}
