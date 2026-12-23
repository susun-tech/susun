import { APPEAR } from '@renderer/lib/motion'
import { useEffect, useState } from 'react'
import type { Settings } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { useUpdates } from '@renderer/store/updates'
import { USAGE_DETAIL } from './detail'

// A question of the connect screen's corner, like the one about updates: may Susun report that it
// is being used? It shows until answered, in a copy that can report, and only once the question
// about updates is out of the way, so there is one card at a time. Nothing is sent before a Yes.
export function UsageQuestion(): React.JSX.Element | null {
  const updatable = useUpdates((s) => s.state?.supported ?? false)
  const [available, setAvailable] = useState(false)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    // Without either answer, don't ask.
    window.api.usage.available().then(
      (can) => current && setAvailable(can),
      () => undefined
    )
    window.api.settings.get().then(
      (loaded) => current && setSettings(loaded),
      () => undefined
    )
    const stop = window.api.app.onSettingsChanged(setSettings)
    return () => {
      current = false
      stop()
    }
  }, [])

  if (!available || !settings || settings.usageReports !== null) return null
  if (updatable && settings.checkForUpdates === null) return null

  const choose = (usageReports: boolean): void => {
    window.api.settings.set({ usageReports }).catch((err: Error) => setError(err.message))
  }

  return (
    <section
      aria-labelledby="usage-question"
      className={`absolute right-4 bottom-4 z-10 w-72 rounded-[6px] bg-surface p-3 shadow-md ring-1 ring-line app-no-drag ${APPEAR}`}
    >
      <h2 id="usage-question" className="font-semibold">
        Share anonymous usage reports?
      </h2>
      <p className="mt-1 text-[12px] text-muted">
        They show how many people use Susun, and where. {USAGE_DETAIL} You can change this in
        Settings.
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
