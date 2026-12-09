import { create } from 'zustand'
import type { ChatTurn } from '@shared/chat'

// The chat panel's conversation in this window. It lasts until the user starts a new one or the
// window closes: nothing of it is saved.
interface ChatState {
  turns: ChatTurn[]
  // The answer being written, as far as it has arrived.
  writing: string
  // The request under way, if one is.
  requestId: string | null
  // A request is under way or its tools are running.
  busy: boolean
  error: string | null
  set: (changes: Partial<Omit<ChatState, 'set' | 'push' | 'clear'>>) => void
  push: (turn: ChatTurn) => void
  clear: () => void
}

export const useChat = create<ChatState>()((set) => ({
  turns: [],
  writing: '',
  requestId: null,
  busy: false,
  error: null,
  set: (changes) => set(changes),
  push: (turn) => set((s) => ({ turns: [...s.turns, turn] })),
  clear: () => set({ turns: [], writing: '', error: null })
}))
