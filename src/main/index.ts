import { app, nativeTheme, BrowserWindow } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { startAgent } from './agent/server'
import { setHostKeyCheck } from './db/ssh'
import { registerIpc, wouldLoseWork } from './ipc'
import { followKeepTabs } from './kept'
import { askToTrustHost, sshHostKeys } from './sshHosts'
import { setAppMenu } from './menu'
import icon from '../../resources/icon.png?asset'
import { startUpdates } from './updates'
import { startUsage } from './usageReports'
import {
  createMainWindow,
  frontMainWindow,
  hasMainWindow,
  setUnsavedCheck,
  windowBackground
} from './windows'

// macOS keeps an app to one copy by itself. Elsewhere, opening it again would start another on the
// same data: that one goes at once instead, and the copy already open comes to the front.
if (process.platform === 'darwin' || app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    const window = frontMainWindow()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  void app.whenReady().then(start)
} else app.quit()

function start(): void {
  // Set app user model id for windows
  electronApp.setAppUserModelId('tech.susun.app')

  // In development the app runs as Electron's own app bundle, whose icon the Dock would show (and
  // whose name the menu bar does: that only changes in a packaged build).
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(icon)

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  // Without `zoom` it also takes Zoom Out's shortcut from the View menu.
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window, { zoom: true })
  })

  registerIpc()
  setUnsavedCheck(wouldLoseWork)
  followKeepTabs()
  setHostKeyCheck(sshHostKeys, askToTrustHost)
  setAppMenu()

  // The page follows the OS theme by itself; the windows' backgrounds follow it here.
  nativeTheme.on('updated', () => {
    for (const window of BrowserWindow.getAllWindows())
      window.setBackgroundColor(windowBackground())
  })

  createMainWindow()
  startUpdates()
  startUsage()
  startAgent()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open (the Settings window aside).
    if (!hasMainWindow()) createMainWindow()
  })
}

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
