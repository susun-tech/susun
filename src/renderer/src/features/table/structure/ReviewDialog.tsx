import { useState } from 'react'
import { planScript, type DdlPlan } from '@shared/ddl'
import type { DbType } from '@shared/types'
import { Button } from '@renderer/components/ui'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@renderer/components/ui-sdk/dialog'
import { useTabs } from '@renderer/store/tabs'

// Shows the SQL a change to a table's structure will run, and runs it when asked. A failure is
// shown here, and the dialog stays open.
export function ReviewDialog({
  connectionId,
  type,
  plan,
  title,
  onClose,
  onDone
}: {
  connectionId: string
  type: DbType
  plan: DdlPlan | null
  title: string
  onClose: () => void
  onDone: () => void
}): React.JSX.Element {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const script = plan ? planScript(plan, type) : ''

  const run = async (): Promise<void> => {
    if (!plan) return
    setRunning(true)
    setError(null)
    try {
      await window.api.db.applyDdl(connectionId, plan)
      onDone()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRunning(false)
    }
  }

  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(open) => {
        if (!open && !running) {
          setError(null)
          onClose()
        }
      }}
    >
      {plan && (
        <DialogContent>
          <div className="flex max-h-[85vh] flex-col">
            <div className="border-b border-line px-5 pt-4 pb-3">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {plan.transaction
                  ? 'This runs in one transaction: if a statement fails, nothing changes.'
                  : 'This runs a statement at a time.'}
              </DialogDescription>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-3">
              {plan.notes.map((note) => (
                <p key={note} className="mb-2 text-[12px] text-muted">
                  {note}
                </p>
              ))}
              <pre
                aria-label="SQL to run"
                className="rounded-[5px] bg-sunken p-3 font-mono text-[12px] whitespace-pre-wrap select-text"
              >
                {script}
              </pre>
              {error && (
                <p role="alert" className="mt-3 text-[12px] text-danger select-text">
                  {error}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <Button
                className="mr-auto"
                disabled={running}
                onClick={() => {
                  useTabs.getState().openQuery(undefined, script)
                  onClose()
                }}
              >
                Open in a query tab
              </Button>
              <Button disabled={running} onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" disabled={running} onClick={() => void run()}>
                {running
                  ? 'Running…'
                  : type === 'sqlite' && plan.foreignKeysOff
                    ? 'Rebuild table'
                    : 'Run'}
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
