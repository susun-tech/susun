import { useEffect, useMemo, useRef, useState } from 'react'
import { acceptCompletion, closeCompletion } from '@codemirror/autocomplete'
import CodeMirror, { Prec, keymap, type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { DEFAULT_SETTINGS, type DbType, type TableInfo } from '@shared/types'
import { Button } from '@renderer/components/ui'
import { IS_MAC } from '@renderer/platform'
import { ExportMenu } from '@renderer/features/export/ExportMenu'
import { exportRows } from '@renderer/features/export/exports'
import { useSession } from '@renderer/store/session'
import { useTabs, type QueryTabState } from '@renderer/store/tabs'
import { editorLook, sqlLanguage, statementsToRun } from './editor'
import { forgetEditor, rememberEditor } from './editors'
import { Results, RunStatus } from './Results'
import { cancelRun, runQuery } from './run'
import { shownResult } from './shown'

const RUN_SHORTCUT = IS_MAC ? '⌘↵' : 'Ctrl+Enter'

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
            onChange={(sql) => setSql(tab.id, sql)}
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
            <RunStatus run={tab.run} />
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
