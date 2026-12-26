import type { CloseReason, SaveChoice, Unsaved } from '@shared/api'
import { isDirty, saveTab } from '@renderer/features/query/files'
import { endSession } from '@renderer/features/query/run'
import { hasEdits, saveEdits } from '@renderer/features/table/edits'
import { keepTabs } from '@renderer/store/kept'
import { useSession } from '@renderer/store/session'
import { useTabs, type Tab } from '@renderer/store/tabs'

// Whether closing the tab would lose something: a query tab's unsaved SQL, or a table tab's
// changed rows or structure. A diagram has nothing to lose.
export function isUnsaved(tab: Tab): boolean {
  if (tab.type === 'diagram' || tab.type === 'server') return false
  return tab.type === 'query' ? isDirty(tab) : hasEdits(tab) || tab.design !== undefined
}

// Tells the app what the window has unsaved, as that changes.
export function followUnsaved(): void {
  let told: Unsaved = { tables: false, queries: false }
  useTabs.subscribe(({ tabs }) => {
    const dirty = tabs.filter(isUnsaved)
    const queries = dirty.some((t) => t.type === 'query')
    const tables = dirty.some((t) => t.type !== 'query')
    if (tables === told.tables && queries === told.queries) return
    told = { tables, queries }
    void window.api.app.setUnsaved(told)
  })
}

// Saves it: the SQL to its file, or the rows to the table. Resolves to whether it did. A change
// to a table's structure isn't run without the user seeing its SQL, so Save shows the tab's
// Structure view instead, and the tab stays open.
function saveChanges(tab: Tab): Promise<boolean> {
  if (tab.type === 'diagram' || tab.type === 'server') return Promise.resolve(true)
  if (tab.type === 'table' && tab.design) {
    useTabs.getState().activate(tab.id)
    useTabs.getState().updateTable(tab.id, { view: 'structure' })
    return Promise.resolve(false)
  }
  return tab.type === 'query' ? saveTab(tab.id) : saveEdits(tab.id)
}

// Only one save prompt at a time: a second Cmd+W, or a disconnect while one is asking, is ignored.
let asking: Promise<boolean> | null = null

async function oneAtATime(ask: () => Promise<boolean>): Promise<boolean> {
  if (asking) return false
  asking = ask()
  try {
    return await asking
  } finally {
    asking = null
  }
}

// Which of the tabs to ask about before they close: those with unsaved changes, but not a query
// tab's SQL if the user turned that off in Settings. Changes to a table are always asked about.
async function toAskAbout(tabs: Tab[]): Promise<Tab[]> {
  const unsaved = tabs.filter(isUnsaved)
  if (!unsaved.some((t) => t.type === 'query')) return unsaved
  const { askToSaveQueries } = await window.api.settings.get()
  return askToSaveQueries ? unsaved : unsaved.filter((t) => t.type !== 'query')
}

const confirmSave = (tabs: Tab[], reason: CloseReason): Promise<SaveChoice> =>
  window.api.app.confirmSave(
    tabs.map((t) => t.title),
    reason,
    tabs.every((t) => t.type === 'query')
  )

// Closes a tab and its session, first asking whether to save what is unsaved in it. Resolves to
// whether it closed: not if the user cancelled, or chose Save and then cancelled the Save dialog.
export function closeTab(connectionId: string, tabId: string): Promise<boolean> {
  return oneAtATime(async () => {
    const tab = useTabs.getState().tabs.find((t) => t.id === tabId)
    if (!tab) return false
    if ((await toAskAbout([tab])).length > 0) {
      const choice = await confirmSave([tab], 'close-tab')
      if (choice === 'cancel') return false
      if (choice === 'save' && !(await saveChanges(tab))) return false
    }
    endSession(connectionId, tabId)
    useTabs.getState().close(tabId)
    return true
  })
}

// Asks once about all the tabs with unsaved changes, and saves them if the user chooses Save All,
// showing each one as its Save dialog opens. Resolves to whether the tabs may close.
async function settle(tabs: Tab[], reason: CloseReason): Promise<boolean> {
  const dirty = await toAskAbout(tabs)
  if (dirty.length === 0) return true
  const choice = await confirmSave(dirty, reason)
  if (choice !== 'save') return choice === 'discard'
  for (const tab of dirty) {
    useTabs.getState().activate(tab.id)
    if (!(await saveChanges(tab))) return false
  }
  return true
}

// Closes several tabs and their sessions (a tab's Close others and Close to the right), first
// asking once about those with unsaved changes. Resolves to whether they closed: none do if the
// user cancelled, or chose Save and then cancelled a Save dialog.
export function closeTabs(connectionId: string, tabIds: string[]): Promise<boolean> {
  return oneAtATime(async () => {
    const tabs = useTabs.getState().tabs.filter((t) => tabIds.includes(t.id))
    if (!(await settle(tabs, 'close-tab'))) return false
    for (const tab of tabs) {
      endSession(connectionId, tab.id)
      useTabs.getState().close(tab.id)
    }
    return true
  })
}

// The window's close, while it is being settled.
let closingWindow: Promise<boolean> | null = null

// `settleUnsaved` for the window closing, which is never refused because a prompt is up: that would
// say the user had cancelled, and stop the quit. It may come then without a key pressed, when macOS
// is ready for Update now (src/main/updater.ts). It waits for a tab's prompt to be answered, and
// shares the answer to the window's own.
export function settleWindow(): Promise<boolean> {
  closingWindow ??= (async () => {
    try {
      while (asking) await asking.catch(() => false)
      return await settleUnsaved('close-window')
    } finally {
      closingWindow = null
    }
  })()
  return closingWindow
}

// Before every tab closes (disconnecting, switching, or the window closing): keeps the tabs, which
// come back the next time the connection is connected to, and asks once about all those with
// unsaved changes that don't. Query tabs come back with their SQL, so they are asked about only
// when the tabs couldn't be kept or the setting is off; changes to a table's rows or structure
// don't, since the table may have changed by then. Resolves to whether the tabs may close.
export function settleUnsaved(reason: Exclude<CloseReason, 'close-tab'>): Promise<boolean> {
  return oneAtATime(async () => {
    const { session } = useSession.getState()
    const kept = session !== null && (await keepTabs(session))
    const { tabs } = useTabs.getState()
    if (!(await settle(kept ? tabs.filter((t) => t.type !== 'query') : tabs, reason))) return false
    // As they are after the question, which may have been up for a while.
    if (kept) await keepTabs(session)
    return true
  })
}
