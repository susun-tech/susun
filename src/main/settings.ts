// The app's settings, one row per key in susun.db's settings table (store.ts), with
// DEFAULT_SETTINGS for any not stored. A change is sent to every window.
import { BrowserWindow } from 'electron'
import type { AppEvents } from '@shared/api'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { store } from './store'

type Key = keyof Settings

function isKey(key: string): key is Key {
  return Object.hasOwn(DEFAULT_SETTINGS, key)
}

const isBoolean = (value: unknown): boolean => typeof value === 'boolean'
const isShortText = (value: unknown): boolean => typeof value === 'string' && value.length <= 500

// Whether a value is one the setting can have.
const VALID: Record<Key, (value: unknown) => boolean> = {
  askToSaveQueries: isBoolean,
  keepTabs: isBoolean,
  capitalizeKeywords: isBoolean,
  checkForUpdates: (value) => value === null || isBoolean(value),
  downloadUpdates: isBoolean,
  installUpdates: isBoolean,
  usageReports: (value) => value === null || isBoolean(value),
  aiAccess: isBoolean,
  chatProvider: (value) => value === 'anthropic' || value === 'openai' || value === 'custom',
  chatModelAnthropic: isShortText,
  chatModelOpenai: isShortText,
  chatModelCustom: isShortText,
  chatBaseUrl: isShortText
}

// Told of every change, in this process (the updater follows its setting).
const listeners = new Set<(settings: Settings) => void>()

export function onSettingsChanged(listener: (settings: Settings) => void): void {
  listeners.add(listener)
}

export function getSettings(): Settings {
  const settings = { ...DEFAULT_SETTINGS }
  const rows = store().prepare('select key, value from settings').all() as {
    key: string
    value: string
  }[]
  for (const { key, value } of rows) {
    if (!isKey(key)) continue
    const parsed: unknown = JSON.parse(value)
    // A value of the wrong type (from an older version, say) is left at its default.
    if (VALID[key](parsed)) Object.assign(settings, { [key]: parsed })
  }
  return settings
}

// Stores the changes, ignoring keys that aren't settings, and checking each value's type.
export function setSettings(changes: Partial<Settings>): Settings {
  const upsert = store().prepare(
    'insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value'
  )
  for (const [key, value] of Object.entries(changes)) {
    if (!isKey(key)) continue
    if (!VALID[key](value)) throw new Error(`Setting ${key} can't be ${JSON.stringify(value)}`)
    upsert.run(key, JSON.stringify(value))
  }
  const settings = getSettings()
  const channel: keyof AppEvents = 'app:settingsChanged'
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, settings)
  for (const listener of listeners) listener(settings)
  return settings
}
