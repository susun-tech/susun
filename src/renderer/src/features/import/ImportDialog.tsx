import { useEffect, useMemo, useState } from 'react'
import {
  CSV_DELIMITERS,
  DELIMITER_LABELS,
  defaultMapping,
  type CsvDelimiter,
  type CsvField,
  type CsvFile
} from '@shared/csv'
import type { ColumnInfo, TableRef } from '@shared/types'
import { Button, Segmented } from '@renderer/components/ui'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@renderer/components/ui-sdk/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui-sdk/select'
import { Switch } from '@renderer/components/ui-sdk/switch'
import { startImport, useImportDialog } from './imports'

// How many of the file's rows the dialog shows as they will be inserted.
const PREVIEW_ROWS = 5
// The Select's value for a column the file doesn't fill.
const SKIP = 'skip'

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// Whether the first record looks like column names: it names a column, or has no numbers in it.
function looksLikeHeader(first: CsvField[] | undefined, columns: ColumnInfo[]): boolean {
  if (!first) return false
  const names = new Set(columns.map((c) => c.name.toLowerCase()))
  if (first.some((f) => f !== null && names.has(f.trim().toLowerCase()))) return true
  return !first.some((f) => f !== null && f.trim() !== '' && !Number.isNaN(Number(f)))
}

function fieldName(header: CsvField[] | null, i: number): string {
  const name = header?.[i]?.trim()
  return name ? `${name} (field ${i + 1})` : `Field ${i + 1}`
}

// The import dialog, for the table and file the store holds. Rendered once, in the workspace.
export function ImportDialog({ connectionId }: { connectionId: string }): React.JSX.Element {
  const shown = useImportDialog((s) => s.shown)
  const close = useImportDialog((s) => s.close)
  return (
    <Dialog open={shown !== null} onOpenChange={(open) => !open && close()}>
      {shown && (
        <ImportForm
          // A new file starts the form afresh.
          key={shown.file.path}
          connectionId={connectionId}
          table={shown.table}
          initialFile={shown.file}
          onClose={close}
        />
      )}
    </Dialog>
  )
}

type Columns = { columns: ColumnInfo[] } | { error: string } | null

function ImportForm({
  connectionId,
  table,
  initialFile,
  onClose
}: {
  connectionId: string
  table: TableRef
  initialFile: CsvFile
  onClose: () => void
}): React.JSX.Element {
  const [file, setFile] = useState(initialFile)
  const [loaded, setLoaded] = useState<Columns>(null)
  const [header, setHeader] = useState<boolean | null>(null)
  // Each table column's field, by index; null leaves the column to its default.
  const [mapping, setMapping] = useState<(number | null)[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [content, setContent] = useState<HTMLElement | null>(null)

  useEffect(() => {
    let current = true
    window.api.db.listColumns(connectionId, table).then(
      (columns) => current && setLoaded({ columns }),
      (err: Error) => current && setLoaded({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, table])

  const columns = loaded && 'columns' in loaded ? loaded.columns : null
  const fieldCount = file.records[0]?.length ?? 0
  const hasHeader = header ?? (columns ? looksLikeHeader(file.records[0], columns) : true)
  const headerRecord = hasHeader ? (file.records[0] ?? null) : null
  const shownMapping = useMemo(
    () =>
      mapping ??
      (columns
        ? defaultMapping(
            columns.map((c) => c.name),
            headerRecord,
            fieldCount
          )
        : []),
    [mapping, columns, headerRecord, fieldCount]
  )
  const mapped = columns
    ? columns.flatMap((c, i) => {
        const source = shownMapping[i]
        return source === null || source === undefined ? [] : [{ column: c.name, source }]
      })
    : []
  const rows = file.records.slice(hasHeader ? 1 : 0)

  const changeDelimiter = (delimiter: CsvDelimiter): void => {
    window.api.import.previewCsv(file.path, delimiter).then(
      (next) => {
        setFile(next)
        setMapping(null)
        setError(null)
      },
      (err: Error) => setError(err.message)
    )
  }

  const changeFile = (): void => {
    window.api.import.pickCsv().then(
      (next) => {
        if (!next) return
        setFile(next)
        setHeader(null)
        setMapping(null)
        setError(null)
      },
      (err: Error) => setError(err.message)
    )
  }

  const choose = (i: number, value: string): void => {
    const next = [...shownMapping]
    next[i] = value === SKIP ? null : Number(value)
    setMapping(next)
  }

  const submit = (): void => {
    startImport(connectionId, file, {
      table,
      delimiter: file.delimiter,
      header: hasHeader,
      mapping: { columns: mapped.map((m) => m.column), sources: mapped.map((m) => m.source) }
    })
    onClose()
  }

  const fieldItems = [
    { value: SKIP, label: 'Not imported' },
    ...Array.from({ length: fieldCount }, (_, i) => ({
      value: String(i),
      label: fieldName(headerRecord, i)
    }))
  ]

  return (
    <DialogContent ref={setContent}>
      <div className="flex max-h-[85vh] flex-col">
        <div className="border-b border-line px-5 pt-4 pb-3">
          <DialogTitle>Import into “{table.name}”</DialogTitle>
          <DialogDescription>
            Every row goes in one transaction: if the database refuses one, none are kept.
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-3">
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate" title={file.path}>
              <span className="font-medium">{file.name}</span>
              <span className="text-muted"> · {size(file.size)}</span>
            </p>
            <Button onClick={changeFile}>Choose another file…</Button>
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
            <Segmented<CsvDelimiter>
              legend="Fields separated by"
              value={file.delimiter}
              options={CSV_DELIMITERS.map((d) => ({ value: d, label: DELIMITER_LABELS[d] }))}
              onChange={changeDelimiter}
            />
            <label className="flex h-7 items-center gap-2">
              <Switch
                checked={hasHeader}
                onCheckedChange={(checked) => {
                  setHeader(checked)
                  setMapping(null)
                }}
              />
              First row is column names
            </label>
          </div>

          {error && <p className="mt-3 text-[12px] text-danger select-text">{error}</p>}
          {loaded === null && <p className="mt-3 text-[12px] text-muted">Reading the table…</p>}
          {loaded && 'error' in loaded && (
            <p className="mt-3 text-[12px] text-danger select-text">{loaded.error}</p>
          )}

          {columns && (
            <table className="mt-4 w-full border-collapse text-left">
              <caption className="mb-1 text-left text-[12px] text-muted">
                Which field of the file each column takes. A column not imported gets its default.
              </caption>
              <thead className="text-[12px] text-muted">
                <tr>
                  <th className="py-1 pr-3 font-normal">Column</th>
                  <th className="py-1 pr-3 font-normal">Type</th>
                  <th className="py-1 font-normal">From the file</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((c, i) => {
                  const source = shownMapping[i]
                  const value = source === null || source === undefined ? SKIP : String(source)
                  return (
                    <tr key={c.name} className="border-t border-line">
                      <td className="py-1 pr-3 font-medium">{c.name}</td>
                      <td className="py-1 pr-3 font-mono text-[12px] text-muted">{c.dataType}</td>
                      <td className="py-1">
                        <Select
                          container={content ?? undefined}
                          items={fieldItems}
                          value={value}
                          onValueChange={(next) => next && choose(i, next)}
                        >
                          <SelectTrigger aria-label={`Field for ${c.name}`} className="w-64">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {fieldItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}

          {columns && mapped.length > 0 && (
            <Preview columns={mapped.map((m) => m.column)} rows={rows} sources={mapped} />
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="min-w-0 flex-1 text-[12px] text-muted">
            An empty field is NULL; "" in quotes is an empty string. The file is read as UTF-8.
          </p>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={mapped.length === 0} onClick={submit}>
            Import
          </Button>
        </div>
      </div>
    </DialogContent>
  )
}

function Preview({
  columns,
  rows,
  sources
}: {
  columns: string[]
  rows: CsvField[][]
  sources: { source: number }[]
}): React.JSX.Element {
  return (
    <div className="mt-4">
      <h3 className="mb-1 text-[12px] text-muted">
        {rows.length === 0
          ? 'The file has no rows to import.'
          : 'The first rows, as they will be inserted'}
      </h3>
      {rows.length > 0 && (
        <div className="overflow-auto rounded-[5px] ring-1 ring-line">
          <table aria-label="Preview" className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-sunken">
              <tr>
                {columns.map((c) => (
                  <th key={c} className="px-2 py-1 font-medium whitespace-nowrap">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, PREVIEW_ROWS).map((row, r) => (
                // The preview's rows have no id; they don't move.
                <tr key={r} className="border-t border-line">
                  {sources.map(({ source }, c) => {
                    const value = row[source] ?? null
                    return (
                      <td key={c} className="max-w-60 truncate px-2 py-1 font-mono">
                        {value === null ? <span className="text-muted italic">NULL</span> : value}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
