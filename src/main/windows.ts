// The app's windows: main windows (the connect screen, then a connection's workspace), the
// Settings window, the Send Feedback window and the windows that ask about a change an AI wants to
// make. All load the renderer; the Settings window's URL ends in #settings, the Send Feedback
// window's in #feedback and an approval window's in #change.
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import {
  app,
  BrowserWindow,
  nativeTheme,
  shell,
  type BrowserWindowConstructorOptions,
  type WebContents
} from 'electron'
import type { AppCommand, AppEvents } from '@shared/api'
import type { SettingsSection } from '@shared/types'
import icon from '../../resources/icon.png?asset'

// A window's own background, which shows wherever the page hasn't painted: in the strip a quick
// resize uncovers before the page lays out again at the new size. Electron's default is white, so
// it matches the page's surface colour in the OS theme instead (--surface in main.css).
export function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? '#222328' : '#ffffff'
}

// What every window shares. On macOS a window has no title bar of its own: the page's top band
// takes its place, in the app's colours, with the traffic lights centred in it (the band is 40px;
// see `frameless` in main.css). Elsewhere the system's title bar stays.
function common(): BrowserWindowConstructorOptions {
  return {
    show: false,
    backgroundColor: windowBackground(),
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 13 } }
      : {}),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  }
}

// Loads the renderer: the dev server's URL in development, the built file otherwise. A main window
// is titled by its page; the others keep the title they were made with, which off macOS is the only
// place that says what they are.
function load(window: BrowserWindow, hash?: string): void {
  if (hash) window.on('page-title-updated', (e) => e.preventDefault())
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(process.env['ELECTRON_RENDERER_URL'] + (hash ? `#${hash}` : ''))
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined)
  }
}

// Sends a message to every window's page. A window that is closing is listed for a moment after its
// page has gone, when a message to it would throw.
export function sendToAll<C extends keyof AppEvents>(channel: C, message: AppEvents[C]): void {
  for (const { webContents } of BrowserWindow.getAllWindows()) {
    if (!webContents.isDestroyed()) webContents.send(channel, message)
  }
}

export function sendCommand(contents: WebContents, command: AppCommand): void {
  const channel: keyof AppEvents = 'app:command'
  contents.send(channel, command)
}

// Closing a main window first asks its page, which may have query tabs with unsaved SQL: the close
// is held back and the page is sent 'close-window'. Once the user has dealt with them, the page
// calls `allowClose`, which closes the window for real. If the user cancels, the window stays.
//
// Quitting asks every window to close at once, and a close held back cancels the quit. So quitting
// asks one window at a time, as macOS apps do: the first window to close is asked, and the others
// hold their close without asking. Once that window is let close, quitting starts again (and the
// next window is asked); if its user cancels, the page says so (`cancelClose`) and the quit stops.
const mainWindows = new Set<BrowserWindow>()
// The main window last focused, which an AI app's tool calls act in (src/main/agent).
let front: BrowserWindow | null = null
const mayClose = new WeakSet<WebContents>()
const quitAfterClose = new WeakSet<WebContents>()
// A quit is under way: from before-quit until the window it asked is let close, or cancels.
let quitting = false
// The window the quit is waiting on.
let askedToQuit: WebContents | null = null

app.on('before-quit', () => {
  quitting = true
  askedToQuit = null
})

let wouldLoseWork: (contents: WebContents) => boolean = () => false

// `check` says whether a window has work that would be lost if the app ended now.
export function setUnsavedCheck(check: typeof wouldLoseWork): void {
  wouldLoseWork = check
}

// The quit under way began with Windows shutting down.
let sessionEnding = false

// Whether Windows may be about to shut down, though the user may have called that off since. Nothing
// that mustn't be cut short may start as the app goes.
export function isSessionEnding(): boolean {
  return sessionEnding
}

// Windows shutting down, restarting or signing out asks each window whether it may, wants the answer
// at once, and then ends the app with no quit event. If work would be lost it is told no, and the app
// quits the usual way, asking about that work. Windows meanwhile says which apps hold it up, where the
// user can go back to answer or shut down anyway, and goes on by itself once those apps have gone.
function askBeforeSessionEnds(window: BrowserWindow): void {
  window.on('query-session-end', (event) => {
    if (![...mainWindows].some((w) => !w.isDestroyed() && wouldLoseWork(w.webContents))) return
    event.preventDefault()
    sessionEnding = true
    // Once Windows has its answer. A quit already asking goes on as it is.
    if (!askedToQuit) setImmediate(() => app.quit())
  })
}

// Opens a main window on the connect screen: centred, or, for New Window, offset from the window
// it was opened from, as windows cascade on macOS (from where that would be if it weren't maximized,
// whose size leaves no room for the offset).
export function createMainWindow(from?: BrowserWindow | null): BrowserWindow {
  const offset = from && !from.isDestroyed() ? from.getNormalBounds() : null
  const window = new BrowserWindow({
    width: offset?.width ?? 1280,
    height: offset?.height ?? 800,
    ...(offset && { x: offset.x + 24, y: offset.y + 24 }),
    minWidth: 960,
    minHeight: 600,
    ...common()
  })
  const contents = window.webContents
  mainWindows.add(window)

  front ??= window
  window.on('focus', () => {
    front = window
  })
  askBeforeSessionEnds(window)
  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    mainWindows.delete(window)
    if (front === window) front = [...mainWindows].at(-1) ?? null
    // Off macOS the app ends with its last main window. One of these left open would keep it going
    // with no way back to a connection.
    if (!mainWindows.size && process.platform !== 'darwin') {
      settingsWindow?.close()
      feedbackWindow?.close()
    }
  })
  window.on('close', (e) => {
    // A page that crashed or is still loading can't answer.
    if (mayClose.has(contents) || contents.isCrashed() || contents.isLoading()) return
    e.preventDefault()
    if (quitting) {
      // Another window is being asked: this one waits its turn.
      if (askedToQuit && askedToQuit !== contents) return
      askedToQuit = contents
      quitAfterClose.add(contents)
    } else quitAfterClose.delete(contents)
    sendCommand(contents, 'close-window')
  })
  // A page that crashed won't answer: a quit waiting on it stops.
  contents.on('render-process-gone', () => {
    if (askedToQuit === contents) cancelClose(contents)
  })
  contents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  load(window)
  return window
}

export function frontMainWindow(): BrowserWindow | null {
  return front
}

export function hasMainWindow(): boolean {
  return mainWindows.size > 0
}

// Whether the window's close was held back by quitting, so closing it carries on quitting.
export function closingToQuit(contents: WebContents): boolean {
  return quitAfterClose.has(contents)
}

// The page has dealt with its unsaved query tabs: closes its window, and carries on quitting if
// that is what was closing it.
export function allowClose(contents: WebContents): void {
  const window = BrowserWindow.fromWebContents(contents)
  if (!window) return
  mayClose.add(contents)
  const quit = quitAfterClose.has(contents)
  if (askedToQuit === contents) askedToQuit = null
  window.close()
  if (quit) app.quit()
}

// The page's user cancelled closing its window: a quit waiting on it stops.
export function cancelClose(contents: WebContents): void {
  sessionEnding = false
  quitAfterClose.delete(contents)
  if (askedToQuit === contents) {
    askedToQuit = null
    quitting = false
  }
}

// A quit that had closed every window didn't happen after all (the update it was for failed to
// install): opens one again, whose close is only its own.
export function reopenAfterQuit(): void {
  sessionEnding = false
  quitting = false
  askedToQuit = null
  createMainWindow()
}

let settingsWindow: BrowserWindow | null = null

// Opens the Settings window, or brings it to the front if it is open, on `section` if given. A new
// window learns it from its URL (#settings/aiChat).
export function openSettingsWindow(section?: SettingsSection): void {
  if (settingsWindow) {
    if (section) {
      const channel: keyof AppEvents = 'app:settingsSection'
      settingsWindow.webContents.send(channel, section)
    }
    settingsWindow.focus()
    return
  }
  const window = new BrowserWindow({
    width: 720,
    height: 580,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'Settings',
    ...common()
  })
  settingsWindow = window
  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    settingsWindow = null
  })
  load(window, section ? `settings/${section}` : 'settings')
}

let feedbackWindow: BrowserWindow | null = null

// Opens the Send Feedback window, or brings it to the front if it is open.
export function openFeedbackWindow(): void {
  if (feedbackWindow) {
    feedbackWindow.focus()
    return
  }
  const window = new BrowserWindow({
    width: 480,
    height: 420,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'Send Feedback',
    ...common()
  })
  feedbackWindow = window
  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    feedbackWindow = null
  })
  load(window, 'feedback')
}

// Opens the window that asks about a change an AI wants to make (src/main/agent/changes.ts), over
// the main window whose connection it is for. It isn't modal, so the user can look at their tables
// before they answer.
export function openChangeWindow(parent: BrowserWindow): BrowserWindow {
  const window = new BrowserWindow({
    parent,
    width: 600,
    height: 480,
    minWidth: 460,
    minHeight: 400,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'Allow This Change?',
    ...common()
  })
  window.on('ready-to-show', () => {
    // With the user in another app (the AI app, most likely), it waits without taking what they
    // are typing there, and says so by the Dock icon or the taskbar button.
    if (BrowserWindow.getFocusedWindow()) window.show()
    else {
      window.showInactive()
      if (process.platform === 'darwin') app.dock?.bounce('informational')
      else window.flashFrame(true)
    }
  })
  load(window, 'change')
  return window
}
