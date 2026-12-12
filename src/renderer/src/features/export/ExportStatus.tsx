import { useState } from 'react'
import { EXPORT_LABELS } from '@shared/export'
import { ROW_LIMIT } from '@shared/types'
import { Button } from '@renderer/components/ui'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger
} from '@renderer/components/ui-sdk/popover'
import { APPEAR } from '@renderer/lib/motion'
import { IS_MAC } from '@renderer/platform'
import { useExports, type ExportJob } from '@renderer/store/exports'
import { cancelImport } from '@renderer/features/import/imports'
import { cancelExport } from './exports'

const PILL = `focus-ring flex h-6 items-center rounded-full bg-ink/10 px-2.5 text-[12px] font-medium whitespace-nowrap hover:bg-ink/15 ${APPEAR}`

function rowCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'row' : 'rows'}`
}

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

function reveal(path: string): void {
  window.api.export.reveal(path).catch((err: Error) => console.error('reveal failed:', err.message))
}

function percent(job: ExportJob): string {
  return job.fraction === undefined ? '' : ` (${Math.floor(job.fraction * 100)}%)`
}

// What the pill says: the export or import under way, or how the last one ended.
function summary(jobs: ExportJob[]): string {
  const running = jobs.filter((j) => j.state === 'running')
  if (running.length > 1) {
    return running.every((j) => j.kind === 'import')
      ? `Importing into ${running.length} tables…`
      : running.every((j) => j.kind === 'export')
        ? `Exporting ${running.length} tables…`
        : `${running.length} exports and imports…`
  }
  if (running.length === 1) {
    const job = running[0]
    return job.kind === 'import'
      ? `Importing… ${rowCount(job.rows)}${percent(job)}`
      : `Exporting… ${rowCount(job.rows)}`
  }
  const last = jobs[0]
  if (last.kind === 'import') {
    return last.state === 'failed' ? 'Import failed' : `Imported ${rowCount(last.rows)}`
  }
  return last.state === 'failed' ? 'Export failed' : `Exported ${rowCount(last.rows)}`
}

function title(job: ExportJob): string {
  if (job.kind === 'import') return `${job.file ?? 'CSV'} into ${job.name}`
  return job.path ? fileName(job.path) : `${job.name} as ${EXPORT_LABELS[job.format]}`
}

function Job({ job }: { job: ExportJob }): React.JSX.Element {
  return (
    <li className="border-t border-line py-2 first:border-t-0">
      <p className="truncate font-medium" title={job.path}>
        {title(job)}
      </p>
      {job.state === 'running' && (
        <div className="mt-1 flex items-center gap-2">
          <span role="status" className="min-w-0 flex-1 text-[12px] text-muted">
            {rowCount(job.rows)} so far{percent(job)}…
          </span>
          <Button
            onClick={() => (job.kind === 'import' ? cancelImport(job.id) : cancelExport(job.id))}
          >
            Cancel
          </Button>
        </div>
      )}
      {job.state === 'done' && job.kind === 'import' && (
        <p className="mt-1 text-[12px] text-muted">{rowCount(job.rows)} inserted</p>
      )}
      {job.state === 'done' && job.path && (
        <div className="mt-1 flex items-center gap-2">
          <span className="min-w-0 flex-1 text-[12px] text-muted">
            {job.truncated
              ? `The first ${rowCount(job.rows)} only: Susun keeps ${ROW_LIMIT.toLocaleString()} of an in-memory database’s result.`
              : rowCount(job.rows)}
          </span>
          <Button onClick={() => reveal(job.path as string)}>
            {IS_MAC ? 'Show in Finder' : 'Show in folder'}
          </Button>
        </div>
      )}
      {job.state === 'failed' && (
        <p className="mt-1 text-[12px] text-danger select-text">{job.error}</p>
      )}
    </li>
  )
}

// The exports' pill in the workspace's top band: how far the one under way is, then how it
// ended. Its popover lists this window's exports, each with Cancel or a way to its file. Nothing
// shows until there is one.
export function ExportStatus(): React.JSX.Element | null {
  const jobs = useExports((s) => s.jobs)
  const clear = useExports((s) => s.clear)
  const [open, setOpen] = useState(false)
  if (jobs.length === 0) return null
  const ended = jobs.some((j) => j.state !== 'running')

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={`${PILL} ${jobs[0].state === 'failed' ? 'text-danger' : 'text-ink'}`}
      >
        {summary(jobs)}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <PopoverTitle>
          {jobs.every((j) => j.kind === 'import')
            ? 'Imports'
            : jobs.every((j) => j.kind === 'export')
              ? 'Exports'
              : 'Exports and imports'}
        </PopoverTitle>
        <ul className="mt-1 max-h-72 overflow-auto">
          {jobs.map((job) => (
            <Job key={job.id} job={job} />
          ))}
        </ul>
        {ended && (
          <div className="mt-2 flex justify-end">
            <Button
              onClick={() => {
                clear()
                setOpen(false)
              }}
            >
              Clear
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
