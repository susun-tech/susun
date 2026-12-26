import type { SavedAccount, SavedConnection } from '@shared/types'
import { describe } from '@renderer/features/connect/draft'
import { dropRuns } from '@renderer/features/query/run'
import { useSession } from '@renderer/store/session'
import { settleSwitch, settleUnsaved } from './closing'

// The connection bar's actions. Those that leave the connection first ask about query tabs with
// unsaved SQL, since every tab closes.

export async function disconnect(): Promise<void> {
  if (await settleUnsaved('disconnect')) await useSession.getState().close()
}

// Connects again after the connection was lost, without waiting for it to be needed. Query tabs
// reconnect on their next run.
export async function reconnect(): Promise<void> {
  const session = useSession.getState().session
  if (!session) return
  try {
    await window.api.db.reconnect(session.connectionId)
  } catch (err) {
    await window.api.dialog.showError(
      `Couldn’t reconnect to ${session.name}`,
      (err as Error).message
    )
  }
}

// Disconnects and opens this connection's form on the connect screen, on the account it was
// connected as.
export async function editConnection(): Promise<void> {
  const session = useSession.getState().session
  if (!session || !(await settleUnsaved('disconnect'))) return
  const { savedId: id, name, config, accountId } = session
  // The saved connection as it is now, with all its accounts.
  const saved = id
    ? await window.api.connections.list().then(
        (list) => list.find((c) => c.id === id),
        () => undefined
      )
    : undefined
  await useSession.getState().close({
    connection: saved ? { ...saved, accountId: accountId ?? saved.accountId } : { name, config }
  })
}

// Logs the connection in as another of its saved connection's accounts, keeping every tab: query
// tabs reconnect as it on their next run. What the tabs read as the old account goes, since the
// new one may not be allowed to see it: table tabs read their rows again, and query tabs lose
// their results (a run still going is stopped, but for an AI's that logs in as an account of its
// own). If logging in fails, nothing changes.
export async function switchAccount(account: SavedAccount): Promise<boolean> {
  const session = useSession.getState().session
  if (!session) return false
  const { user, password } = account
  let moved: string[]
  try {
    moved = await window.api.db.switchAccount(session.connectionId, { user, password }, account.id)
  } catch (err) {
    await window.api.dialog.showError(
      `Couldn’t log in to ${session.name} as ${user || 'that account'}`,
      (err as Error).message
    )
    return false
  }
  dropRuns(moved)
  useSession.getState().accountSwitched(account, moved)
  return true
}

// Disconnects, back to the connect screen and its list of saved connections.
export async function showAllConnections(): Promise<void> {
  await disconnect()
}

// Connects to the saved connection, and only then leaves this one, so there's no blank moment on
// the connect screen. This one can still be worked in while that goes on, so its tabs are asked
// about after it, and a Cancel stays here. If connecting fails, this one closes anyway and the
// connect screen opens on the other one's form with the error. If the user has left this one by
// then, nothing more happens.
export async function switchConnection(target: SavedConnection): Promise<void> {
  const current = useSession.getState().session
  if (!current) return
  let connectionId: string
  try {
    connectionId = await window.api.db.connect(target.config, target.id, target.accountId)
  } catch (err) {
    const error = (err as Error).message
    if (await settleSwitch(current.connectionId)) {
      await useSession.getState().close({ connection: target, error })
    } else if (useSession.getState().session?.connectionId === current.connectionId) {
      await window.api.dialog.showError(`Couldn’t connect to ${target.name}`, error)
    }
    return
  }
  if (!(await settleSwitch(current.connectionId))) {
    await window.api.db.disconnect(connectionId)
    return
  }
  await useSession.getState().open({
    connectionId,
    name: target.name,
    type: target.config.type,
    detail: describe(target.config),
    config: target.config,
    savedId: target.id,
    accountId: target.accountId,
    accountCount: target.accounts.length
  })
  window.api.db.disconnect(current.connectionId).catch((err: Error) => {
    console.error('disconnect failed:', err.message)
  })
}
