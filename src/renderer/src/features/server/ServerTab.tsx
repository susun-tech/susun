import { useEffect, useState } from 'react'
import {
  SERVER_VIEWS_OF,
  SERVER_VIEW_LABELS,
  canStopQuery,
  killSql,
  processesSql,
  statusSql,
  variablesSql,
  type ServerView
} from '@shared/server'
import type { DbType, QueryResult } from '@shared/types'
import { RefreshIcon } from '@renderer/components/icons'
import { ResultGrid } from '@renderer/components/ResultGrid'
import { formatCell } from '@renderer/components/grid'
import { Button, IconButton, Segmented, TextInput } from '@renderer/components/ui'
import { Switch } from '@renderer/components/ui-sdk/switch'
import { useSession } from '@renderer/store/session'
import { useTabs, type ServerTabState } from '@renderer/store/tabs'
import { Users } from './Users'

type Loaded = { result: QueryResult } | { error: string }

// How often the process list reads again while Every 5 seconds is on.
const REFRESH_MS = 5000

// Reads a query on the connection's own session, again when `version` changes.
function useQuery(connectionId: string, sql: string | null, version: number): Loaded | null {
  const [loaded, setLoaded] = useState<{ sql: string; version: number; value: Loaded } | null>(null)
  const reconnects = useSession((s) => s.reconnects)
  useEffect(() => {
    if (!sql) return
    let current = true
    window.api.db.query(connectionId, sql).then(
      (result) => current && setLoaded({ sql, version, value: { result } }),
      (err: Error) => current && setLoaded({ sql, version, value: { error: err.message } })
    )
    return () => {
      current = false
    }
  }, [connectionId, sql, version, reconnects])
  // A new query shows nothing of the last one's rows; a reload of the same one keeps them.
  return loaded && loaded.sql === sql ? loaded.value : null
}

// The Server tab: the server's processes (with Kill), settings, counters and accounts, as each
// database has them (SQLite: its settings and size). Opened from the connection bar's menu.
export function ServerTab({
  tab,
  connectionId,
  type
}: {
  tab: ServerTabState
  connectionId: string
  type: DbType
}): React.JSX.Element {
  const views = SERVER_VIEWS_OF[type]
  const view: ServerView = views.includes(tab.view) ? tab.view : views[0]
  const [version, setVersion] = useState(0)
  const reload = (): void => setVersion((v) => v + 1)

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-3">
        <h2 className="font-semibold">Server</h2>
        <div className="ml-auto flex items-center gap-2">
          <IconButton label={`Reload ${SERVER_VIEW_LABELS[view].toLowerCase()}`} onClick={reload}>
            <RefreshIcon />
          </IconButton>
          <Segmented
            legend="Show"
            hideLegend
            value={view}
            options={views.map((v) => ({ value: v, label: SERVER_VIEW_LABELS[v] }))}
            onChange={(next) => useTabs.getState().setServerView(tab.id, next)}
          />
        </div>
      </div>
      {view === 'processes' && (
        <Processes connectionId={connectionId} type={type} version={version} reload={reload} />
      )}
      {(view === 'variables' || view === 'status') && (
        <Settings
          key={view}
          tabId={tab.id}
          connectionId={connectionId}
          sql={view === 'variables' ? variablesSql(type) : statusSql(type)}
          label={SERVER_VIEW_LABELS[view]}
          version={version}
        />
      )}
      {view === 'users' && (
        <Users connectionId={connectionId} type={type} version={version} reload={reload} />
      )}
    </div>
  )
}

function Problem({ loaded }: { loaded: Loaded | null }): React.JSX.Element | null {
  if (loaded === null) return <p className="px-4 py-3 text-[12px] text-muted">Loading…</p>
  if ('error' in loaded) {
    return <p className="px-4 py-3 text-[12px] text-danger select-text">{loaded.error}</p>
  }
  return null
}

// The settings or counters, a row each, filtered by name.
function Settings({
  tabId,
  connectionId,
  sql,
  label,
  version
}: {
  tabId: string
  connectionId: string
  sql: string
  label: string
  version: number
}): React.JSX.Element {
  const loaded = useQuery(connectionId, sql, version)
  const [filter, setFilter] = useState('')
  if (loaded === null || 'error' in loaded) return <Problem loaded={loaded} />
  const needle = filter.trim().toLowerCase()
  const rows = needle
    ? loaded.result.rows.filter((r) => String(r[0]).toLowerCase().includes(needle))
    : loaded.result.rows
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <TextInput
          aria-label={`Filter ${label.toLowerCase()}`}
          placeholder="Filter by name"
          className="w-64"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="text-[12px] text-muted">
          {rows.length.toLocaleString()} of {loaded.result.rows.length.toLocaleString()}
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <ResultGrid tabId={tabId} columns={loaded.result.columns} rows={rows} />
      </div>
    </div>
  )
}

// The connections to the server, each with Stop query (where the database can) and End connection.
function Processes({
  connectionId,
  type,
  version,
  reload
}: {
  connectionId: string
  type: DbType
  version: number
  reload: () => void
}): React.JSX.Element {
  const [ticks, setTicks] = useState(0)
  const [auto, setAuto] = useState(false)
  const loaded = useQuery(connectionId, processesSql(type), version + ticks)

  useEffect(() => {
    if (!auto) return
    const timer = setInterval(() => setTicks((n) => n + 1), REFRESH_MS)
    return () => clearInterval(timer)
  }, [auto])

  const kill = async (id: unknown, what: 'query' | 'connection'): Promise<void> => {
    const message =
      what === 'query'
        ? `Stop what connection ${String(id)} is running?`
        : `End connection ${String(id)}?`
    const detail =
      what === 'query'
        ? 'Its statement fails with an error; the connection stays open.'
        : 'Whatever it is running stops, and an open transaction is rolled back.'
    const confirmed = await window.api.dialog.confirm(
      message,
      detail,
      what === 'query' ? 'Stop query' : 'End connection'
    )
    if (!confirmed) return
    try {
      await window.api.db.query(connectionId, killSql(type, id as string, what))
    } catch (err) {
      await window.api.dialog.showError('Couldn’t do that', (err as Error).message)
    }
    reload()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <label className="flex items-center gap-2 text-[12px]">
          <Switch checked={auto} onCheckedChange={setAuto} />
          Every 5 seconds
        </label>
        {loaded && 'result' in loaded && (
          <span className="ml-auto text-[12px] text-muted">
            {loaded.result.rows.length} other{' '}
            {loaded.result.rows.length === 1 ? 'connection' : 'connections'}
          </span>
        )}
      </div>
      {loaded === null || 'error' in loaded ? (
        <Problem loaded={loaded} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table aria-label="Processes" className="w-full border-collapse text-[12px]">
            <thead className="sticky top-0 bg-surface">
              <tr>
                {loaded.result.columns.map((c) => (
                  <th
                    key={c}
                    className="px-2 py-1 text-left font-normal whitespace-nowrap text-muted"
                  >
                    {c}
                  </th>
                ))}
                <th className="px-2 py-1" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {loaded.result.rows.map((row) => (
                <tr key={String(row[0])} className="border-t border-line align-top">
                  {row.map((value, i) => (
                    <td
                      key={loaded.result.columns[i]}
                      className={`px-2 py-1 select-text ${i === row.length - 1 ? 'max-w-[40ch] truncate font-mono' : 'whitespace-nowrap'}`}
                      title={
                        i === row.length - 1 && value !== null ? String(value as string) : undefined
                      }
                    >
                      {value === null ? <span className="text-muted">—</span> : formatCell(value)}
                    </td>
                  ))}
                  <td className="px-2 py-0.5 whitespace-nowrap">
                    {canStopQuery(type) && (
                      <>
                        <Button
                          className="h-6 px-2 text-[12px]"
                          onClick={() => void kill(row[0], 'query')}
                        >
                          Stop query
                        </Button>{' '}
                      </>
                    )}
                    <Button
                      variant="danger"
                      className="h-6 px-2 text-[12px]"
                      onClick={() => void kill(row[0], 'connection')}
                    >
                      End connection
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loaded.result.rows.length === 0 && (
            <p className="px-3 py-2 text-[12px] text-muted">
              No other connection to the server is open.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
