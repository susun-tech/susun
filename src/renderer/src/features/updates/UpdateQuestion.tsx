import { APPEAR } from '@renderer/lib/motion'
import { useEffect, useState } from 'react'
import type { Settings } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { useUpdates } from '@renderer/store/updates'

// The first launch's question, a card in the connect screen's corner: may Susun check for updates?
// It shows until answered, in a build that can update itself; nothing is checked before then.
// Either answer is kept, and Settings changes it.
export function UpdateQuestion(): React.JSX.Element | null {
  const supported = useUpdates((s) => s.state?.supported ?? false)
  const [answer, setAnswer] = useState<Settings['checkForUpdates'] | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    window.api.settings.get().then(
      (settings) => current && setAnswer(settings.checkForUpdates),
      // Without the settings, don't ask.
      () => undefined
    )
    const stop = window.api.app.onSettingsChanged((settings) => setAnswer(settings.checkForUpdates))
    return () => {
      current = false
      stop()
    }
  }, [])

  if (!supported || answer !== null) return null

  const choose = (checkForUpdates: boolean): void => {
    window.api.settings.set({ checkForUpdates }).catch((err: Error) => setError(err.message))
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
        one. Nothing downloads until you say so, and nothing about your connections is sent. You can
        change this in Settings.
      </p>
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
