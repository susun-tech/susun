import { create } from 'zustand'
import type { UpdateState } from '@shared/types'

// The app's updater, as the main process last reported it (null until it has).
export const useUpdates = create<{ state: UpdateState | null }>(() => ({ state: null }))

// Reads the updater's state and follows its changes. Called once, before React renders.
export function followUpdates(): void {
  const set = (state: UpdateState): void => useUpdates.setState({ state })
  window.api.app.onUpdateChanged(set)
  window.api.updates
    .status()
    // A change that arrived first is newer.
    .then((state) => useUpdates.getState().state ?? set(state))
    .catch((err) => console.error('Reading the update state failed:', err))
}
