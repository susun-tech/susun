import { describe, expect, it } from 'vitest'
import { MENU_COMMANDS, SETTINGS, shortcutText } from './commands'

describe('shortcutText', () => {
  it('writes macOS shortcuts as its menus do: symbols, modifiers in Apple’s order', () => {
    expect(shortcutText('CmdOrCtrl+T', true)).toBe('⌘T')
    expect(shortcutText('CmdOrCtrl+Shift+S', true)).toBe('⇧⌘S')
    expect(shortcutText('Shift+Alt+F', true)).toBe('⌥⇧F')
    expect(shortcutText('CmdOrCtrl+Enter', true)).toBe('⌘↵')
    expect(shortcutText('CmdOrCtrl+\\', true)).toBe('⌘\\')
    expect(shortcutText('CmdOrCtrl+,', true)).toBe('⌘,')
  })

  it('writes them out in words elsewhere', () => {
    expect(shortcutText('CmdOrCtrl+Shift+S', false)).toBe('Ctrl+Shift+S')
    expect(shortcutText('Shift+Alt+F', false)).toBe('Shift+Alt+F')
    expect(shortcutText('CmdOrCtrl+Enter', false)).toBe('Ctrl+Enter')
  })
})

describe('the menu’s commands', () => {
  it('each have a shortcut of their own', () => {
    const all = [...Object.values(MENU_COMMANDS), SETTINGS].map((c) => c.accelerator)
    expect(new Set(all).size).toBe(all.length)
  })
})
