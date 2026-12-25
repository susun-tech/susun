import { APPEAR } from '@renderer/lib/motion'
import { useUpdates } from '@renderer/store/updates'
import { ReleaseNotes, UpdateActions } from './UpdateBadge'
import { afterDownload } from './words'

// A new version found, offered in a card in the connect screen's corner, where nothing is under
// way to interrupt: download it now, or later. In a workspace only the top band's pill says so.
export function UpdateOffer(): React.JSX.Element | null {
  const state = useUpdates((s) => s.state)
  if (state?.status !== 'available' || state.dismissed) return null
  return (
    <section
      aria-labelledby="update-offer"
      className={`absolute right-4 bottom-4 z-10 w-92 rounded-[6px] bg-surface p-3 shadow-md ring-1 ring-line app-no-drag ${APPEAR}`}
    >
      <h2 id="update-offer" className="font-semibold">
        Susun {state.version} is available
      </h2>
      <p className="mt-1 text-[12px] text-muted">
        You have {state.current}. {afterDownload(state)}
      </p>
      <ReleaseNotes version={state.version} />
      <UpdateActions state={state} />
    </section>
  )
}
