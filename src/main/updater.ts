// The updater's state, apart from Electron so it can be tested: what the update library reports
// (`Updater`, the part of electron-updater's that is used) becomes an `UpdateState`, and each change
// is passed on. updates.ts gives it the real library, the settings and the windows.
import type { UpdateState } from '@shared/types'

// electron-updater's events, by name, with what each listener is given.
export interface UpdaterEvents {
  'update-available': { version: string }
  'update-not-available': unknown
  'download-progress': { percent: number }
  'update-downloaded': { version: string }
  error: Error
}

export interface Updater {
  // Resolves once the check is done; a failure also arrives as an 'error' event.
  checkForUpdates(): Promise<unknown>
  // Downloads the version the last check found; a failure also arrives as an 'error' event.
  downloadUpdate(): Promise<unknown>
  on<E extends keyof UpdaterEvents>(event: E, listener: (value: UpdaterEvents[E]) => void): unknown
}

export interface Updates {
  state(): UpdateState
  // Checks, unless a check or download is under way or an update is on offer or ready. Resolves
  // with the state once the check has finished: up to date, a version available, or failed.
  check(): Promise<UpdateState>
  // Downloads the available version, at the user's word.
  download(): void
  // The user chose Later.
  dismiss(): void
  // Shows the badge again: the user asked about updates.
  reveal(): void
}

export function createUpdates(options: {
  updater: Updater
  current: string
  now: () => number
  onChange: (state: UpdateState) => void
}): Updates {
  const { updater, now, onChange } = options
  let state: UpdateState = {
    status: 'idle',
    current: options.current,
    supported: true,
    version: null,
    percent: 0,
    error: null,
    checkedAt: null,
    dismissed: false
  }
  // Those waiting for the check under way.
  let waiting: ((state: UpdateState) => void)[] = []

  const set = (changes: Partial<UpdateState>): void => {
    state = { ...state, ...changes }
    onChange(state)
  }
  // The check is over, however it went.
  const settle = (): void => {
    const resolvers = waiting
    waiting = []
    for (const resolve of resolvers) resolve(state)
  }

  updater.on('update-available', ({ version }) => {
    set({ status: 'available', version, percent: 0, error: null, checkedAt: now() })
    settle()
  })
  updater.on('update-not-available', () => {
    set({ status: 'idle', version: null, error: null, checkedAt: now() })
    settle()
  })
  updater.on('download-progress', ({ percent }) => {
    if (state.status === 'downloading') set({ percent: Math.floor(percent) })
  })
  updater.on('update-downloaded', ({ version }) => {
    set({ status: 'ready', version, percent: 100, dismissed: false })
  })
  updater.on('error', (error) => {
    // An update already downloaded still installs at quit: a later check failing doesn't lose it.
    if (state.status === 'ready') return
    set({ status: 'error', version: null, error: error.message, checkedAt: now() })
    settle()
  })

  return {
    state: () => state,
    check() {
      // A version already found is still on offer: it isn't looked for again until the next launch.
      if (
        state.status === 'available' ||
        state.status === 'downloading' ||
        state.status === 'ready'
      ) {
        return Promise.resolve(state)
      }
      const done = new Promise<UpdateState>((resolve) => waiting.push(resolve))
      if (state.status === 'checking') return done
      set({ status: 'checking', error: null })
      updater.checkForUpdates().then(
        () => {
          // The library said nothing either way (it skips the check in an unpackaged app).
          if (state.status === 'checking') set({ status: 'idle' })
          settle()
        },
        (error: Error) => {
          // Usually the 'error' event has said so already.
          if (state.status === 'checking') {
            set({ status: 'error', error: error.message, checkedAt: now() })
          }
          settle()
        }
      )
      return done
    },
    download() {
      if (state.status !== 'available') return
      set({ status: 'downloading', percent: 0, dismissed: false })
      updater.downloadUpdate().catch((error: Error) => {
        // Usually the 'error' event has said so already.
        if (state.status === 'downloading') {
          set({ status: 'error', version: null, error: error.message })
        }
      })
    },
    dismiss() {
      if (state.status === 'available' || state.status === 'ready') set({ dismissed: true })
    },
    reveal() {
      if (state.dismissed) set({ dismissed: false })
    }
  }
}
