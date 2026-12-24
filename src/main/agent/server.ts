// The MCP server an AI app connects to: HTTP on this machine only, behind a token, and only while
// the `aiAccess` setting is on. Each tool call goes to the front main window's page, which carries
// it out where the user can see it and answers (`api.agent.reply`). The protocol is in mcp.ts.
import { randomBytes, randomUUID } from 'crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { app, BrowserWindow, safeStorage, type WebContents } from 'electron'
import { AGENT_TOOLS, type AgentCall, type AgentResult, type AgentStatus } from '@shared/agent'
import type { AppEvents } from '@shared/api'
import type { Settings } from '@shared/types'
import { getSettings, onSettingsChanged } from '../settings'
import { store } from '../store'
import { frontMainWindow } from '../windows'
import { createMcp, MAX_BODY_BYTES, type HttpResponse } from './mcp'

// Fixed, so an AI app's configuration keeps working between launches. A build that isn't
// packaged can use another (the tests do), so it doesn't collide with an installed Susun.
const PORT = (!app.isPackaged && Number(process.env['SUSUN_AGENT_PORT'])) || 47811
const HOST = '127.0.0.1'
const URL = `http://${HOST}:${PORT}/mcp`
// A query can run long; past this the page isn't going to answer.
const CALL_TIMEOUT_MS = 10 * 60_000
const TOKEN_KEY = 'agentToken'

let server: Server | null = null
let listening = false
let error: string | null = null
let token: string | null = null
interface PendingCall {
  contents: WebContents
  settle: (result: AgentResult) => void
  gone: AbortSignal
}
const pending = new Map<string, PendingCall>()
// Told when a call's answer is no longer waited for (ipc.ts withdraws a question it is asking).
let onGone: (callId: string) => void = () => undefined

export function onCallGone(listener: (callId: string) => void): void {
  onGone = listener
}

export function agentStatus(): AgentStatus {
  return { enabled: getSettings().aiAccess, listening, url: URL, token, error }
}

function changed(): void {
  const channel: keyof AppEvents = 'app:agentChanged'
  const status = agentStatus()
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, status)
}

// The token, kept encrypted like a saved password. Made the first time it is needed.
async function loadToken(): Promise<string> {
  if (token) return token
  const row = store().prepare('select value from secrets where key = ?').get(TOKEN_KEY) as
    { value: Buffer } | undefined
  if (row) {
    try {
      token = (await safeStorage.decryptStringAsync(row.value)).result
      return token
    } catch {
      // The keychain entry was reset: the old token can't be read, so a new one is made.
    }
  }
  return newToken()
}

async function newToken(): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'AI access needs a system keychain to keep its token in, and none is available.'
    )
  }
  const made = randomBytes(32).toString('base64url')
  store()
    .prepare(
      'insert into secrets (key, value) values (?, ?) on conflict (key) do update set value = excluded.value'
    )
    .run(TOKEN_KEY, await safeStorage.encryptStringAsync(made))
  token = made
  return made
}

// What an AI app is told when a call takes too long. A change was approved by then, since the
// question about it closes sooner (ASK_MS in @shared/change), so it may still be running.
const TOO_LONG: Record<string, string> = {
  run_change:
    'Susun hasn’t heard back from the database yet. The user approved the statement, so it may still be running or have finished: don’t ask for it again, and check with run_query.'
}

// Sends the call to the front main window's page and waits for its answer.
function call(
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal
): Promise<AgentResult> {
  const window = frontMainWindow()
  if (!window) return Promise.resolve({ ok: false, error: 'Susun has no window open.' })
  const contents = window.webContents
  const id = randomUUID()
  return new Promise((resolve) => {
    const settle = (result: AgentResult): void => {
      if (!pending.delete(id)) return
      clearTimeout(timer)
      contents.removeListener('destroyed', gone)
      // Whatever ended the call, a question it left open has no one to answer to.
      onGone(id)
      resolve(result)
    }
    const gone = (): void => settle({ ok: false, error: 'Susun’s window was closed.' })
    const timer = setTimeout(
      () => settle({ ok: false, error: TOO_LONG[tool] ?? 'Susun didn’t answer in time.' }),
      CALL_TIMEOUT_MS
    )
    pending.set(id, { contents, settle, gone: signal })
    signal.addEventListener('abort', () => onGone(id))
    contents.once('destroyed', gone)
    const channel: keyof AppEvents = 'app:agentCall'
    const message: AgentCall = { id, tool, args }
    contents.send(channel, message)
  })
}

// A page's answer to a call. Only the page that was asked can answer it.
export function agentReply(sender: WebContents, id: string, result: AgentResult): void {
  const waiting = pending.get(id)
  if (waiting?.contents === sender) waiting.settle(result)
}

// Whether an AI app still waits for the answer to a call this page was sent.
export function isWaiting(sender: WebContents, id: string): boolean {
  const waiting = pending.get(id)
  return waiting?.contents === sender && !waiting.gone.aborted
}

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        resolve(null)
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', () => resolve(null))
  })
}

async function send(
  response: ServerResponse,
  { status, headers, body, rest }: HttpResponse
): Promise<void> {
  response.writeHead(status, headers)
  if (rest) {
    // Without this the headers would wait for the first piece, and so would the client.
    response.flushHeaders()
    await rest((text) => {
      if (!response.destroyed) response.write(text)
    })
  }
  response.end(body)
}

async function listen(): Promise<void> {
  if (server) return
  const handle = createMcp({
    token: await loadToken(),
    hosts: [`${HOST}:${PORT}`, `localhost:${PORT}`],
    version: app.getVersion(),
    tools: AGENT_TOOLS,
    call
  })
  const made = createServer((request, response) => {
    void (async () => {
      if (request.url?.split('?')[0] !== '/mcp') return await send(response, notFound())
      const body = await readBody(request)
      if (body === null) return response.writeHead(413).end()
      const headers: Record<string, string | undefined> = {}
      for (const [name, value] of Object.entries(request.headers)) {
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
      // The client hung up (it timed out, or was closed) before it was answered.
      const gone = new AbortController()
      response.once('close', () => {
        if (!response.writableFinished) gone.abort()
      })
      await send(
        response,
        await handle({ method: request.method ?? '', headers, body, gone: gone.signal })
      )
    })().catch((err: Error) => {
      console.error('agent request failed:', err.message)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  server = made
  await new Promise<void>((resolve, reject) => {
    made.once('error', reject)
    // This machine only: nothing on the network can reach it.
    made.listen(PORT, HOST, () => {
      made.removeListener('error', reject)
      resolve()
    })
  })
  listening = true
}

function notFound(): HttpResponse {
  return { status: 404, headers: {}, body: '' }
}

function close(): void {
  for (const { settle } of pending.values()) {
    settle({ ok: false, error: 'AI access was turned off in Susun.' })
  }
  server?.close()
  server?.closeAllConnections()
  server = null
  listening = false
}

// Follows the setting: listening while it is on.
async function apply(settings: Settings): Promise<void> {
  error = null
  if (!settings.aiAccess) close()
  else {
    try {
      await listen()
    } catch (err) {
      close()
      const { code, message } = err as NodeJS.ErrnoException
      error =
        code === 'EADDRINUSE'
          ? `Port ${PORT} is in use, perhaps by another copy of Susun.`
          : message
    }
  }
  changed()
}

// A new token: an AI app set up with the old one can no longer connect.
export async function resetAgentToken(): Promise<AgentStatus> {
  await newToken()
  if (server) {
    close()
    await apply(getSettings())
  } else changed()
  return agentStatus()
}

export function startAgent(): void {
  let last = getSettings().aiAccess
  onSettingsChanged((settings) => {
    if (settings.aiAccess === last) return
    last = settings.aiAccess
    void apply(settings)
  })
  if (last) void apply(getSettings())
}
