import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror, {
  EditorView,
  highlightSpecialChars,
  type Extension
} from '@uiw/react-codemirror'
import type { ChangeRequest } from '@shared/change'
import { Button } from '@renderer/components/ui'
import { DB_LABELS } from '@renderer/features/connect/draft'
import { editorLook, sqlLanguage } from '@renderer/features/query/editor'
import { FRAMELESS } from '@renderer/platform'

// The page of the window that asks about a change an AI wants to make (its URL ends in #change).
// It shows the statement whole, with where and as whom it would run. The main process takes the
// answer only from this window, and runs the text it sent here (src/main/agent/changes.ts).

// How long Run stays off after the window opens, so that a click or key meant for what was under
// it can't be the answer.
const SETTLE_MS = 1000

const BASIC_SETUP = {
  lineNumbers: true,
  foldGutter: false,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
  highlightSelectionMatches: false,
  highlightSpecialChars: false,
  autocompletion: false,
  closeBrackets: false,
  history: false,
  indentOnInput: false
}

const LOOK: Extension = [
  EditorView.contentAttributes.of({ 'aria-label': 'The statement' }),
  // Nothing may sit out of sight to the right.
  EditorView.lineWrapping,
  // Characters that show as nothing get a mark, the two joiners that CodeMirror leaves out too.
  highlightSpecialChars({ addSpecialChars: /[\u200c\u200d]/g }),
  EditorView.theme({
    '&': { fontSize: '12px' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 10px' },
    // Right-to-left text in a string keeps to itself, so it can't reorder the SQL around it.
    '.cm-line span': { unicodeBidi: 'isolate' }
  }),
  editorLook
]

function atEnd({ scrollTop, clientHeight, scrollHeight }: HTMLElement): boolean {
  return scrollTop + clientHeight >= scrollHeight - 8
}

export function ChangeWindow(): React.JSX.Element {
  const [request, setRequest] = useState<ChangeRequest | null>(null)
  const [status, setStatus] = useState<'asking' | 'running' | 'failed'>('asking')
  const [error, setError] = useState<string | null>(null)
  const [settled, setSettled] = useState(false)
  // Whether the user has had the statement's last line in view.
  const [seen, setSeen] = useState(false)
  const statusNow = useRef(status)
  useEffect(() => {
    statusNow.current = status
  }, [status])

  const fail = useCallback((err: Error): void => {
    setError(err.message)
    setStatus('failed')
  }, [])
  const refuse = useCallback(
    (stopAsking = false): void =>
      void window.api.agent.answerChange(false, stopAsking).catch(() => {
        // Already answered or withdrawn: there is nothing left to refuse.
        void window.api.app.closeWindow()
      }),
    []
  )

  useEffect(() => {
    let current = true
    window.api.agent.change().then(
      (loaded) => current && setRequest(loaded),
      (err: Error) => current && fail(err)
    )
    // Cmd+W closes this window, which refuses a change not answered yet.
    const stop = window.api.app.onCommand((command) => {
      if (command === 'close-tab') void window.api.app.closeWindow()
    })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (statusNow.current === 'asking') refuse()
      else if (statusNow.current === 'failed') void window.api.app.closeWindow()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      current = false
      stop()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [fail, refuse])

  const asked = request !== null
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [asked])

  const type = request?.type
  const extensions = useMemo((): Extension[] => {
    const look = (view: EditorView): void => {
      if (atEnd(view.scrollDOM)) setSeen(true)
    }
    return [
      ...(type ? [sqlLanguage(type)] : []),
      LOOK,
      EditorView.domEventHandlers({ scroll: (_event, view) => look(view) }),
      // Its height is known only once it is laid out, and changes with the window's.
      EditorView.updateListener.of(({ view, geometryChanged }) => {
        if (geometryChanged) look(view)
      })
    ]
  }, [type])

  const run = (): void => {
    setStatus('running')
    window.api.agent.answerChange(true).then((failed) => {
      // The window closes by itself after a change that ran.
      if (failed !== null) fail(new Error(failed))
    }, fail)
  }

  return (
    <div data-db={type} className="flex h-full flex-col bg-surface">
      {/* On macOS the title shares the window's top band with the traffic lights. */}
      {FRAMELESS && (
        <h1 className="flex h-10 shrink-0 items-center justify-center font-semibold select-none app-drag">
          Allow This Change?
        </h1>
      )}
      <main className="flex min-h-0 flex-1 flex-col gap-3 px-6 pt-3 pb-6">
        {request && (
          <>
            <div className="select-text">
              <p>
                {request.from === 'chat' ? 'The AI chat' : 'An AI app'} wants to run this on{' '}
                <span className="font-semibold">{request.connection}</span>.
              </p>
              <p className="mt-0.5 text-[12px] break-all text-muted">
                {DB_LABELS[request.type]}, {request.address}
                {request.account && (
                  <>
                    , as <span className="text-ink">{request.account.user || 'no user'}</span>{' '}
                    {request.account.own ? '(your account)' : '(the account kept for AI access)'}
                  </>
                )}
              </p>
            </div>
            <div className="min-h-24 flex-1 overflow-hidden rounded-[5px] border border-line">
              <CodeMirror
                value={request.sql}
                readOnly
                extensions={extensions}
                basicSetup={BASIC_SETUP}
                indentWithTab={false}
                theme="none"
                height="100%"
                className="h-full"
              />
            </div>
          </>
        )}
        {request && status !== 'failed' && (
          <div className="flex flex-col gap-1 text-[12px] text-muted select-text">
            {request.unsaved.length > 0 && (
              <p className="text-ink">
                You have unsaved changes in {request.unsaved.join(', ')}. They stay in the tab, and
                may no longer fit the table after this runs.
              </p>
            )}
            <p>
              {request.type === 'mssql'
                ? 'The whole batch runs, and what it does is kept as it goes. There is no undo.'
                : 'What it does is kept as soon as it runs. There is no undo.'}
            </p>
            {status === 'asking' ? (
              <p>
                Read it to the end before you run it. Unanswered, it is withdrawn at{' '}
                {new Date(request.expiresAt).toLocaleTimeString([], { timeStyle: 'short' })}.
              </p>
            ) : (
              <p role="status">Running… Closing this window doesn’t stop it.</p>
            )}
          </div>
        )}
        {error !== null && (
          <p
            role="alert"
            className="max-h-32 shrink-0 overflow-y-auto text-[12px] whitespace-pre-wrap text-danger select-text"
          >
            {error}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-2">
          {status === 'asking' && request && (
            <>
              <Button
                tooltip="Refuses this, and every change an AI asks for on this connection until you next connect"
                onClick={() => refuse(true)}
              >
                Stop Asking
              </Button>
              <span className="flex-1" />
              <Button autoFocus onClick={() => refuse()}>
                Don’t Run
              </Button>
              <Button variant="primary" disabled={!settled || !seen} onClick={run}>
                Run
              </Button>
            </>
          )}
          {status === 'running' && (
            <>
              <span className="flex-1" />
              <Button
                onClick={() =>
                  void window.api.agent.stopChange().catch((err: Error) => setError(err.message))
                }
              >
                Stop
              </Button>
            </>
          )}
          {status === 'failed' && (
            <>
              <span className="flex-1" />
              <Button autoFocus onClick={() => void window.api.app.closeWindow()}>
                Close
              </Button>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
