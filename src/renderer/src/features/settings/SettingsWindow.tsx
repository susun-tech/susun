import { useEffect, useState } from 'react'
import type { Settings, UpdateState } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { Switch } from '@renderer/components/ui-sdk/switch'
import { FRAMELESS } from '@renderer/platform'
import { useUpdates } from '@renderer/store/updates'

// The Settings window's page (the window's URL ends in #settings). A change applies at once; there
// is no Save button. It follows changes made elsewhere, such as the save prompt's "Don't ask again".
export function SettingsWindow(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const updates = useUpdates((s) => s.state)

  useEffect(() => {
    let current = true
    window.api.settings.get().then(
      (loaded) => current && setSettings(loaded),
      (err: Error) => current && setError(err.message)
    )
    const stop = window.api.app.onSettingsChanged(setSettings)
    // Cmd+W closes this window; it has no tabs.
    const stopCommands = window.api.app.onCommand((command) => {
      if (command === 'close-tab') void window.api.app.closeWindow()
    })
    return () => {
      current = false
      stop()
      stopCommands()
    }
  }, [])

  const change = (changes: Partial<Settings>): void => {
    setError(null)
    window.api.settings.set(changes).catch((err: Error) => setError(err.message))
  }

  return (
    <div className="flex h-full flex-col bg-surface select-none">
      {/* On macOS the title shares the window's top band with the traffic lights. */}
      {FRAMELESS && (
        <h1 className="flex h-10 shrink-0 items-center justify-center font-semibold app-drag">
          Settings
        </h1>
      )}
      <main className="flex flex-col gap-3 px-6 pt-3 pb-6">
        <h2 className="text-[12px] text-muted">Query tabs</h2>
        <label className="flex items-start justify-between gap-6">
          <span>
            Ask to save a query tab’s SQL before closing it
            <span className="mt-0.5 block text-[12px] text-muted">
              Also when disconnecting, closing the window or quitting. When this is off, SQL that
              isn’t saved to a file is discarded without asking.
            </span>
          </span>
          <Switch
            checked={settings?.askToSaveQueries ?? false}
            disabled={!settings}
            onCheckedChange={(checked) => change({ askToSaveQueries: checked })}
            className="mt-0.5"
          />
        </label>

        <h2 className="mt-3 text-[12px] text-muted">Updates</h2>
        <label className="flex items-start justify-between gap-6">
          <span>
            Check for updates automatically
            <span className="mt-0.5 block text-[12px] text-muted">
              When Susun opens and every few hours, it asks GitHub for the latest version and tells
              you when there is a new one. Nothing about your connections is sent.
            </span>
          </span>
          <Switch
            checked={settings?.checkForUpdates === true}
            disabled={!settings || !updates?.supported}
            onCheckedChange={(checked) => change({ checkForUpdates: checked })}
            className="mt-0.5"
          />
        </label>
        <div className="flex items-start justify-between gap-6">
          <span>
            Susun {updates?.current}
            <span
              role="status"
              className={`mt-0.5 block text-[12px] select-text ${
                updates?.status === 'error' ? 'text-danger' : 'text-muted'
              }`}
            >
              {updates && describeUpdates(updates)}
            </span>
          </span>
          {updates?.status === 'available' ? (
            <Button
              onClick={() => {
                setError(null)
                window.api.updates.download().catch((err: Error) => setError(err.message))
              }}
            >
              Download
            </Button>
          ) : (
            <Button
              disabled={!updates?.supported || updates.status === 'checking'}
              onClick={() => {
                setError(null)
                window.api.updates.check().catch((err: Error) => setError(err.message))
              }}
            >
              Check now
            </Button>
          )}
        </div>
        {error && <p className="text-[12px] text-danger select-text">{error}</p>}
      </main>
    </div>
  )
}

// Where the updater is, in a line under the version.
function describeUpdates(updates: UpdateState): string {
  if (!updates.supported) return 'This copy can’t update itself: it isn’t an installed one.'
  switch (updates.status) {
    case 'checking':
      return 'Checking…'
    case 'available':
      return `${updates.version} is available.`
    case 'downloading':
      return `Downloading ${updates.version}… ${updates.percent}%`
    case 'ready':
      return `${updates.version} is ready, and installs when you quit Susun.`
    case 'error':
      return `Couldn’t check for updates: ${updates.error}`
    case 'idle': {
      if (updates.checkedAt === null) return 'Not checked yet.'
      const when = new Date(updates.checkedAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
      return `Up to date. Last checked ${when}.`
    }
  }
}
