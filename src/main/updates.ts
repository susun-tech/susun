// The app's updates: electron-updater, which reads GitHub's releases of this repo (`publish` in
// electron-builder.yml), behind the state in updater.ts. Only a packaged build updates itself, and
// only once the user has said it may check (the `checkForUpdates` setting), or chooses Check for
// Updates…. A new version is offered, and downloads when the user chooses to, or by itself if they
// have asked for that (`downloadUpdates`). It installs when the app quits, or only when they choose
// Update now (`installUpdates` off); the app never restarts unasked.
import { closeSync, openSync, readSync } from 'fs'
import {
  app,
  autoUpdater as systemUpdater,
  BrowserWindow,
  dialog,
  type MessageBoxOptions
} from 'electron'
import { autoUpdater } from 'electron-updater'
import type { AppEvents } from '@shared/api'
import type { UpdateState } from '@shared/types'
import { getSettings, onSettingsChanged } from './settings'
import { createUpdates, type Updates } from './updater'
import { isSessionEnding, reopenAfterQuit } from './windows'

// SUSUN_UPDATES=1 turns the updater on in an unpackaged app, for the end-to-end tests (which stand
// in for the library's checks) and for trying it against a `dev-app-update.yml`.
const SUPPORTED = app.isPackaged || process.env['SUSUN_UPDATES'] === '1'
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
const MAC = process.platform === 'darwin'

let updates: Updates | null = null
// The app is quitting to install the update, at the user's word.
let installing = false
// The library has been told to install it, and is about to quit the app itself.
let handedOver = false
// Where the library put the update it downloaded.
let downloaded: string | null = null

function send(state: UpdateState): void {
  const channel: keyof AppEvents = 'app:updateChanged'
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, state)
}

export function updateState(): UpdateState {
  return (
    updates?.state() ?? {
      status: 'idle',
      current: app.getVersion(),
      supported: false,
      version: null,
      percent: 0,
      error: null,
      checkedAt: null,
      dismissed: false,
      installsOnQuit: false
    }
  )
}

// Has the library report an installer that Windows won't start. It would otherwise try again, by its
// error's code: as an administrator, which Susun's installer never needs to be, or by leaving Windows
// to open the file. It learns nothing of how either goes, and quits the app meanwhile. An error with
// no code it reports.
function reportFailedStarts(): void {
  type Spawn = (cmd: string, ...rest: unknown[]) => Promise<boolean>
  const library = autoUpdater as unknown as { spawnLog: Spawn }
  const spawnLog = library.spawnLog.bind(autoUpdater)
  library.spawnLog = (...command) =>
    spawnLog(...command).catch((err: Error) => {
      throw new Error(err.message)
    })
}

// Starts the updater, and its checks if the user has turned them on: now and every six hours.
export function startUpdates(): void {
  if (!SUPPORTED) return
  // createUpdates starts the downloads, so that the setting is read when a version is found.
  autoUpdater.autoDownload = false
  // On macOS the library would give each download to the system at once, which installs it at the
  // next quit whatever is chosen after. createUpdates does that instead (`handOver`), when it may.
  // Elsewhere the library installs as the app quits, but only if this was on when the update was
  // downloaded, so it is left on until then ('will-quit').
  autoUpdater.autoInstallOnAppQuit = !MAC
  if (process.platform === 'win32') reportFailedStarts()
  const started = createUpdates({
    updater: {
      checkForUpdates: () => autoUpdater.checkForUpdates(),
      downloadUpdate: () => autoUpdater.downloadUpdate(),
      on: (event, listener) => autoUpdater.on(event, listener as never)
    },
    current: app.getVersion(),
    now: Date.now,
    autoDownload: () => getSettings().downloadUpdates,
    autoInstall: () => getSettings().installUpdates,
    // The library has told the system where the update is by the time it says it has downloaded.
    handOver: MAC ? () => systemUpdater.checkForUpdates() : null,
    // Quits the usual way, so each window with unsaved work asks first, and installs once they have
    // all closed. Cancelling in a window stops it (`cancelInstall`).
    quit: () => {
      installing = true
      app.quit()
    },
    onInstallFailed: sayInstallFailed,
    onChange: send
  })
  updates = started
  autoUpdater.on('update-downloaded', ({ downloadedFile }) => (downloaded = downloadedFile))
  // The library listens too, and first, so it knows by now that the system has the update.
  if (MAC) systemUpdater.on('update-downloaded', () => started.handedOver())

  const check = (): void => {
    if (getSettings().checkForUpdates) void started.check()
  }
  check()
  setInterval(check, CHECK_EVERY_MS)
  // Turning the setting on checks at once.
  let on = getSettings().checkForUpdates
  onSettingsChanged((settings) => {
    if (settings.checkForUpdates && !on) void started.check()
    on = settings.checkForUpdates
    started.settingsChanged()
  })
}

// Checks now, whatever the setting, and shows the offer again if the user had put an update off.
export async function checkForUpdates(): Promise<UpdateState> {
  if (!updates) return updateState()
  updates.reveal()
  return updates.check()
}

function messageBox(options: MessageBoxOptions): Promise<unknown> {
  const window = BrowserWindow.getFocusedWindow()
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
}

function sayInstallFailed(state: UpdateState): void {
  void messageBox({
    type: 'error',
    message: `Susun couldn’t update to ${state.version}`,
    detail: state.error ?? ''
  })
}

// Check for Updates… in the app menu: says how the check went, unless there is an update, which
// the windows offer.
export async function checkForUpdatesFromMenu(): Promise<void> {
  const state = await checkForUpdates()
  if (!state.supported) {
    await messageBox({
      type: 'info',
      message: 'This copy of Susun can’t update itself',
      detail: 'Updates work in an installed copy, not one run from the source code.'
    })
  } else if (state.status === 'idle') {
    await messageBox({
      type: 'info',
      message: 'Susun is up to date',
      detail: `Version ${state.current} is the latest.`
    })
  } else if (state.status === 'error') {
    await messageBox({
      type: 'error',
      message: 'Susun couldn’t check for updates',
      detail: state.error ?? ''
    })
  }
}

export function downloadUpdate(): void {
  updates?.download()
}

export function dismissUpdate(): void {
  updates?.dismiss()
}

export function installUpdate(): void {
  updates?.install()
}

export function cancelInstall(): void {
  installing = false
}

// Why the file can't be opened, or null if it can.
function unreadable(file: string): string | null {
  try {
    const opened = openSync(file, 'r')
    try {
      readSync(opened, Buffer.alloc(1))
    } finally {
      closeSync(opened)
    }
    return null
  } catch (err) {
    return (err as Error).message
  }
}

app.on('will-quit', (event) => {
  if (handedOver) {
    // The library's own quit. On Windows it comes whether or not the installer could be started, and
    // the library then takes no second try until the app has started again.
    const { status, version, error } = updateState()
    if (status !== 'error') return
    dialog.showErrorBox(`Susun couldn’t update to ${version}`, `${error}\n\nSusun will open again.`)
    app.relaunch()
    return
  }
  if (isSessionEnding()) {
    // Windows could cut the installer short. The update is offered again the next time.
    autoUpdater.autoInstallOnAppQuit = false
    return
  }
  if (!installing) {
    if (updates && !MAC) autoUpdater.autoInstallOnAppQuit = updates.state().installsOnQuit
    return
  }
  installing = false
  // The library quits the app itself once the installer is under way, and starts the new version.
  event.preventDefault()
  // An antivirus may have taken or locked the file since. Found out now, the app needn't start again.
  // (macOS has a copy of its own by now.)
  const why = !MAC && downloaded ? unreadable(downloaded) : null
  if (why) {
    autoUpdater.emit(
      'error',
      new Error(
        `The downloaded installer can’t be opened. An antivirus may have removed or locked it.\n\n${why}`
      )
    )
  } else {
    // On macOS it quits the app only once the system says so, which may yet fail.
    handedOver = !MAC
    autoUpdater.quitAndInstall()
  }
  // It has already failed, and the app stays: a deb's password prompt was dismissed, say.
  const state = updateState()
  if (state.status !== 'error') return
  handedOver = false
  reopenAfterQuit()
  sayInstallFailed(state)
})
