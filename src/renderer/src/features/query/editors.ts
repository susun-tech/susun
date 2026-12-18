import type { EditorView } from '@uiw/react-codemirror'

// The editors of the query tabs now showing, by tab id, for code outside the tab's component that
// needs what only the editor knows (the selection). A tab not showing has no editor.
const views = new Map<string, EditorView>()

export function rememberEditor(tabId: string, view: EditorView): void {
  views.set(tabId, view)
}

// Gives the keyboard focus to the showing editor that holds this element, its caret where the
// editor has it. Focused as an element, an editor's caret sits at its start until CodeMirror next
// looks, and a key pressed meanwhile types there. False when no editor holds it.
export function focusEditorOf(element: Element): boolean {
  for (const view of views.values()) {
    if (!view.dom.contains(element)) continue
    view.focus()
    return true
  }
  return false
}

// What each showing tab's bar does, for the app menu and the command palette: the tab's own
// functions, since they use its editor and say how they went in the tab.
export interface TabActions {
  run: () => void
  preview: () => void
  reformat: () => void
}

const actions = new Map<string, TabActions>()

// Answers a function that forgets them again, unless others have taken their place.
export function rememberActions(tabId: string, own: TabActions): () => void {
  actions.set(tabId, own)
  return () => {
    if (actions.get(tabId) === own) actions.delete(tabId)
  }
}

export function tabAction(tabId: string, name: keyof TabActions): void {
  actions.get(tabId)?.[name]()
}

// Only if it is still that tab's editor: a tab moved to another pane has a new one by now.
export function forgetEditor(tabId: string, view: EditorView | undefined): void {
  if (views.get(tabId) === view) views.delete(tabId)
}

// The text selected in the tab's editor, if any.
export function selectedText(tabId: string): string | undefined {
  const state = views.get(tabId)?.state
  if (!state) return undefined
  const text = state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => state.sliceDoc(r.from, r.to))
    .join('\n')
  return text || undefined
}
