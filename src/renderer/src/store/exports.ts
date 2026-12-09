import { create } from 'zustand'
import type { ExportFormat } from '@shared/export'

// An export this window started. Running ones are a table's; a query result's is done at once.
export interface ExportJob {
  id: string
  // The table's name, or the query tab's title.
  name: string
  format: ExportFormat
  state: 'running' | 'done' | 'failed'
  // Rows written so far, or in all once done.
  rows: number
  // The file, once done.
  path?: string
  // Rows were left out (`ExportResult.truncated`).
  truncated?: boolean
  error?: string
}

interface ExportsState {
  // Newest first.
  jobs: ExportJob[]
  add: (job: ExportJob) => void
  update: (id: string, changes: Partial<ExportJob>) => void
  remove: (id: string) => void
  // Forgets the exports that have ended.
  clear: () => void
}

export const useExports = create<ExportsState>((set) => ({
  jobs: [],
  add: (job) => set((s) => ({ jobs: [job, ...s.jobs] })),
  update: (id, changes) =>
    set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...changes } : j)) })),
  remove: (id) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) })),
  clear: () => set((s) => ({ jobs: s.jobs.filter((j) => j.state === 'running') }))
}))
