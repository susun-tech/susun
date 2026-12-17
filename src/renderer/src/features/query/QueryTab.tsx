import { useEffect, useMemo, useRef, useState } from 'react'
import { acceptCompletion, closeCompletion } from '@codemirror/autocomplete'
import CodeMirror, {
  Prec,
  keymap,
  type EditorView,
  type ReactCodeMirrorRef
} from '@uiw/react-codemirror'
import { MENU_COMMANDS, shortcutText } from '@shared/commands'
import { MYSQL_REFUSAL } from '@shared/previewScript'
import { DEFAULT_SETTINGS, type DbType, type TableInfo } from '@shared/types'
import { ReformatIcon } from '@renderer/components/icons'
import { Button, IconButton } from '@renderer/components/ui'
import { IS_MAC } from '@renderer/platform'
import { ExportMenu } from '@renderer/features/export/ExportMenu'
import { exportRows } from '@renderer/features/export/exports'
import { useSession } from '@renderer/store/session'
import { useTabs, type QueryTabState } from '@renderer/store/tabs'
import { editorLook, sqlLanguage, statementsToRun } from './editor'
import { forgetEditor, rememberActions, rememberEditor } from './editors'
import { cancelPreview, previewStatements, usePreviews, type PreviewNote } from './preview'
import { Results, RunStatus } from './Results'
import { cancelRun, runQuery } from './run'
import { shownResult } from './shown'

const RUN_SHORTCUT = IS_MAC ? '⌘↵' : 'Ctrl+Enter'
const FORMAT_SHORTCUT = shortcutText(MENU_COMMANDS.reformat.accelerator, IS_MAC)

const BASIC_SETUP = { foldGutter: false }

const NO_TABLES: TableInfo[] = []

// The connection's tables, for the editor to complete. Read again as the Tables view is: after a
// reconnect, a change to the schema, or a switch to an account that may see other tables. None
// while loading or if they can't be listed.
function useTables(connectionId: string): TableInfo[] {
  const reconnects = useSession((s) => s.reconnects)
  const schemaChanges = useSession((s) => s.schemaChanges)
  const accountSwitches = useSession((s) => s.accountSwitches)
  const [tables, setTables] = useState(NO_TABLES)
  useEffect(() => {
    let current = true
    window.api.db.listTables(connectionId).then(
      (listed) => {
        if (current) setTables(listed)
      },
      () => {
        if (current) setTables(NO_TABLES)
      }
    )
    return () => {
      current = false
    }
  }, [connectionId, reconnects, schemaChanges, accountSwitches])
  return tables
}

// The `capitalizeKeywords` setting, following changes made in the Settings window.
function useCapitals(): boolean {
  const [capitals, setCapitals] = useState(DEFAULT_SETTINGS.capitalizeKeywords)
  useEffect(() => {
    let current = true
    void window.api.settings.get().then((settings) => {
      if (current) setCapitals(settings.capitalizeKeywords)
    })
    const stop = window.api.app.onSettingsChanged((settings) =>
      setCapitals(settings.capitalizeKeywords)
    )
    return () => {
      current = false
      stop()
    }
  }, [])
  return capitals
}

// Lays out again the statements selected, or all of them, as one change (so one undo). Answers
// what to tell the user, if anything. The formatter is loaded when first used.
async function reformatIn(
  view: EditorView,
  type: DbType,
  capitals: boolean
): Promise<string | null> {
  const { reformat } = await import('./format')
  const { from, to } = view.state.selection.main
  const start = from === to ? 0 : from
  const sql = from === to ? view.state.doc.toString() : view.state.sliceDoc(from, to)
  const { changes, failed } = reformat(sql, type, capitals)
  if (changes.length) {
    view.dispatch({
      changes: changes.map((c) => ({ ...c, from: c.from + start, to: c.to + start })),
      userEvent: 'input.reformat'
    })
  }
  if (!failed.length) return null
  const lines = failed.map((line) => line + view.state.doc.lineAt(start).number - 1)
  return lines.length === 1
    ? `Couldn’t reformat the statement on line ${lines[0]}`
    : `Couldn’t reformat the statements on lines ${lines.join(', ')}`
}

function format(
  view: EditorView | undefined,
  type: DbType,
  capitals: boolean,
  note: (text: string | null) => void
): void {
  if (!view) return
  reformatIn(view, type, capitals).then(note, (err: Error) =>
    note(`Couldn’t reformat: ${err.message}`)
  )
  view.focus()
}

export function QueryTab({
  tab,
  connectionId,
  dbType
}: {
  tab: QueryTabState
  connectionId: string
  dbType: DbType
}): React.JSX.Element {
  const setSql = useTabs((s) => s.setSql)
  const setRunView = useTabs((s) => s.setRunView)
  const setFraction = useTabs((s) => s.setEditorFraction)
  const editorFraction = tab.editorFraction
  const setEditorFraction = (fraction: number): void => setFraction(tab.id, fraction)
  const editor = useRef<ReactCodeMirrorRef>(null)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const held = editor
    return () => forgetEditor(tab.id, held.current?.view)
  }, [tab.id])

  const tables = useTables(connectionId)
  const capitals = useCapitals()
  // What the last Reformat couldn't do, shown in place of the run's status until the next edit.
  const [formatNote, setFormatNote] = useState<string | null>(null)
  // How the last preview ended without a preview tab, shown there likewise.
  const [previewNote, setPreviewNote] = useState<PreviewNote | null>(null)
  const previewing = usePreviews((s) => tab.id in s.running)

  const extensions = useMemo(
    () => [
      sqlLanguage(dbType, tables, capitals),
      editorLook,
      // Above the default keymap, where Mod-Enter inserts a blank line and Tab indents.
      Prec.highest(
        keymap.of([
          // With suggestions open, Tab takes the chosen one, as Enter does, and doesn't indent.
          { key: 'Tab', run: acceptCompletion },
          {
            key: 'Shift-Alt-f',
            run: (view) => {
              closeCompletion(view)
              format(view, dbType, capitals, setFormatNote)
              return true
            }
          },
          {
            key: 'Mod-Enter',
            run: (view) => {
              closeCompletion(view)
              void runQuery(connectionId, tab.id, statementsToRun(view.state, dbType))
              return true
            }
          }
        ])
      )
    ],
    [dbType, tables, capitals, connectionId, tab.id]
  )

  const result = shownResult(tab.run)

  const run = (): void => {
    const view = editor.current?.view
    if (!view) return
    void runQuery(connectionId, tab.id, statementsToRun(view.state, dbType))
    view.focus()
  }

  // Offsets are from when the statement ran, so they're kept inside the text as it is now.
  const showStatement = (from: number, to: number): void => {
    const view = editor.current?.view
    if (!view) return
    const length = view.state.doc.length
    view.dispatch({
      selection: { anchor: Math.min(from, length), head: Math.min(to, length) },
      scrollIntoView: true
    })
    view.focus()
  }

  const preview = (): void => {
    const view = editor.current?.view
    if (!view) return
    setFormatNote(null)
    setPreviewNote(null)
    const statements = statementsToRun(view.state, dbType)
    void previewStatements(connectionId, dbType, tab.id, tab.title, statements).then((note) => {
      setPreviewNote(note)
      if (note?.statement) showStatement(note.statement.from, note.statement.to)
    })
  }

  // For the app menu and the command palette. Each render's own functions, so they act on the
  // tab as it is now.
  useEffect(() =>
    rememberActions(tab.id, {
      run,
      preview: () => {
        if (!tab.ai && dbType !== 'mysql' && !previewing) preview()
      },
      reformat: () => format(editor.current?.view, dbType, capitals, setFormatNote)
    })
  )

  const resizeTo = (clientY: number): void => {
    const rect = container.current?.getBoundingClientRect()
    if (rect) setEditorFraction((clientY - rect.top) / rect.height)
  }

  // The editor, with the run status and the Run button along its foot in its own colour, then a
  // line that drags to share the height with the results below.
  return (
    <div ref={container} className="flex h-full flex-col">
      <div
        className="flex min-h-0 shrink-0 flex-col"
        style={{ height: `${editorFraction * 100}%` }}
      >
        <div className="min-h-0 flex-1 overflow-hidden">
          <CodeMirror
            ref={editor}
            value={tab.sql}
            onChange={(sql) => {
              setSql(tab.id, sql)
              setFormatNote(null)
              setPreviewNote(null)
            }}
            onCreateEditor={(view) => rememberEditor(tab.id, view)}
            extensions={extensions}
            basicSetup={BASIC_SETUP}
            theme="none"
            height="100%"
            className="h-full"
            placeholder="select * from …"
            aria-label={`SQL for ${tab.title}`}
            autoFocus
          />
        </div>
        <div className="flex h-10 shrink-0 items-center gap-3 pr-2 pb-1 pl-3">
          <span role="status" className="min-w-0 flex-1 truncate text-[12px]">
            {formatNote ? (
              <span className="text-danger">{formatNote}</span>
            ) : previewing ? (
              <span className="text-muted">Previewing…</span>
            ) : previewNote ? (
              <span
                className={previewNote.failed ? 'text-danger' : 'text-muted'}
                title={previewNote.text}
              >
                {previewNote.text}
              </span>
            ) : (
              <RunStatus run={tab.run} />
            )}
          </span>
          {tab.ai && (
            <span
              className="shrink-0 text-[12px] text-muted select-none"
              title="This tab is an AI app’s. Its session only reads: a statement that changes anything is refused."
            >
              AI · read-only
            </span>
          )}
          {result && (
            <ExportMenu
              tooltip={
                result.truncated
                  ? `Export the ${result.rows.length.toLocaleString()} rows Susun kept of this result`
                  : 'Export this result’s rows'
              }
              onExport={(format) => exportRows(format, tab.title, result.columns, result.rows)}
            />
          )}
          <IconButton
            label="Reformat"
            onClick={() => format(editor.current?.view, dbType, capitals, setFormatNote)}
            tooltip={`Reformat the selection, or the whole editor (${FORMAT_SHORTCUT})`}
          >
            <ReformatIcon />
          </IconButton>
          {tab.ai ? null : previewing ? (
            <Button
              onClick={() => cancelPreview(tab.id)}
              tooltip="Stop the preview and roll back what it ran"
            >
              Cancel preview
            </Button>
          ) : dbType === 'mysql' ? (
            <Button aria-disabled tooltip={MYSQL_REFUSAL} className="opacity-50">
              Preview
            </Button>
          ) : (
            <Button
              onClick={preview}
              tooltip="Draw what the selection, or the whole editor, would do to the tables. It runs in a transaction that is rolled back, so nothing is kept"
            >
              Preview
            </Button>
          )}
          {tab.run?.state === 'running' ? (
            <Button
              onClick={() => cancelRun(tab.id)}
              disabled={tab.run.cancelling}
              tooltip="Stop the running statement; the statements after it don’t run"
              className="min-w-20"
            >
              Cancel
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={run}
              tooltip={`Run the selection, or the whole editor (${RUN_SHORTCUT})`}
              className="min-w-20"
            >
              Run
              <span className="text-[11px] opacity-75">{RUN_SHORTCUT}</span>
            </Button>
          )}
        </div>
      </div>

      <div className="relative h-px shrink-0 bg-line">
        {/* Drag (or focus and use the arrow keys) to share the height between editor and results. */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize editor"
          aria-valuenow={Math.round(editorFraction * 100)}
          aria-valuemin={15}
          aria-valuemax={85}
          tabIndex={0}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeTo(e.clientY)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') setEditorFraction(editorFraction - 0.05)
            else if (e.key === 'ArrowDown') setEditorFraction(editorFraction + 0.05)
          }}
          className="focus-ring absolute inset-x-0 -top-[3px] z-10 h-[7px] cursor-row-resize"
        />
      </div>

      <div className="min-h-0 flex-1">
        <Results
          tabId={tab.id}
          run={tab.run}
          shortcut={RUN_SHORTCUT}
          onView={(view) => setRunView(tab.id, view)}
          onShowStatement={showStatement}
        />
      </div>
    </div>
  )
}
