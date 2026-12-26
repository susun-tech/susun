import type { ICellEditorComp, ICellEditorParams } from 'ag-grid-community'

// The text field that edits a table tab's cell. It does what AG Grid's own does (and takes its
// looks from the grid's class names), except in `focusIn`, which the grid's React wrapper calls
// from a timer some time after the editor has opened and taken the focus. The grid's own editor
// selects its text again then, so that keys typed in between, which a busy page makes likely, were
// replaced by the next one.
export class CellEditor implements ICellEditorComp<unknown, string> {
  private readonly input = document.createElement('input')
  private readonly gui = document.createElement('div')
  private params!: ICellEditorParams<unknown, string>
  // The text of the cell's own value, or null when a key that replaces it opened the editor.
  private opened: string | null = null

  init(params: ICellEditorParams<unknown, string>): void {
    this.params = params
    const { input, gui } = this
    input.type = 'text'
    input.autocomplete = 'off'
    input.setAttribute('aria-label', 'Input Editor')
    input.className = 'ag-input-field-input ag-text-field-input'
    // These would scroll the grid away from the cell.
    input.addEventListener('keydown', (e) => {
      if (e.key === 'PageUp' || e.key === 'PageDown') e.preventDefault()
    })
    const field = document.createElement('div')
    field.className = 'ag-cell-editor'
    field.append(input)
    gui.className = 'ag-cell-edit-wrapper'
    gui.append(field)

    const key = params.eventKey ?? ''
    if (key === 'Backspace' || key === 'Delete') return
    if (key.length === 1) input.value = key
    else {
      input.value = params.value ?? ''
      // As the field has it, which is without line breaks.
      this.opened = input.value
    }
  }

  getGui(): HTMLElement {
    return this.gui
  }

  afterGuiAttached(): void {
    if (!this.params.cellStartedEdit) return
    this.input.focus()
    // The key that replaces the value was typed before the field was there, so say so here
    // (`followUnsaved` listens).
    if (this.opened === null) this.input.dispatchEvent(new Event('input', { bubbles: true }))
    // F2 and a typed key leave the caret at the end; anything else selects the value.
    if (this.opened === null || this.params.eventKey === 'F2') {
      this.input.setSelectionRange(this.input.value.length, this.input.value.length)
    } else this.input.select()
  }

  focusIn(): void {
    if (document.activeElement === this.input) return
    this.input.focus()
    this.input.select()
  }

  getValue(): string | null | undefined {
    const { value } = this.input
    // Untouched, it is the cell's value still: a NULL, or text with its line breaks. An empty
    // field is what a NULL shows as, so it doesn't change one.
    if (value === this.opened || (value === '' && !this.params.value)) return this.params.value
    return this.params.parseValue(value)
  }
}
