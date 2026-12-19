import { create } from 'zustand'
import type { Statement } from '@shared/split'
import type { DbType } from '@shared/types'
import { useSession } from '@renderer/store/session'
import { useTabs } from '@renderer/store/tabs'

// Previewing a query tab's script: what it would do to the tables, drawn as a diagram
// (features/diagram/PreviewTab.tsx). The main process runs it in a transaction and rolls it back
// (src/main/preview.ts), so nothing it does is kept.

// The previews under way: each tab's, by the id to cancel it with.
export const usePreviews = create<{ running: Record<string, string> }>()(() => ({ running: {} }))

// How a preview ended, for the tab's status line, when it opened no preview tab. `statement` is
// the one the database refused.
export interface PreviewNote {
  text: string
  failed: boolean
  statement?: Statement
}

// The server connections the user has agreed to try scripts on, in this window.
const agreed = new Set<string>()

// A script on a server takes real locks while it runs, so the first preview there asks.
async function allowed(connectionId: string, type: DbType): Promise<boolean> {
  if (type === 'sqlite' || agreed.has(connectionId)) return true
  const name = useSession.getState().session?.name ?? 'this database'
  const yes = await window.api.dialog.confirm(
    `Try this script on ${name}?`,
    'Susun runs it in a transaction on a connection of its own, reads the tables, then rolls ' +
      'all of it back. While it runs it holds the locks the script takes, which other sessions ' +
      'wait for; it gives up itself after 3 seconds of waiting for one.\n\n' +
      'A rollback doesn’t give back sequence numbers the script used, or undo what it does ' +
      'outside the database.',
    'Preview'
  )
  if (yes) agreed.add(connectionId)
  return yes
}

const count = (n: number, one: string): string =>
  `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

// Previews the statements, and opens a preview tab beside the query's. Resolves to a note when
// there is nothing to open: the script failed, changes no table, or was cancelled. `asked` says
// the user has already agreed to this one (an AI app's preview asks each time itself).
export async function previewStatements(
  connectionId: string,
  type: DbType,
  tabId: string,
  title: string,
  statements: Statement[],
  asked = false
): Promise<PreviewNote | null> {
  if (!statements.length) return { text: 'There is nothing to preview.', failed: false }
  if (usePreviews.getState().running[tabId]) return null
  if (!asked && !(await allowed(connectionId, type))) return null
  const id = crypto.randomUUID()
  usePreviews.setState((s) => ({ running: { ...s.running, [tabId]: id } }))
  try {
    const result = await window.api.db.previewScript(
      id,
      connectionId,
      statements.map((s) => s.sql),
      asked
    )
    if ('cancelled' in result) return { text: 'The preview was cancelled.', failed: false }
    if ('failed' in result) {
      const statement = statements[result.failed.statement]
      return {
        text: `Statement ${result.failed.statement + 1} failed, on line ${statement.line}: ${result.failed.message}`,
        failed: true,
        statement
      }
    }
    const { preview, ran, left } = result
    const changed = preview.after[0] ?? preview.before[0]
    if (!changed) {
      return {
        text: `${count(ran, 'statement')} ran and changed no table. Rolled back.`,
        failed: false
      }
    }
    useTabs.getState().openPreview(changed.table, {
      sourceId: tabId,
      of: title,
      how:
        `${count(ran, 'statement')} ran in a transaction that was rolled back.` +
        (left ? ' The script’s own BEGIN and COMMIT were left out.' : ''),
      mode: 'changes',
      data: preview,
      made: Date.now()
    })
    return null
  } catch (err) {
    return { text: (err as Error).message, failed: true }
  } finally {
    usePreviews.setState((s) => {
      const { [tabId]: _done, ...running } = s.running
      return { running }
    })
  }
}

export function cancelPreview(tabId: string): void {
  const id = usePreviews.getState().running[tabId]
  if (id) void window.api.db.cancelPreview(id)
}
