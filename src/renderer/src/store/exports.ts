import { create } from 'zustand'
import type { ExportFormat } from '@shared/export'

// An export or import this window started. Running exports are a table's; a query result's is
// done at once. An import is always of a CSV file into a table.
export interface ExportJob {
  id: string
  kind: 'export' | 'import'
  // The table's name, or the query tab's title.
  name: string
  format: ExportFormat
  // An import's file name.
  file?: string
  // How much of an import's file is read, 0 to 1.
  fraction?: number
  state: 'running' | 'done' | 'failed'
  // Rows written (or inserted) so far, or in all once done.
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
