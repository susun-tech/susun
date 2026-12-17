import { create } from 'zustand'

// Whether the command palette is showing. The app menu's command opens it (commands.ts).
interface PaletteStore {
  shown: boolean
  show: () => void
  close: () => void
}

// What had the keyboard focus as the palette opened (an editor, a grid's cell), to give it back:
// the palette has no button it opened from for the dialog to return to.
let before: Element | null = null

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
    const was = before
    before = null
    // Once the dialog is gone (the page behind it can't take the focus while it is up), and
    // only if what was chosen hasn't put the focus somewhere itself, or removed what had it.
    requestAnimationFrame(() => {
      const free = !document.activeElement || document.activeElement === document.body
      if (free && was instanceof HTMLElement && was.isConnected) was.focus()
    })
  }
}))
