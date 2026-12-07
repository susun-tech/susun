import { useEffect, useState } from 'react'
import type { FeedbackDetails } from '@shared/types'
import { Button, TextInput } from '@renderer/components/ui'
import { FRAMELESS } from '@renderer/platform'

// The Send Feedback window's page (the window's URL ends in #feedback). Nothing is sent until Send
// is pressed, and the page says what goes with the message.
export function FeedbackWindow(): React.JSX.Element {
  const [details, setDetails] = useState<FeedbackDetails | null>(null)
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<'writing' | 'sending' | 'sent'>('writing')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    void window.api.feedback.details().then((loaded) => current && setDetails(loaded))
    // Cmd+W closes this window; it has no tabs.
    const stop = window.api.app.onCommand((command) => {
      if (command === 'close-tab') void window.api.app.closeWindow()
    })
    return () => {
      current = false
      stop()
    }
  }, [])

  const close = (): void => void window.api.app.closeWindow()
  const send = (): void => {
    setError(null)
    setStatus('sending')
    window.api.feedback.send({ message, email }).then(
      () => setStatus('sent'),
      (err: Error) => {
        setError(err.message)
        setStatus('writing')
      }
    )
  }

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* On macOS the title shares the window's top band with the traffic lights. */}
      {FRAMELESS && (
        <h1 className="flex h-10 shrink-0 items-center justify-center font-semibold select-none app-drag">
          Send Feedback
        </h1>
      )}
      {status === 'sent' ? (
        <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 pb-6 select-none">
          <p role="status" className="text-center">
            Thank you. Your feedback was sent.
            {email.trim() && (
              <span className="mt-0.5 block text-[12px] text-muted">
                A reply, if there is one, goes to {email.trim()}.
              </span>
            )}
          </p>
          <Button variant="primary" autoFocus onClick={close}>
            Close
          </Button>
        </main>
      ) : (
        <form
          className="flex min-h-0 flex-1 flex-col gap-3 px-6 pt-3 pb-6"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <label className="flex min-h-0 flex-1 flex-col gap-1.5">
            <span className="select-none">What’s on your mind?</span>
            <textarea
              autoFocus
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="A bug, an idea, something that got in your way…"
              className="focus-ring min-h-0 w-full flex-1 resize-none rounded-[5px] border border-line bg-surface px-2 py-1.5 text-ink placeholder:text-muted/70"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="select-none">
              Email <span className="text-muted">(optional, for a reply)</span>
            </span>
            <TextInput
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <p className="text-[12px] text-muted select-none">
            Sent to susun.tech with your message: Susun’s version ({details?.version}) and your
            system ({details?.platform}). Nothing about your connections or queries is sent.
          </p>
          {error && (
            <p role="alert" className="text-[12px] text-danger select-text">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={close}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={status === 'sending' || !message.trim()}
            >
              {status === 'sending' ? 'Sending…' : 'Send'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
