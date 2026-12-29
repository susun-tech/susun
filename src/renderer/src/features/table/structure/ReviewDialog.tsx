import { useState } from 'react'
import { planScript, type DdlPlan } from '@shared/ddl'
import type { DbType } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { useTabs } from '@renderer/store/tabs'
import { SqlDialog } from '../SqlDialog'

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
  const script = plan && planScript(plan, type)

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
    <SqlDialog
      title={title}
      description={
        plan?.transaction
          ? 'This runs in one transaction: if a statement fails, nothing changes.'
          : 'This runs a statement at a time.'
      }
      script={script}
      notes={plan?.notes}
      error={error}
      onClose={() => {
        if (running) return
        setError(null)
        onClose()
      }}
    >
      <Button
        className="mr-auto"
        disabled={running}
        onClick={() => {
          if (script) useTabs.getState().openQuery(undefined, script)
          onClose()
        }}
      >
        Open in a query tab
      </Button>
      <Button disabled={running} onClick={onClose}>
        Cancel
      </Button>
      <Button variant="primary" disabled={running} onClick={() => void run()}>
        {running ? 'Running…' : type === 'sqlite' && plan?.foreignKeysOff ? 'Rebuild table' : 'Run'}
      </Button>
    </SqlDialog>
  )
}
