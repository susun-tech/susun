import { useState } from 'react'
import type { UpdateState } from '@shared/types'
import { Button } from '@renderer/components/ui'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger
} from '@renderer/components/ui-sdk/popover'
import { APPEAR } from '@renderer/lib/motion'
import { useUpdates } from '@renderer/store/updates'

const PILL = 'flex h-6 items-center rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap'

// A link to a version's release notes, which opens in the browser (the window's open handler).
export function ReleaseNotes({ version }: { version: string | null }): React.JSX.Element {
  return (
    <a
      href={`https://github.com/susun-tech/susun/releases/tag/v${version}`}
      target="_blank"
      rel="noreferrer"
      className="focus-ring mt-2 inline-block rounded-[3px] text-[12px] underline"
    >
      Release notes
    </a>
  )
}

// A tick box under a question about updates: whether new versions download by themselves.
export function AutoDownload({
  checked,
  onChange
}: {
  checked: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <label className="mt-2 flex items-center gap-1.5 text-[12px]">
      <input
        type="checkbox"
        className="size-3.5 accent-(--accent)"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      Download updates automatically
    </label>
  )
}

// What the user can do about an update: download one on offer (and every later one, if they tick
// the box), or restart into one downloaded. Either can wait (Later), which hides it until the next
// launch. `onDone` runs once a choice is made.
export function UpdateActions({
  state,
  onDone
}: {
  state: UpdateState
  onDone?: () => void
}): React.JSX.Element {
  const [always, setAlways] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const download = async (): Promise<void> => {
    if (always) await window.api.settings.set({ downloadUpdates: true })
    await window.api.updates.download()
  }
  const act = (action: () => Promise<void>): void => {
    setError(null)
    action().then(onDone, (err: Error) => setError(err.message))
  }
  return (
    <>
      {state.status === 'available' && <AutoDownload checked={always} onChange={setAlways} />}
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => act(() => window.api.updates.later())}>Later</Button>
        {state.status === 'available' ? (
          <Button variant="primary" onClick={() => act(download)}>
            Download
          </Button>
        ) : (
          <Button variant="primary" onClick={() => act(() => window.api.updates.install())}>
            Update now
          </Button>
        )}
      </div>
      {error && <p className="mt-2 text-[12px] text-danger select-text">{error}</p>}
    </>
  )
}

// The update's pill in a main window's top band: "Update ready" once one has downloaded, which
// opens what to do about it, and before that how far the download is. With `offer`, also "Update
// available" for a version found but not downloaded: the workspace has it, so a check never
// interrupts work there, while the connect screen asks in a card instead (UpdateOffer). Nothing
// shows otherwise, a failed check included (Settings says why).
export function UpdateBadge({ offer = false }: { offer?: boolean }): React.JSX.Element | null {
  const state = useUpdates((s) => s.state)
  if (!state) return null

  if (state.status === 'downloading') {
    return (
      <span role="status" className={`${PILL} bg-ink/10 text-muted`}>
        Downloading update… {state.percent}%
      </span>
    )
  }
  const shown = state.status === 'ready' || (state.status === 'available' && offer)
  return shown && !state.dismissed ? <UpdatePill state={state} /> : null
}

// A part of its own so that its popover is closed whenever it appears: kept in the badge, one left
// open as a download began elsewhere (in Settings, say) would open by itself once that was ready.
function UpdatePill({ state }: { state: UpdateState }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const available = state.status === 'available'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={`${PILL} focus-ring ${APPEAR} ${
          available
            ? 'bg-ink/10 text-ink hover:bg-ink/15'
            : 'bg-accent text-on-accent hover:brightness-110'
        }`}
      >
        {available ? 'Update available' : 'Update ready'}
      </PopoverTrigger>
      <PopoverContent align="end">
        <PopoverTitle>
          Susun {state.version} is {available ? 'available' : 'ready to install'}
        </PopoverTitle>
        <PopoverDescription>
          {available
            ? 'Download it now, and it installs when you quit Susun.'
            : 'It installs when you quit Susun. Update now restarts Susun to install it straight away.'}
        </PopoverDescription>
        <ReleaseNotes version={state.version} />
        <UpdateActions state={state} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
