import { TrashIcon } from '@renderer/components/icons'
import { IconButton } from '@renderer/components/ui'
import { ranWhen } from '@renderer/features/sidebar/format'
import { useAgent } from '@renderer/store/agent'

// The sidebar's AI activity view: what AI apps have done in this window since it opened, newest
// first, each with the SQL it ran and how it went. It is the user's record of the AI's doings,
// so its text can be selected and copied.
export function AgentActivity(): React.JSX.Element {
  const activity = useAgent((s) => s.activity)
  const clear = useAgent((s) => s.clear)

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
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {activity.length === 0 && (
          <p className="px-3 text-[12px] text-muted">
            What an AI app does in this window shows up here. Turn on AI access in Settings to let
            one connect. It can read the connected database and open tabs, and can’t change
            anything.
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
