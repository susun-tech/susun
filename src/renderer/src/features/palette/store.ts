import { create } from 'zustand'
import { focusEditorOf } from '@renderer/features/query/editors'

// Whether the command palette is showing. The app menu's command opens it (commands.ts).
interface PaletteStore {
  shown: boolean
  show: () => void
  close: () => void
}

// What had the keyboard focus as the palette opened (an editor, a grid's cell), to give it back:
// the palette has no button it opened from for the dialog to return to.
let before: Element | null = null

// The dialog's `finalFocus`: where the focus goes as it closes. An editor takes it itself first,
// so its caret is back before a key can be typed.
export function focusBack(): HTMLElement | null {
  if (!(before instanceof HTMLElement) || !before.isConnected) return null
  focusEditorOf(before)
  return before
}

export const usePalette = create<PaletteStore>()((set, get) => ({
  shown: false,
  show: () => {
    if (get().shown) return
    before = document.activeElement
    set({ shown: true })
  },
  close: () => {
    if (!get().shown) return
    set({ shown: false })
    // The dialog gives the focus back as it closes. Should it not have (the page behind it can't
    // take the focus while it is up), this does once it is gone, unless what was chosen has put
    // the focus somewhere itself or removed what had it.
    requestAnimationFrame(() => {
      const was = before
      before = null
      const free = !document.activeElement || document.activeElement === document.body
      if (!free || !(was instanceof HTMLElement) || !was.isConnected) return
      if (!focusEditorOf(was)) was.focus()
    })
  }
}))
