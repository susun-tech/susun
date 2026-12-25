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
  // Downloads the version on offer, if there is one.
  download(): void
  // The user chose Update now: quits to install the update that is ready.
  install(): void
  // The settings changed: does what they now ask of the update found.
  settingsChanged(): void
  // macOS has taken in the update it was given (`handOver`).
  handedOver(): void
  // The user chose Later.
  dismiss(): void
  // Shows the badge again: the user asked about updates.
  reveal(): void
}

export function createUpdates(options: {
  updater: Updater
  current: string
  now: () => number
  // Whether a version found is downloaded at once, rather than offered. Asked each time.
  autoDownload: () => boolean
  // Whether a downloaded update installs when the app quits. Asked each time.
  autoInstall: () => boolean
  // macOS only, null elsewhere: gives the downloaded update to the system's own updater, which
  // installs it when the app quits and can't be asked not to. So it is given only once it may
  // install. Answered by `handedOver`, or an 'error' event.
  handOver: (() => void) | null
  // Quits the app to install the update. Each window may still ask about unsaved work, and stop it.
  quit: () => void
  // Update now failed before the app could quit.
  onInstallFailed: (state: UpdateState) => void
  onChange: (state: UpdateState) => void
}): Updates {
  const { updater, now, autoDownload, autoInstall, handOver, onChange } = options
  let state: UpdateState = {
    status: 'idle',
    current: options.current,
    supported: true,
    version: null,
    percent: 0,
    error: null,
    checkedAt: null,
    dismissed: false,
    installsOnQuit: autoInstall()
  }
  // How far macOS is with the downloaded update.
  let system: 'without' | 'taking' | 'has' = 'without'
  // Those waiting for the check under way.
  let waiting: ((state: UpdateState) => void)[] = []

  const set = (changes: Partial<UpdateState>): void => {
    state = { ...state, ...changes, installsOnQuit: system !== 'without' || autoInstall() }
    onChange(state)
  }
  const giveToSystem = (): void => {
    if (!handOver || system !== 'without') return
    system = 'taking'
    handOver()
  }
  // The check is over, however it went.
  const settle = (): void => {
    const resolvers = waiting
    waiting = []
    for (const resolve of resolvers) resolve(state)
  }

  const startDownload = (found: Partial<UpdateState> = {}): void => {
    set({ ...found, status: 'downloading', percent: 0, dismissed: false })
    updater.downloadUpdate().catch((error: Error) => {
      // Usually the 'error' event has said so already.
      if (state.status === 'downloading') set({ status: 'error', error: error.message })
    })
  }

  updater.on('update-available', ({ version }) => {
    const found = { version, error: null, checkedAt: now() }
    // Never 'available' on the way to a download, or the windows would flash the offer.
    if (autoDownload()) startDownload(found)
    else set({ ...found, status: 'available', percent: 0 })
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
    system = 'without'
    set({ status: 'ready', version, percent: 100, dismissed: false })
    if (autoInstall()) giveToSystem()
  })
  updater.on('error', (error) => {
    // A failed download keeps its version, which says what failed. So does one that was ready:
    // nothing is checked for then, so it is the update itself that failed. macOS takes it in only
    // after 'update-downloaded', and may refuse it. One failure may arrive as several events.
    const checked = state.status === 'checking'
    const installing = state.status === 'preparing'
    system = 'without'
    set({ status: 'error', error: error.message, ...(checked && { checkedAt: now() }) })
    settle()
    if (installing) options.onInstallFailed(state)
  })

  return {
    state: () => state,
    check() {
      // A version already found is still on offer: it isn't looked for again until the next launch.
      if (
        state.status === 'available' ||
        state.status === 'downloading' ||
        state.status === 'ready' ||
        state.status === 'preparing'
      ) {
        return Promise.resolve(state)
      }
      const done = new Promise<UpdateState>((resolve) => waiting.push(resolve))
      if (state.status === 'checking') return done
      set({ status: 'checking', version: null, error: null })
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
      if (state.status === 'available') startDownload()
    },
    install() {
      if (state.status !== 'ready') return
      if (!handOver || system === 'has') {
        options.quit()
        return
      }
      // The windows stay until macOS has the update, so that one it refuses leaves the app open.
      set({ status: 'preparing', dismissed: false })
      giveToSystem()
    },
    settingsChanged() {
      if (state.status === 'available' && autoDownload()) startDownload()
      else if (state.status === 'ready' && autoInstall()) giveToSystem()
      if (state.installsOnQuit !== (system !== 'without' || autoInstall())) set({})
    },
    handedOver() {
      if (system !== 'taking') return
      system = 'has'
      if (state.status !== 'preparing') return
      // Ready again, for when a window with unsaved work stops the quit.
      set({ status: 'ready' })
      options.quit()
    },
    dismiss() {
      if (state.status === 'available' || state.status === 'ready') set({ dismissed: true })
    },
    reveal() {
      if (state.dismissed) set({ dismissed: false })
    }
  }
}
