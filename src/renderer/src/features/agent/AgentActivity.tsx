import { useEffect, useState } from 'react'
import { readOnlyAccountSql } from '@shared/aiAccount'
import type { AiAccessState } from '@shared/types'
import { TrashIcon } from '@renderer/components/icons'
import { Button, IconButton, SwapLabel } from '@renderer/components/ui'
import { ranWhen } from '@renderer/features/sidebar/format'
import { useAgent } from '@renderer/store/agent'
import { useSession } from '@renderer/store/session'

// The sidebar's AI activity view: what AI apps have done in this window since it opened, newest
// first, each with the SQL it ran and how it went. It is the user's record of the AI's doings,
// so its text can be selected and copied. Above the list it says which account the AI's queries
// log in as (or that AI apps may not read this database), how to give it one that can only read,
// and whether an AI may ask to make changes.
export function AgentActivity(): React.JSX.Element {
  const activity = useAgent((s) => s.activity)
  const clear = useAgent((s) => s.clear)
  const connectionId = useSession((s) => s.session?.connectionId)
  const config = useSession((s) => s.session?.config)
  // Undefined until read. Read again with each thing the AI does, as it is cheap.
  const [access, setAccess] = useState<{ of: string; state: AiAccessState }>()
  const count = useAgent((s) => s.count)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!connectionId) return
    let current = true
    window.api.db.aiAccess(connectionId).then(
      (state) => current && setAccess({ of: connectionId, state }),
      () => undefined
    )
    return () => {
      current = false
    }
  }, [connectionId, count])

  const known = access && access.of === connectionId ? access.state : undefined
  const sql =
    config && config.type !== 'sqlite' ? readOnlyAccountSql(config.type, config.database) : null
  const copy = (): void => {
    if (!sql) return
    void navigator.clipboard.writeText(sql).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <section aria-label="AI activity" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-muted uppercase">
          AI activity
        </h2>
        <IconButton label="Clear AI activity" disabled={activity.length === 0} onClick={clear}>
          <TrashIcon />
        </IconButton>
      </div>
      {known && config && config.type !== 'sqlite' && (
        <div
          role="note"
          aria-label="The AI’s account"
          className="mx-2 mb-2 flex flex-col items-start gap-1.5 rounded-[6px] border border-line px-2.5 py-2 text-[12px]"
        >
          {known.mode === 'account' ? (
            <p className="select-text">
              AI queries log in as <span className="font-medium">{known.user || 'no user'}</span>,
              the account this connection keeps for AI access.
            </p>
          ) : (
            <>
              {known.mode === 'own' ? (
                <p className="select-text">
                  AI queries log in as your account
                  {config.user && (
                    <>
                      , <span className="font-medium">{config.user}</span>
                    </>
                  )}
                  . They are read-only, but an account that can only read is the stronger limit: add
                  one to this connection (Edit connection) and choose it under “AI access uses”.
                </p>
              ) : (
                <p className="select-text">
                  AI apps can’t read this database.{' '}
                  {known.mode === 'unsaved'
                    ? 'To let them, save this connection (Edit connection) and choose an account under “AI access uses”.'
                    : 'To let them, choose an account under “AI access uses” (Edit connection), best one that can only read.'}
                </p>
              )}
              <Button
                tooltip="SQL an admin runs to make an account that can only read. Read it and set a password first."
                onClick={copy}
              >
                <SwapLabel swapped={copied} label="Copy SQL to make one" other="Copied" />
              </Button>
            </>
          )}
        </div>
      )}
      {known?.writes && (
        <p className="px-3 pb-2 text-[12px] text-muted select-text">
          An AI may ask to make changes here. Each one waits for you to read it and press Run.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {activity.length === 0 && (
          <p className="px-3 text-[12px] text-muted">
            What an AI app does in this window shows up here. Turn on AI access in Settings to let
            one connect. It can read the connected database and open tabs, and can’t change anything
            without you.
          </p>
        )}
        <ul aria-label="AI activity">
          {activity.map((a) => (
            <li key={a.id} className="flex flex-col gap-0.5 border-b border-line/60 px-3 py-1.5">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{a.title}</span>
                <span className="shrink-0 text-[11px] text-muted tabular-nums">
                  {ranWhen(a.at)}
                </span>
              </span>
              {a.detail && (
                <code
                  title={a.detail.slice(0, 2000)}
                  className="line-clamp-3 font-mono text-[11px] break-words whitespace-pre-wrap text-muted select-text"
                >
                  {a.detail}
                </code>
              )}
              <span
                className={`text-[11px] select-text ${a.status === 'failed' ? 'text-danger' : 'text-muted'}`}
              >
                {a.status === 'running' ? 'Running…' : (a.outcome ?? 'Done')}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
