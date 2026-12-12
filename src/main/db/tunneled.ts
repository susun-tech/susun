import type {
  ColumnInfo,
  ForeignKeyInfo,
  QueryResult,
  SshConfig,
  TableInfo,
  TableRef
} from '@shared/types'
import type { StreamingClient } from './client'
import { openTunnel, type Route, type Target } from './ssh'

// A server connection reached through an SSH server: connecting opens the tunnel (or shares one
// already open), then the database client made for its route; disconnecting, or losing the
// connection, lets the tunnel go.
export class TunneledClient implements StreamingClient {
  private client?: StreamingClient
  private release?: () => void
  private lostListener?: (reason: string) => void

  constructor(
    private readonly ssh: SshConfig,
    private readonly target: Target,
    private readonly make: (route: Route) => StreamingClient
  ) {}

  async connect(): Promise<void> {
    const { route, release } = await openTunnel(this.ssh, this.target)
    this.release = release
    const client = this.make(route)
    client.onLost((reason) => {
      this.release?.()
      this.lostListener?.(reason)
    })
    try {
      await client.connect()
    } catch (err) {
      release()
      throw err
    }
    this.client = client
  }

  async disconnect(): Promise<void> {
    try {
      await this.client?.disconnect()
    } finally {
      this.release?.()
    }
  }

  private connected(): StreamingClient {
    if (!this.client) throw new Error('Not connected')
    return this.client
  }

  listTables(): Promise<TableInfo[]> {
    return this.connected().listTables()
  }

  listColumns(table: TableRef): Promise<ColumnInfo[]> {
    return this.connected().listColumns(table)
  }

  listColumnsOf(tables: TableRef[]): Promise<ColumnInfo[][]> {
    return this.connected().listColumnsOf(tables)
  }

  listForeignKeys(): Promise<ForeignKeyInfo[]> {
    return this.connected().listForeignKeys()
  }

  query(sql: string, params?: unknown[]): Promise<QueryResult> {
    return this.connected().query(sql, params)
  }

  async cancel(): Promise<void> {
    await this.client?.cancel()
  }

  onLost(listener: (reason: string) => void): void {
    this.lostListener = listener
  }

  stream(
    sql: string,
    params: unknown[],
    onBatch: (columns: string[], rows: unknown[][]) => Promise<void>
  ): Promise<number> {
    return this.connected().stream(sql, params, onBatch)
  }
}
