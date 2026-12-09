import type { EditorView } from '@uiw/react-codemirror'

// The editors of the query tabs now showing, by tab id, for code outside the tab's component that
// needs what only the editor knows (the selection). A tab not showing has no editor.
const views = new Map<string, EditorView>()

export function rememberEditor(tabId: string, view: EditorView): void {
  views.set(tabId, view)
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
