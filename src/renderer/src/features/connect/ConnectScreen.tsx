import { useEffect, useState } from 'react'
import type { ConnectionConfig, SavedConnection } from '@shared/types'
import { SettingsIcon } from '@renderer/components/icons'
import { Logo } from '@renderer/components/Logo'
import { MainArea, SidePanel } from '@renderer/components/SidePanel'
import { Button, DbMark } from '@renderer/components/ui'
import { UpdateBadge } from '@renderer/features/updates/UpdateBadge'
import { UpdateOffer } from '@renderer/features/updates/UpdateOffer'
import { UpdateQuestion } from '@renderer/features/updates/UpdateQuestion'
import { UsageQuestion } from '@renderer/features/usage/UsageQuestion'
import { FRAMELESS } from '@renderer/platform'
import { useSession } from '@renderer/store/session'
import { ConnectionFields } from './ConnectionFields'
import {
  currentAccount,
  defaultName,
  describe,
  draftFromSaved,
  emptyDraft,
  toConfig,
  toSaveInput,
  type Draft
} from './draft'

type Busy = 'test' | 'connect' | 'save' | 'delete'

// The saved connection being connected to, and which of its accounts.
interface SavedTarget {
  id: string
  accountId?: string
  accountCount: number
}

// What the status line says while an action runs. The buttons keep their labels, so they don't
// change width and move the ones beside them.
const BUSY_TEXT: Record<Busy, string> = {
  connect: 'Connecting…',
  test: 'Testing the connection…',
  save: 'Saving…',
  delete: 'Deleting…'
}

interface Status {
  kind: 'busy' | 'note' | 'ok' | 'error'
  text: string
}

const STATUS_COLOURS: Record<Status['kind'], string> = {
  busy: 'text-muted',
  note: 'text-muted',
  ok: 'text-ok',
  error: 'text-danger'
}

export function ConnectScreen(): React.JSX.Element {
  const [saved, setSaved] = useState<SavedConnection[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  // After Edit Connection, or a failed switch, it opens on that connection's form.
  const [draft, setDraft] = useState<Draft>(() => {
    const returnTo = useSession.getState().returnTo
    return returnTo ? draftFromSaved(returnTo.connection) : emptyDraft()
  })
  const [busy, setBusy] = useState<Busy | null>(null)
  const [status, setStatus] = useState<Status | null>(() => {
    const error = useSession.getState().returnTo?.error
    return error ? { kind: 'error', text: error } : null
  })
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [listVersion, setListVersion] = useState(0)
  const openSession = useSession((s) => s.open)

  // The form and status above have taken it.
  useEffect(() => {
    useSession.setState({ returnTo: null })
  }, [])

  // Loads the saved list, and loads it again whenever a save or delete bumps listVersion.
  useEffect(() => {
    let current = true
    window.api.connections.list().then(
      (list) => {
        if (!current) return
        setSaved(list)
        setListError(null)
      },
      (err: Error) => current && setListError(err.message)
    )
    return () => {
      current = false
    }
  }, [listVersion])

  const reloadList = (): void => setListVersion((n) => n + 1)

  const parsed = toConfig(draft)
  const name = draft.name.trim() || ('config' in parsed ? defaultName(parsed.config) : '')

  const edit = (next: Draft): void => {
    setDraft(next)
    setStatus(null)
    setConfirmingDelete(false)
  }

  // Runs one form action, showing its outcome (or its error) under the buttons.
  const run = async (kind: Busy, action: () => Promise<Status | void>): Promise<void> => {
    setBusy(kind)
    setStatus({ kind: 'busy', text: BUSY_TEXT[kind] })
    try {
      const outcome = await action()
      setStatus(outcome ?? null)
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const configOrThrow = (): ConnectionConfig => {
    if ('error' in parsed) throw new Error(parsed.error)
    return parsed.config
  }

  const connect = async (
    config: ConnectionConfig,
    connectionName: string,
    saved: SavedTarget | undefined
  ): Promise<void> => {
    const connectionId = await window.api.db.connect(config, saved?.id, saved?.accountId)
    await openSession({
      connectionId,
      name: connectionName,
      type: config.type,
      detail: describe(config),
      config,
      savedId: saved?.id,
      accountId: saved?.accountId,
      accountCount: saved?.accountCount
    })
  }

  // The form's saved connection, on its current account.
  const draftTarget = (): SavedTarget | undefined =>
    draft.id
      ? {
          id: draft.id,
          accountId: draft.type === 'sqlite' ? undefined : currentAccount(draft).id,
          accountCount: draft.type === 'sqlite' ? 0 : draft.accounts.length
        }
      : undefined

  const test = (): Promise<void> =>
    run('test', async () => {
      const id = await window.api.db.connect(configOrThrow())
      await window.api.db.disconnect(id)
      return { kind: 'ok', text: 'Connection succeeded.' }
    })

  const save = (): Promise<void> =>
    run('save', async () => {
      const result = await window.api.connections.save(toSaveInput(draft, name, configOrThrow()))
      // New accounts now have ids. (A SQLite connection's are left as they were, unsaved.)
      setDraft((d) => ({
        ...d,
        id: result.id,
        name: result.name,
        accounts: d.accounts.map((a, i) => ({ ...a, id: result.accounts[i]?.id ?? a.id }))
      }))
      reloadList()
      return { kind: 'ok', text: `Saved “${result.name}”.` }
    })

  // The first click asks for confirmation, the second deletes.
  const remove = (): void => {
    const id = draft.id
    if (!id) return
    if (!confirmingDelete) {
      setConfirmingDelete(true)
      setStatus({
        kind: 'note',
        text: 'Its open tabs, with any SQL not saved to a file, and its query history go too.'
      })
      return
    }
    void run('delete', async () => {
      await window.api.connections.remove(id)
      setDraft(emptyDraft())
      setConfirmingDelete(false)
      reloadList()
      return { kind: 'ok', text: `Deleted “${name}”.` }
    })
  }

  return (
    <div className="flex h-full">
      <SidePanel
        id="connections"
        side="left"
        resizeLabel="Resize the saved connections list"
        inBand
      >
        {/* On macOS the logo shares the window's top band with the traffic lights (frameless). */}
        <h1
          className={
            FRAMELESS
              ? 'flex h-10 shrink-0 items-center pr-4 pl-23 app-drag'
              : 'flex px-4 pt-4 pb-3'
          }
        >
          <Logo />
        </h1>
        <h2 className="px-4 pb-1.5 text-[12px] text-muted frameless:app-drag frameless:pt-2">
          Saved connections
        </h2>
        <div className="min-h-0 overflow-y-auto">
          {listError && <p className="px-4 text-[12px] text-danger">{listError}</p>}
          {saved?.length === 0 && (
            <p className="px-4 text-[12px] text-muted">
              None yet. Fill in the form and choose Save to keep a connection here.
            </p>
          )}
          <ul>
            {saved?.map((c) => {
              const selected = c.id === draft.id
              const detail = describe(c.config)
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    data-db={c.config.type}
                    aria-current={selected || undefined}
                    title="Double-click to connect"
                    onClick={() => edit(draftFromSaved(c))}
                    onDoubleClick={() =>
                      void run('connect', () =>
                        connect(c.config, c.name, {
                          id: c.id,
                          accountId: c.accountId,
                          accountCount: c.accounts.length
                        })
                      )
                    }
                    className={`focus-ring flex w-full items-start gap-2.5 px-4 py-1.5 text-left ${
                      selected
                        ? 'bg-surface shadow-[inset_2px_0_0_var(--accent)]'
                        : 'hover:bg-surface/60'
                    }`}
                  >
                    <DbMark type={c.config.type} className="mt-1.5" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{c.name}</span>
                      {detail !== c.name && (
                        <span className="block truncate text-[12px] text-muted">{detail}</span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="flex-1 frameless:app-drag" />
        <div className="border-t border-line p-3">
          <Button className="flex w-full" onClick={() => edit(emptyDraft())}>
            New connection
          </Button>
          <button
            type="button"
            onClick={() => void window.api.app.openSettings()}
            className="focus-ring mt-2 flex h-7 w-full items-center gap-2 rounded-[5px] px-2 text-left text-muted hover:bg-ink/5 hover:text-ink"
          >
            <SettingsIcon />
            Settings
          </button>
        </div>
      </SidePanel>

      <MainArea className="relative flex flex-col bg-surface">
        {/* The rest of the top band, which drags the window like a title bar. Nothing shows where it
            ends, so the blank space around the form does too: beside it (over the form's scroller,
            which still gets the wheel, but for its scroll bar), and its heading. What scrolls must
            not be marked no-drag here: Electron counts the part scrolled out of sight as well, and
            the band would stop dragging where it is behind it. */}
        {FRAMELESS && (
          <>
            <div className="h-10 shrink-0 app-drag" />
            <div className="pointer-events-none absolute top-10 right-4 bottom-0 left-[560px] app-drag" />
          </>
        )}
        {/* Over the band's right end, where the workspace has it too. */}
        <div className="absolute top-2 right-3 z-10 app-no-drag">
          <UpdateBadge />
        </div>
        <UpdateQuestion />
        <UsageQuestion />
        <UpdateOffer />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <form
            data-db={draft.type}
            className="flex max-w-[560px] flex-col gap-6 px-10 py-8 frameless:pt-0"
            onSubmit={(e) => {
              e.preventDefault()
              void run('connect', () => connect(configOrThrow(), name, draftTarget()))
            }}
          >
            <h2 className="truncate text-[15px] font-semibold frameless:-mx-10 frameless:px-10 frameless:pt-2 frameless:app-drag">
              {draft.id ? draft.name || name : 'New connection'}
            </h2>

            <ConnectionFields
              draft={draft}
              namePlaceholder={name || 'My database'}
              onChange={edit}
            />

            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Button type="submit" variant="primary" disabled={busy !== null}>
                  Connect
                </Button>
                <Button onClick={() => void test()} disabled={busy !== null}>
                  Test connection
                </Button>
                <Button onClick={() => void save()} disabled={busy !== null}>
                  Save
                </Button>
                {draft.id && (
                  <Button
                    variant="danger"
                    className="ml-auto"
                    onClick={remove}
                    disabled={busy !== null}
                  >
                    {confirmingDelete ? 'Click again to delete' : 'Delete'}
                  </Button>
                )}
              </div>
              <StatusLine status={status} />
            </div>
          </form>
        </div>
      </MainArea>
    </div>
  )
}

// The outcome of the last action, or what is running. An error's first paragraph says what went
// wrong; any after it are detail, such as the driver's own message (see src/main/db/errors.ts).
// It always takes at least a line, so the form doesn't move when it appears.
function StatusLine({ status }: { status: Status | null }): React.JSX.Element {
  const [summary, ...detail] = status?.text.split('\n\n') ?? []
  return (
    <div role="status" className="min-h-[1.4em] text-[12px] break-words select-text">
      {status && <p className={STATUS_COLOURS[status.kind]}>{summary}</p>}
      {detail.length > 0 && (
        <p className="mt-1 font-mono text-[11px] whitespace-pre-wrap text-muted">
          {detail.join('\n\n')}
        </p>
      )}
    </div>
  )
}
