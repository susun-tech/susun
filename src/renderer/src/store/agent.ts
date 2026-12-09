import { create } from 'zustand'

// One thing an AI app did in this window (features/agent/actions.ts), for the AI activity view.
export interface AgentActivity {
  id: string
  // When it started, in ms since the epoch.
  at: number
  tool: string
  // What it did, in a few words: "Ran a query", "Opened books".
  title: string
  // What it did it with: the SQL, or nothing.
  detail?: string
  status: 'running' | 'done' | 'failed'
  // How it went: "3 rows", or the error.
  outcome?: string
}

// The most kept; older ones go.
const MAX_ACTIVITY = 200

interface AgentState {
  // Newest first.
  activity: AgentActivity[]
  // Goes up with each one, so the sidebar can show there is something new.
  count: number
  add: (activity: AgentActivity) => void
  finish: (id: string, status: 'done' | 'failed', outcome?: string) => void
  clear: () => void
}

export const useAgent = create<AgentState>()((set) => ({
  activity: [],
  count: 0,
  add: (activity) =>
    set((s) => ({
      activity: [activity, ...s.activity].slice(0, MAX_ACTIVITY),
      count: s.count + 1
    })),
  finish: (id, status, outcome) =>
    set((s) => ({
      activity: s.activity.map((a) => (a.id === id ? { ...a, status, outcome } : a))
    })),
  clear: () => set({ activity: [] })
}))
