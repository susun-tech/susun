// The commands the app menu offers that a page carries out, named once here for the menu
// (src/main/menu.ts) and the command palette (features/palette), so the two can't drift apart.
import type { AppCommand } from './api'

// 'close-window' is sent by the window as it closes, not chosen from a menu.
export type MenuCommand = Exclude<AppCommand, 'close-window'>

export interface CommandInfo {
  // As the menu words it, under its menu's name.
  label: string
  // As the palette words it, where the menu's wording leans on the menu's name ("Open…").
  long?: string
  // The shortcut, as Electron writes one.
  accelerator: string
}

export const MENU_COMMANDS: Record<MenuCommand, CommandInfo> = {
  'new-query': { label: 'New Query', accelerator: 'CmdOrCtrl+T' },
  open: { label: 'Open…', long: 'Open SQL File…', accelerator: 'CmdOrCtrl+O' },
  save: { label: 'Save', long: 'Save Query', accelerator: 'CmdOrCtrl+S' },
  'save-as': { label: 'Save As…', long: 'Save Query As…', accelerator: 'CmdOrCtrl+Shift+S' },
  'close-tab': { label: 'Close Tab', accelerator: 'CmdOrCtrl+W' },
  reformat: { label: 'Reformat SQL', accelerator: 'Shift+Alt+F' },
  palette: { label: 'Command Palette…', accelerator: 'CmdOrCtrl+P' }
}

// Opens the Settings window: the main process does it, so it is no `AppCommand`.
export const SETTINGS: CommandInfo = { label: 'Settings…', accelerator: 'CmdOrCtrl+,' }

// macOS writes modifiers as symbols, in this order, and the key after them with nothing between.
const MAC_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl']
const MAC_SYMBOLS: Record<string, string> = {
  Ctrl: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  CmdOrCtrl: '⌘',
  Enter: '↵'
}

// An accelerator as people read it: `CmdOrCtrl+Shift+S` is "⇧⌘S" on macOS, as its menus show
// it, and "Ctrl+Shift+S" elsewhere.
export function shortcutText(accelerator: string, mac: boolean): string {
  const keys = accelerator.split('+')
  if (!mac) return keys.map((key) => (key === 'CmdOrCtrl' ? 'Ctrl' : key)).join('+')
  const modifiers = MAC_MODIFIERS.filter((modifier) => keys.includes(modifier))
  const rest = keys.filter((key) => !MAC_MODIFIERS.includes(key))
  return [...modifiers, ...rest].map((key) => MAC_SYMBOLS[key] ?? key).join('')
}
