import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { REFUSALS } from '@shared/change'
import { CHAT_PROVIDERS, type ChatKeys, type ChatTurn } from '@shared/chat'
import type { Settings } from '@shared/types'
import { PlusIcon, SendIcon, StopIcon } from '@renderer/components/icons'
import { SidePanel } from '@renderer/components/SidePanel'
import { Button, IconButton } from '@renderer/components/ui'
import { toolTitle } from '@renderer/features/agent/actions'
import { useChat } from '@renderer/store/chat'
import { ask, newChat, stopAsking } from './chat'

// The model's text, as Markdown. A link opens in the system's browser, and only a web address.
function Answer({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="chat-answer min-w-0 select-text">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          // A picture would be fetched from wherever the model says; the page's policy refuses it.
          img: ({ alt }) => <span>{alt}</span>
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}

// A failed tool's error in a line. A failed query's is JSON, with the error inside.
function failure(content: string): string {
  // A change that wasn't let run says so to the user, not in the words the model gets.
  const refusal = Object.values(REFUSALS).find((r) => r.told === content)
  if (refusal) return refusal.shown
  let text = content
  try {
    const parsed: unknown = JSON.parse(content)
    const inner = (parsed as { error?: unknown } | null)?.error
    if (typeof inner === 'string') text = inner
  } catch {
    // Plain words already.
  }
  return text.split('\n')[0]
}

// What the model did with its tools in one turn, a line each, and how each went.
function Steps({
  turn,
  results
}: {
  turn: Extract<ChatTurn, { role: 'assistant' }>
  results?: Extract<ChatTurn, { role: 'tool' }>
}): React.JSX.Element {
  return (
    <ul aria-label="What it did" className="flex flex-col gap-0.5 text-[12px] text-muted">
      {turn.toolCalls.map((call) => {
        const result = results?.results.find((r) => r.id === call.id)
        return (
          <li key={call.id} className="flex items-baseline gap-1.5">
            <span
              aria-hidden
              className={`size-1.5 shrink-0 translate-y-[-1px] rounded-full ${
                !result ? 'animate-pulse bg-accent' : result.isError ? 'bg-danger' : 'bg-muted/60'
              }`}
            />
            <span className="min-w-0">
              {toolTitle(call.name, call.args)}
              {result?.isError && (
                <span className="text-danger select-text">: {failure(result.content)}</span>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

const STOPPED = {
  refusal: 'The model declined to answer this.',
  length: 'The answer was cut off at the model’s length limit.'
}

// The chat with an AI model, at the workspace's right edge. The model uses the same tools as an
// AI app over MCP, in this window, where the user sees them; the AI activity view lists them too.
export function ChatPanel(): React.JSX.Element {
  const { turns, writing, busy, error } = useChat()
  const [draft, setDraft] = useState('')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [keys, setKeys] = useState<ChatKeys | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let current = true
    void window.api.settings.get().then((loaded) => current && setSettings(loaded))
    void window.api.chat.keys().then((loaded) => current && setKeys(loaded))
    const stopSettings = window.api.app.onSettingsChanged(setSettings)
    const stopKeys = window.api.app.onChatKeysChanged(setKeys)
    input.current?.focus()
    return () => {
      current = false
      stopSettings()
      stopKeys()
    }
  }, [])

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [turns, writing, error])

  const provider = settings?.chatProvider
  const model =
    provider === 'anthropic'
      ? settings?.chatModelAnthropic
      : provider === 'openai'
        ? settings?.chatModelOpenai
        : settings?.chatModelCustom
  // What is missing before a message can be sent. A custom server may need no key.
  const missing =
    !settings || !keys || !provider
      ? null
      : provider !== 'custom' && !keys[provider]
        ? 'an API key'
        : provider === 'custom' && !settings.chatBaseUrl.trim()
          ? 'the server’s address'
          : !model?.trim()
            ? 'a model'
            : null
  const ready = settings !== null && keys !== null && missing === null

  const send = (): void => {
    if (!ready || busy || !draft.trim()) return
    void ask(draft)
    setDraft('')
  }

  return (
    <SidePanel id="chat" side="right" label="AI chat" resizeLabel="Resize the AI chat">
      <div className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-[12px] font-semibold frameless:app-drag">
          AI chat
          {ready && <span className="ml-1.5 font-normal text-muted">{model}</span>}
        </h2>
        <IconButton size="sm" label="New chat" disabled={turns.length === 0} onClick={newChat}>
          <PlusIcon />
        </IconButton>
      </div>

      <div
        role="log"
        aria-label="Conversation"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3"
      >
        {missing && (
          <div className="flex flex-col items-start gap-2 text-[12px] text-muted">
            <p>
              To chat, Susun needs {missing} for{' '}
              {CHAT_PROVIDERS.find((p) => p.id === provider)?.name}. You use your own account with
              the provider, and pay it for what you use.
            </p>
            <Button onClick={() => void window.api.app.openSettings('aiChat')}>
              Open Settings
            </Button>
          </div>
        )}
        {ready && turns.length === 0 && (
          <p className="text-[12px] text-muted">
            Ask about the database you’re connected to. The model can look at its tables, run
            read-only queries in a tab and open things for you, and it reads the SQL in your tabs
            but not their results. What it reads goes to its provider.
          </p>
        )}
        {turns.map((turn, i) => {
          if (turn.role === 'user') {
            return (
              <p
                key={i}
                className="self-end rounded-lg bg-ink/10 px-2.5 py-1.5 whitespace-pre-wrap select-text"
              >
                {turn.text}
              </p>
            )
          }
          if (turn.role === 'tool') return null
          const next = turns[i + 1]
          return (
            <div key={i} className="flex flex-col gap-1.5">
              {turn.text && <Answer text={turn.text} />}
              {turn.toolCalls.length > 0 && (
                <Steps turn={turn} results={next?.role === 'tool' ? next : undefined} />
              )}
              {turn.stopped && <p className="text-[12px] text-muted">{STOPPED[turn.stopped]}</p>}
            </div>
          )
        })}
        {writing && <Answer text={writing} />}
        {busy && !writing && (
          <p role="status" className="text-[12px] text-muted">
            Working…
          </p>
        )}
        {error && (
          <p role="alert" className="text-[12px] whitespace-pre-wrap text-danger select-text">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>

      <form
        className="flex items-end gap-1.5 border-t border-line p-2"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <textarea
          ref={input}
          aria-label="Message"
          placeholder="Ask about this database"
          rows={Math.min(8, Math.max(2, draft.split('\n').length))}
          value={draft}
          disabled={!ready}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter is a new line. Not while an input method is composing.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
          className="focus-ring min-w-0 flex-1 resize-none rounded-[5px] border border-line bg-surface px-2 py-1.5 text-ink placeholder:text-muted/70"
        />
        {busy ? (
          <IconButton label="Stop" onClick={stopAsking}>
            <StopIcon />
          </IconButton>
        ) : (
          <IconButton type="submit" label="Send" disabled={!ready || !draft.trim()}>
            <SendIcon />
          </IconButton>
        )}
      </form>
    </SidePanel>
  )
}
