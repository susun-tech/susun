// The changes an AI asks to make (run_change in @shared/agent), each waiting for the user's
// answer. A statement runs only from here, only once, and only after Run is pressed in the
// approval window made for it: that window's page is the only one whose answer counts, so neither
// the AI nor the workspace's page, which carries out its tool calls, can answer for the user.
// No Electron here (`W` is a window's WebContents), so it is unit-tested; ipc.ts gives it the
// window and what running the statement means.
import {
  ASK_MS,
  type ChangeOutcome,
  type ChangeRefusal,
  type ChangeRequest,
  type ChangeSource
} from '@shared/change'
import type { QueryResult } from '@shared/types'
import { errorMessage } from '../db/errors'

// The approval window, as much of it as this needs.
export interface ApprovalWindow<W> {
  // Its page, whose answer counts.
  page: W
  close: () => void
  onClosed: (listener: () => void) => void
}

// A statement being run, which Stop can end.
export interface ChangeJob {
  stopped: boolean
  cancel: () => Promise<void>
}

export interface Question<W> {
  // The tool call it is for.
  callId: string
  from: ChangeSource
  connectionId: string
  // The page that carries out the call, whose window the approval window belongs to.
  asker: W
  request: Omit<ChangeRequest, 'expiresAt'>
  run: (job: ChangeJob) => Promise<QueryResult>
}

interface Asked<W> {
  question: Question<W>
  request: ChangeRequest
  window: ApprovalWindow<W>
  // 'over' is a question refused, or a change that failed, whose window stays open to say why.
  state: 'asking' | 'running' | 'over'
  closed: boolean
  job: ChangeJob
  settle: (outcome: ChangeOutcome) => void
  timer: ReturnType<typeof setTimeout>
}

export const ALREADY_ASKING =
  'Another change is waiting for the user’s answer, or still running. Wait for that one before you ask for the next.'

const NOT_ITS_WINDOW = 'Only the window that asks about a change can answer for it.'

export class Changes<W> {
  private readonly show: (request: ChangeRequest, asker: W) => ApprovalWindow<W>
  private readonly asked = new Set<Asked<W>>()
  // Connections whose user asked not to be asked again. A connection's id lasts until it closes.
  private readonly quiet = new Set<string>()

  constructor(show: (request: ChangeRequest, asker: W) => ApprovalWindow<W>) {
    this.show = show
  }

  // Asks the user, and resolves to how it ended: what the statement did, or why it didn't run.
  // One at a time for each connection, so an AI can't bury the user in windows.
  ask(question: Question<W>): Promise<ChangeOutcome> {
    const { connectionId } = question
    if (this.quiet.has(connectionId)) {
      return Promise.resolve({ kind: 'refused', why: 'stopped-asking' })
    }
    for (const other of this.asked) {
      if (other.question.connectionId !== connectionId) continue
      if (other.state !== 'over') return Promise.reject(new Error(ALREADY_ASKING))
      other.window.close()
    }
    return new Promise((resolve) => {
      const request: ChangeRequest = { ...question.request, expiresAt: Date.now() + ASK_MS }
      const window = this.show(request, question.asker)
      const asked: Asked<W> = {
        question,
        request,
        window,
        state: 'asking',
        closed: false,
        job: { stopped: false, cancel: () => Promise.resolve() },
        settle: resolve,
        timer: setTimeout(() => this.refuse(asked, 'expired'), ASK_MS)
      }
      this.asked.add(asked)
      window.onClosed(() => {
        asked.closed = true
        // Closing the window is a no. Once approved, the statement runs on without it.
        this.refuse(asked, 'declined')
        if (asked.state === 'over') this.asked.delete(asked)
      })
    })
  }

  // What the window whose page this is asks about.
  requestFor(page: W): ChangeRequest {
    return this.of(page).request
  }

  // The user's answer. With a yes this runs the statement, and resolves once it has: to the error
  // if it failed, which the window then shows, or to null, the window having closed.
  async answer(page: W, run: boolean, stopAsking = false): Promise<string | null> {
    const asked = this.of(page)
    if (asked.state !== 'asking') throw new Error('This has already been answered.')
    if (run !== true) {
      if (stopAsking) this.quiet.add(asked.question.connectionId)
      this.refuse(asked, stopAsking ? 'stopped-asking' : 'declined')
      return null
    }
    asked.state = 'running'
    clearTimeout(asked.timer)
    try {
      const result = await asked.question.run(asked.job)
      asked.state = 'over'
      this.asked.delete(asked)
      asked.settle({ kind: 'ran', result })
      if (!asked.closed) asked.window.close()
      return null
    } catch (err) {
      const message = errorMessage(err)
      asked.state = 'over'
      if (asked.closed) this.asked.delete(asked)
      asked.settle({ kind: 'failed', message })
      return message
    }
  }

  // Stops the statement the window's user let run.
  async stop(page: W): Promise<void> {
    await this.end(this.of(page))
  }

  // No one is waiting for the call's answer any more: a question still open closes, and nothing
  // runs. A statement already running is left to finish, since the user approved it.
  withdraw(callId: string): void {
    this.withdrawWhere((q) => q.callId === callId)
  }

  // The user pressed Stop in the chat panel of `asker`.
  withdrawChat(asker: W): void {
    this.withdrawWhere((q) => q.from === 'chat' && q.asker === asker)
  }

  // The connection's account is about to change, so what the window says would no longer be so.
  withdrawFrom(connectionId: string): void {
    this.withdrawWhere((q) => q.connectionId === connectionId)
  }

  // The connection closed, which stops what runs on it.
  connectionClosed(connectionId: string): void {
    this.withdrawFrom(connectionId)
    this.quiet.delete(connectionId)
    for (const asked of this.asked) {
      if (asked.question.connectionId !== connectionId || asked.state !== 'running') continue
      this.end(asked).catch((err: Error) => console.error('stopping a change:', err.message))
    }
  }

  private of(page: W): Asked<W> {
    for (const asked of this.asked) if (asked.window.page === page) return asked
    throw new Error(NOT_ITS_WINDOW)
  }

  private async end({ state, job }: Asked<W>): Promise<void> {
    if (state !== 'running') return
    job.stopped = true
    await job.cancel()
  }

  private withdrawWhere(which: (question: Question<W>) => boolean): void {
    for (const asked of this.asked) if (which(asked.question)) this.refuse(asked, 'withdrawn')
  }

  // Ends a question that hasn't been answered yet; does nothing to one that has.
  private refuse(asked: Asked<W>, why: ChangeRefusal): void {
    if (asked.state !== 'asking') return
    asked.state = 'over'
    this.asked.delete(asked)
    clearTimeout(asked.timer)
    asked.settle({ kind: 'refused', why })
    if (!asked.closed) asked.window.close()
  }
}
