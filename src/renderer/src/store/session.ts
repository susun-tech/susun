import { create } from 'zustand'
import type { ConnectionConfig, DbType, SavedAccount, SavedConnection } from '@shared/types'
import { keepTabs, reopened } from './kept'
import { useTabs } from './tabs'

// The open connection. App shows the connect screen while there is none.
export interface Session {
  connectionId: string
  name: string
  type: DbType
  // e.g. "shop on db.example.com:5432", or the SQLite file name.
  detail: string
  config: ConnectionConfig
  // The saved connection it is, if it is one, its account connected as, and how many accounts it
  // has (when more than one, the connection bar shows which it is).
  savedId?: string
  accountId?: string
  accountCount?: number
}

// What the connection form is filled in from: a saved connection, or (without an id) one that
// isn't saved, as `config` says.
export type ConnectionSource = Pick<SavedConnection, 'name' | 'config'> &
  Partial<
    Pick<SavedConnection, 'id' | 'accounts' | 'accountId' | 'aiAccess' | 'aiAccountId' | 'aiWrites'>
  >

// What the connect screen opens on after a connection closes: a connection's form (Edit
// Connection, or a switch to it that failed), with the error if connecting failed.
export interface ReturnTo {
  connection: ConnectionSource
  error?: string
}

interface SessionState {
  session: Session | null
  returnTo: ReturnTo | null
  // Whether the connection's own session has lost its connection. It reconnects when next used.
  lost: boolean
  // Goes up each time it reconnects, so that what failed to load from it can load again.
  reconnects: number
  // Goes up each time the connection logs in as another account. What the tabs read as the old
  // one is dropped, since the new one may not be allowed to see it (or may see more).
  accountSwitches: number
  // Goes up when Susun itself changes a table's rows (an import, a truncate), so table tabs read
  // their page again.
  dataChanges: number
  dataChanged: () => void
  // Goes up when Susun itself changes the schema (a table made or changed), so the Tables view
  // and table tabs read it again.
  schemaChanges: number
  schemaChanged: () => void
  // Shows the connection's workspace, with the tabs left open on it last time.
  open: (session: Session) => Promise<void>
  close: (returnTo?: ReturnTo) => Promise<void>
  // The connection now logs in as `account`, and so do the sessions `moved`
  // (`api.db.switchAccount`).
  accountSwitched: (account: SavedAccount, moved: string[]) => void
  connectionChanged: (connectionId: string, lost: boolean) => void
}

export const useSession = create<SessionState>()((set, get) => ({
  session: null,
  returnTo: null,
  lost: false,
  reconnects: 0,
  accountSwitches: 0,
  dataChanges: 0,

  dataChanged: () => set((s) => ({ dataChanges: s.dataChanges + 1 })),
  schemaChanges: 0,
  schemaChanged: () => set((s) => ({ schemaChanges: s.schemaChanges + 1 })),

  open: async (session) => {
    const kept = await window.api.tabs.take(session.connectionId).catch((err: Error) => {
      console.error('opening the kept tabs failed:', err.message)
      return null
    })
    // The connection this one replaces keeps its tabs, as they are by now.
    const { session: previous } = get()
    if (previous) void keepTabs(previous)
    useTabs.getState().reset()
    if (kept) useTabs.setState(reopened(kept))
    set({ session, returnTo: null, lost: false })
  },

  close: async (returnTo) => {
    const { session } = get()
    if (!session) return
    void keepTabs(session)
    set({ session: null, returnTo: returnTo ?? null, lost: false })
    useTabs.getState().reset()
    try {
      await window.api.db.disconnect(session.connectionId)
    } catch (err) {
      console.error('disconnect failed:', (err as Error).message)
    }
  },

  accountSwitched: (account, moved) => {
    const { session, reconnects, accountSwitches } = get()
    if (!session || session.config.type === 'sqlite') return
    const config = { ...session.config, user: account.user, password: account.password }
    // Another account may see other tables and other rows, so what was loaded loads again.
    set({
      session: { ...session, config, accountId: account.id },
      lost: false,
      reconnects: reconnects + 1,
      accountSwitches: accountSwitches + 1
    })
    useTabs.getState().forgetRows(moved)
  },

  connectionChanged: (connectionId, lost) => {
    const { session, reconnects, lost: wasLost } = get()
    if (session?.connectionId !== connectionId || lost === wasLost) return
    set({ lost, reconnects: lost ? reconnects : reconnects + 1 })
  }
}))
