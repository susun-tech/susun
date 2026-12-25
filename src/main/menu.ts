// The app menu. Most File items are commands for the focused window's page (`AppCommand`), which
// knows its tabs; Close Window closes the window, which asks the page first (windows.ts).
import { is } from '@electron-toolkit/utils'
import {
  app,
  BrowserWindow,
  Menu,
  MenuItem,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import { MENU_COMMANDS, SETTINGS, type MenuCommand } from '@shared/commands'
import { checkForUpdatesFromMenu } from './updates'
import { createMainWindow, openFeedbackWindow, openSettingsWindow, sendCommand } from './windows'

const IS_MAC = process.platform === 'darwin'
// Where Help > Support Susun… goes: the only place the app asks, and only when chosen.
const SUPPORT_URL = 'https://ko-fi.com/taufiqdev'

// An item that sends its command to the focused window's page, named and given its shortcut by
// the list the command palette also reads.
function command(name: MenuCommand): MenuItemConstructorOptions {
  const { label, accelerator } = MENU_COMMANDS[name]
  return {
    label,
    accelerator,
    click: (_item, clicked) => {
      const window = clicked instanceof BrowserWindow ? clicked : BrowserWindow.getFocusedWindow()
      if (window) sendCommand(window.webContents, name)
    }
  }
}

// Reformat SQL goes in the Edit menu, after Select All. The menu stays Electron's own (`editMenu`,
// whose items differ by platform), so the item is put into it once built rather than the whole
// menu written out here. The shortcut is the editor's own (QueryTab.tsx), shown here so the
// command can be found; with the editor focused the editor takes the key first.
function addReformat(menu: Menu): void {
  const edit = menu.items.find((item) => item.role?.toLowerCase() === 'editmenu')?.submenu
  if (!edit) return
  const after = edit.items.findIndex((item) => item.role?.toLowerCase() === 'selectall')
  const at = after === -1 ? edit.items.length : after + 1
  edit.insert(at, new MenuItem({ type: 'separator' }))
  edit.insert(at + 1, new MenuItem(command('reformat')))
}

export function setAppMenu(): void {
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const settings: MenuItemConstructorOptions = {
    label: SETTINGS.label,
    accelerator: SETTINGS.accelerator,
    click: () => openSettingsWindow()
  }
  // Works whether or not automatic checks are on.
  const checkForUpdates: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: () => void checkForUpdatesFromMenu()
  }
  const template: MenuItemConstructorOptions[] = [
    ...(IS_MAC
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              checkForUpdates,
              separator,
              settings,
              separator,
              { role: 'services' },
              separator,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              separator,
              { role: 'quit' }
            ] satisfies MenuItemConstructorOptions[]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          // Another connect screen, for another connection (each window has its own).
          label: 'New Window',
          accelerator: 'CmdOrCtrl+N',
          click: () => createMainWindow(BrowserWindow.getFocusedWindow())
        },
        command('new-query'),
        command('open'),
        separator,
        command('save'),
        command('save-as'),
        separator,
        // In the Settings window, the page closes the window.
        command('close-tab'),
        {
          label: 'Close Window',
          accelerator: 'CmdOrCtrl+Shift+W',
          click: () => BrowserWindow.getFocusedWindow()?.close()
        },
        ...(IS_MAC ? [] : [separator, settings, separator, { role: 'quit' } as const])
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        command('palette'),
        separator,
        // Reloading loses the window's tabs, so only while developing.
        ...(is.dev
          ? [{ role: 'reload' } as const, { role: 'toggleDevTools' } as const, separator]
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        separator,
        { role: 'togglefullscreen' }
      ]
    },
    // Not the windowMenu role: off macOS it has a Close item on Ctrl+W, which is Close Tab here.
    {
      role: 'window',
      submenu: [
        { role: 'minimize' },
        // Only macOS has these two.
        ...(IS_MAC ? [{ role: 'zoom' } as const, separator, { role: 'front' } as const] : [])
      ]
    },
    {
      role: 'help',
      submenu: [
        // On macOS it is in the app's own menu, under About.
        ...(IS_MAC ? [] : [checkForUpdates, separator]),
        // Sends nothing until the user presses Send in its window.
        { label: 'Send Feedback…', click: () => openFeedbackWindow() },
        {
          label: 'Support Susun…',
          // In the system browser.
          click: () => void shell.openExternal(SUPPORT_URL)
        }
      ]
    }
  ]
  const menu = Menu.buildFromTemplate(template)
  addReformat(menu)
  Menu.setApplicationMenu(menu)
}
