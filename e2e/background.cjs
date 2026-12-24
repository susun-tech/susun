// Keeps a test run out of the way of whoever is using the computer: Susun's windows are open and
// drawn as ever, but can't be seen or clicked, and never take the focus from the app in front.
// Electron loads this before the app (`launch` in app.ts); the tests' own clicks and keys go
// straight to the page, so none of this stops them. CommonJS, since Electron's `-r` requires it.
const { app, BrowserWindow, screen } = require('electron')

function keepBack(window) {
  window.setOpacity(0)
  window.setIgnoreMouseEvents(true)
  // It still hears the real pointer cross it: a move as it comes, and a leave as it goes, either of
  // which ends a hover a test is in the middle of. A test never sends a leave, so those are dropped.
  window.webContents.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseLeave') event.preventDefault()
  })
  // A move looks like a test's own, so the window is put where the pointer hardly ever goes.
  window.on('show', () => tuckAway(window))
  // Shown, since a window that isn't draws nothing, but without coming forward.
  window.show = () => window.showInactive()
  window.focus = () => window.showInactive()
}

// Past the bottom right corner of the displays; macOS keeps some 40 pixels of it on screen.
function tuckAway(window) {
  const displays = screen.getAllDisplays().map((display) => display.bounds)
  window.setPosition(
    Math.max(...displays.map((bounds) => bounds.x + bounds.width)),
    Math.max(...displays.map((bounds) => bounds.y + bounds.height))
  )
}

// On macOS, no Dock icon either, and starting the app doesn't make it the one in front.
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
app.on('browser-window-created', (_event, window) => keepBack(window))
// The packaged app has started by the time this is loaded, so it may have a window already.
for (const window of BrowserWindow.getAllWindows()) {
  keepBack(window)
  if (window.isVisible()) tuckAway(window)
}
