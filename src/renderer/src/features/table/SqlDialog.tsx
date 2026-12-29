import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@renderer/components/ui-sdk/dialog'

// Shows the SQL a table tab is about to run, or nothing while `script` is null. `children` are its
// buttons.
export function SqlDialog({
  title,
  description,
  script,
  notes = [],
  error,
  onClose,
  children
}: {
  title: string
  description: string
  script: string | null
  notes?: string[]
  error?: string | null
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Dialog open={script !== null} onOpenChange={(open) => !open && onClose()}>
      {script !== null && (
        <DialogContent>
          <div className="flex max-h-[85vh] flex-col">
            <div className="border-b border-line px-5 pt-4 pb-3">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-3">
              {notes.map((note) => (
                <p key={note} className="mb-2 text-[12px] text-muted">
                  {note}
                </p>
              ))}
              <pre
                aria-label="SQL to run"
                className="rounded-[5px] bg-sunken p-3 font-mono text-[12px] wrap-anywhere whitespace-pre-wrap select-text"
              >
                {script}
              </pre>
              {error && (
                <p role="alert" className="mt-3 text-[12px] text-danger select-text">
                  {error}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-line px-5 py-3">{children}</div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
