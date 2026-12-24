import { carryOut } from '@renderer/features/agent/actions'
import { useChat } from '@renderer/store/chat'
import { useSession } from '@renderer/store/session'
import { converse, MAX_STEPS } from './conversation'

// The chat panel's actions, on the store and the main process.

let stop = false

// Sends the user's message and follows the model through its tool calls to its answer.
export async function ask(text: string): Promise<void> {
  const chat = useChat.getState()
  if (chat.busy || !text.trim()) return
  stop = false
  chat.push({ role: 'user', text: text.trim() })
  chat.set({ busy: true, error: null, writing: '' })
  try {
    const ended = await converse(useChat.getState().turns, {
      send: async (turns) => {
        const id = crypto.randomUUID()
        useChat.getState().set({ requestId: id, writing: '' })
        try {
          return await window.api.chat.send(id, turns, {
            database: useSession.getState().session?.type
          })
        } finally {
          useChat.getState().set({ requestId: null, writing: '' })
        }
      },
      carryOut: (call) => carryOut(call, 'chat'),
      push: (turn) => useChat.getState().push(turn),
      stopped: () => stop
    })
    if (ended === 'steps') {
      useChat.getState().set({
        error: `Stopped after ${MAX_STEPS} steps. Send another message to let it go on.`
      })
    }
  } catch (err) {
    // A request the user stopped says nothing more.
    if (!stop) useChat.getState().set({ error: (err as Error).message })
  } finally {
    useChat.getState().set({ busy: false, requestId: null, writing: '' })
  }
}

// Stops the request under way, and the tool calls after it. A change the model is waiting for the
// user to allow is withdrawn; one they allowed goes on, with a Stop of its own.
export function stopAsking(): void {
  stop = true
  void window.api.agent.withdrawChange()
  const id = useChat.getState().requestId
  if (id) void window.api.chat.cancel(id)
}

export function newChat(): void {
  stopAsking()
  useChat.getState().clear()
}

// Starts showing the answer as it is written.
export function listenForChat(): void {
  window.api.app.onChatDelta(({ id, text }) => {
    const chat = useChat.getState()
    if (chat.requestId === id) chat.set({ writing: chat.writing + text })
  })
}
