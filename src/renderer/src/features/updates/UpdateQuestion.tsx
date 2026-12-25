import { APPEAR } from '@renderer/lib/motion'
import { useEffect, useState } from 'react'
import type { Settings } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { useUpdates } from '@renderer/store/updates'

// The first launch's question, a card in the connect screen's corner: may Susun check for updates?
// And, with a yes, download what it finds? A no ignores that box. The card
// shows until answered, in a build that can update itself; nothing is checked before then.
// Either answer is kept, and Settings changes it.
export function UpdateQuestion(): React.JSX.Element | null {
  const supported = useUpdates((s) => s.state?.supported ?? false)
  const [settings, setSettings] = useState<Settings | null>(null)
  // The box, once it has been clicked here. Until then it shows the setting, which the Settings
  // window can change while this card is up.
  const [ticked, setTicked] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    window.api.settings.get().then(
      (loaded) => current && setSettings(loaded),
      // Without the settings, don't ask.
      () => undefined
    )
    const stop = window.api.app.onSettingsChanged(setSettings)
    return () => {
      current = false
      stop()
    }
  }, [])

  if (!supported || settings?.checkForUpdates !== null) return null
  const download = ticked ?? settings.downloadUpdates

  const choose = (checkForUpdates: boolean): void => {
    window.api.settings
      .set(checkForUpdates ? { checkForUpdates, downloadUpdates: download } : { checkForUpdates })
      .catch((err: Error) => setError(err.message))
  }

  return (
    <section
      aria-labelledby="update-question"
      className={`absolute right-4 bottom-4 z-10 w-72 rounded-[6px] bg-surface p-3 shadow-md ring-1 ring-line app-no-drag ${APPEAR}`}
    >
      <h2 id="update-question" className="font-semibold">
        Check for updates automatically?
      </h2>
      <p className="mt-1 text-[12px] text-muted">
        Susun would ask GitHub for the latest version now and then, and tell you when there is a new
        one. Nothing about your connections is sent, and nothing downloads until you say so, unless
        you tick the box. You can change this in Settings.
      </p>
      <label className="mt-2 flex items-center gap-1.5 text-[12px]">
        <input
          type="checkbox"
          className="size-3.5 accent-(--accent)"
          checked={download}
          onChange={(e) => setTicked(e.target.checked)}
        />
        Download updates automatically
      </label>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => choose(false)}>No</Button>
        <Button variant="primary" onClick={() => choose(true)}>
          Yes
        </Button>
      </div>
      {error && <p className="mt-2 text-[12px] text-danger select-text">{error}</p>}
    </section>
  )
}
