import { Connection, Request, TYPES, type ConnectionConfiguration } from 'tedious'
import type { ColumnMetadata as ColumnMetaData } from 'tedious/lib/token/colmetadata-token-parser'
import {
  ROW_LIMIT,
  type ColumnInfo,
  type ForeignKeyInfo,
  type QueryResult,
  type ServerConnectionConfig,
  type TableInfo,
  type TableRef
} from '@shared/types'
import { STREAM_BATCH, type DbClient, type RowStream } from './client'
import { CONNECT_TIMEOUT_MS, connectError } from './errors'
import type { Route } from './ssh'
import { tlsOptions } from './tls'

// SQL Server, through tedious (MIT, Microsoft's own JavaScript driver). One connection, which
// runs one request at a time, so calls wait their turn. A statement without parameters goes as a
// batch, as SSMS sends it (so CREATE PROCEDURE and SET work); one with parameters through
// sp_executesql, its placeholders `@p1, @p2`.

const LIST_TABLES = `
  select s.name as [schema], o.name as name, case o.type when 'U' then 'table' else 'view' end as type,
    case when exists (
      select 1 from sys.security_predicates sp
      join sys.security_policies p on p.object_id = sp.object_id
      where sp.target_object_id = o.object_id and p.is_enabled = 1
    ) then 1 else 0 end as row_security
  from sys.objects o join sys.schemas s on s.schema_id = o.schema_id
  where o.type in ('U', 'V') and o.is_ms_shipped = 0
  order by s.name, o.name`

// A column's type as it would be declared: `nvarchar(40)`, `decimal(10,2)`, `varchar(max)`.
export const MSSQL_TYPE = `t.name + case
    when t.name in ('varchar', 'char', 'varbinary', 'binary')
      then '(' + case when c.max_length = -1 then 'max' else cast(c.max_length as varchar(10)) end + ')'
    when t.name in ('nvarchar', 'nchar')
      then '(' + case when c.max_length = -1 then 'max' else cast(c.max_length / 2 as varchar(10)) end + ')'
    when t.name in ('decimal', 'numeric')
      then '(' + cast(c.precision as varchar(10)) + ',' + cast(c.scale as varchar(10)) + ')'
    when t.name in ('datetime2', 'time', 'datetimeoffset')
      then '(' + cast(c.scale as varchar(10)) + ')'
    else '' end`

const LIST_COLUMNS = `
  select c.name as name, ${MSSQL_TYPE} as data_type, c.is_nullable as nullable,
    object_definition(c.default_object_id) as default_value,
    case when exists (
      select 1 from sys.indexes i join sys.index_columns ic
        on ic.object_id = i.object_id and ic.index_id = i.index_id
      where i.object_id = c.object_id and i.is_primary_key = 1 and ic.column_id = c.column_id
    ) then 1 else 0 end as primary_key,
    c.is_identity as auto_increment
  from sys.columns c join sys.types t on t.user_type_id = c.user_type_id
  where c.object_id = object_id(quotename(coalesce(@p1, schema_name())) + '.' + quotename(@p2))
  order by c.column_id`

const LIST_FOREIGN_KEYS = `
  select fk.name as name, s.name as [schema], t.name as table_name, pc.name as column_name,
    rs.name as ref_schema, rt.name as ref_table, rc.name as ref_column,
    fk.update_referential_action_desc as on_update, fk.delete_referential_action_desc as on_delete
  from sys.foreign_keys fk
  join sys.foreign_key_columns fkc on fkc.constraint_object_id = fk.object_id
  join sys.tables t on t.object_id = fk.parent_object_id
  join sys.schemas s on s.schema_id = t.schema_id
  join sys.columns pc on pc.object_id = fkc.parent_object_id and pc.column_id = fkc.parent_column_id
  join sys.tables rt on rt.object_id = fk.referenced_object_id
  join sys.schemas rs on rs.schema_id = rt.schema_id
  join sys.columns rc on rc.object_id = fkc.referenced_object_id and rc.column_id = fkc.referenced_column_id
  order by s.name, t.name, fk.name, fkc.constraint_column_id`

function two(n: number): string {
  return String(n).padStart(2, '0')
}

// The fraction of a second as `scale` digits, from a Date's milliseconds and the nanoseconds
// tedious keeps beside them.
function fraction(date: Date, scale: number): string {
  if (scale <= 0) return ''
  const nanos = (date as Date & { nanosecondsDelta?: number }).nanosecondsDelta ?? 0
  const sevenDigits = date.getUTCMilliseconds() * 10000 + Math.round(nanos * 1e7)
  return `.${String(sevenDigits).padStart(7, '0').slice(0, scale)}`
}

// A value as Susun keeps it: dates and times as text, as SQL Server writes them (tedious reads
// them as UTC, so the UTC fields are the stored ones), the rest as tedious reads them (bigint is
// already text).
function fromServer(value: unknown, meta: ColumnMetaData): unknown {
  if (!(value instanceof Date)) return value
  const type = meta.type.name
  const scale = meta.scale ?? 7
  const day = `${value.getUTCFullYear()}-${two(value.getUTCMonth() + 1)}-${two(value.getUTCDate())}`
  const time = `${two(value.getUTCHours())}:${two(value.getUTCMinutes())}:${two(value.getUTCSeconds())}`
  switch (type) {
    case 'Date':
    case 'DateN':
      return day
    case 'Time':
    case 'TimeN':
      return `${time}${fraction(value, scale)}`
    case 'DateTime2':
    case 'DateTime2N':
      return `${day} ${time}${fraction(value, scale)}`
    case 'DateTimeOffset':
    case 'DateTimeOffsetN':
      // tedious gives the moment in UTC and drops the offset it was stored with.
      return `${day} ${time}${fraction(value, scale)} +00:00`
    case 'SmallDateTime':
      return `${day} ${time}`
    case 'DateTimeN':
      // tedious names a nullable smalldatetime as it does a nullable datetime: its 4 bytes tell.
      if (meta.dataLength === 4) return `${day} ${time}`
      return `${day} ${time}.${String(value.getUTCMilliseconds()).padStart(3, '0')}`
    default:
      // datetime: to the millisecond, as SQL Server shows it.
      return `${day} ${time}.${String(value.getUTCMilliseconds()).padStart(3, '0')}`
  }
}

// A parameter's type for its value: text goes as nvarchar, which SQL Server converts to the
// column's type as it would a literal.
function addParameter(request: Request, name: string, value: unknown): void {
  if (value === null || value === undefined) request.addParameter(name, TYPES.NVarChar, null)
  else if (typeof value === 'boolean') request.addParameter(name, TYPES.Bit, value)
  else if (typeof value === 'number') {
    if (Number.isInteger(value) && Math.abs(value) <= 2147483647) {
      request.addParameter(name, TYPES.Int, value)
    } else if (Number.isInteger(value)) request.addParameter(name, TYPES.BigInt, String(value))
    else request.addParameter(name, TYPES.Float, value)
  } else if (typeof value === 'bigint') request.addParameter(name, TYPES.BigInt, value.toString())
  else if (value instanceof Uint8Array) {
    request.addParameter(name, TYPES.VarBinary, Buffer.from(value), { length: Infinity })
  } else request.addParameter(name, TYPES.NVarChar, String(value as string))
}

function connectionConfig(config: ServerConnectionConfig, route?: Route): ConnectionConfiguration {
  const tls = tlsOptions(config.ssl, config.tls)
  return {
    server: config.host,
    authentication: {
      type: 'default',
      options: { userName: config.user, password: config.password }
    },
    options: {
      port: config.port,
      ...(config.database ? { database: config.database } : {}),
      encrypt: tls !== undefined,
      trustServerCertificate: tls ? !tls.rejectUnauthorized : true,
      ...(tls && (tls.ca || tls.cert)
        ? { cryptoCredentialsDetails: { ca: tls.ca, cert: tls.cert, key: tls.key } }
        : {}),
      connectTimeout: CONNECT_TIMEOUT_MS,
      // Queries run as long as they take; Cancel stops one.
      requestTimeout: 0,
      appName: 'Susun',
      rowCollectionOnRequestCompletion: false,
      useUTC: true,
      ...(route
        ? {
            connector: () =>
              new Promise((resolve, reject) => {
                const socket = route.socket().connect()
                socket.once('connect', () => resolve(socket as never))
                socket.once('error', reject)
              })
          }
        : {})
    }
  }
}

async function connected(config: ServerConnectionConfig, route?: Route): Promise<Connection> {
  const conn = new Connection(connectionConfig(config, route))
  // A dropped connection emits 'error'; unhandled, it would crash the main process.
  conn.on('error', (err) => console.error('sql server connection error:', err.message))
  await new Promise<void>((resolve, reject) =>
    conn.connect((err) => (err ? reject(connectError(err, config)) : resolve()))
  )
  return conn
}

interface Read {
  columns: string[]
  rows: unknown[][]
  // Rows of the first result set, or rows the statements changed when there is none.
  rowCount: number
}

export class MssqlClient implements DbClient, RowStream {
  private conn?: Connection
  private turn: Promise<unknown> = Promise.resolve()
  private running?: Request
  private lostListener?: (reason: string) => void

  // `route`: an SSH tunnel's, which every connection it makes goes through (ssh.ts).
  constructor(
    private readonly config: ServerConnectionConfig,
    private readonly route?: Route
  ) {}

  async connect(): Promise<void> {
    const conn = await connected(this.config, this.route)
    this.conn = conn
    const lost = (reason: string): void => {
      if (this.conn === conn) {
        this.conn = undefined
        this.lostListener?.(reason)
      }
    }
    conn.on('end', () => lost('Connection closed'))
    conn.on('error', (err) => lost(err.message))
  }

  async disconnect(): Promise<void> {
    const conn = this.conn
    // First, so that its ending doesn't count as losing it.
    this.conn = undefined
    if (!conn) return
    await new Promise<void>((resolve) => {
      conn.once('end', () => resolve())
      conn.close()
    })
  }

  onLost(listener: (reason: string) => void): void {
    this.lostListener = listener
  }

  private connection(): Connection {
    if (!this.conn) throw new Error('Not connected')
    return this.conn
  }

  // Runs `work` once every call before it has settled: the connection takes one request at a time.
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work, work)
    this.turn = result.catch(() => undefined)
    return result
  }

  // One request. `onRows` takes the first result set's rows as they come, and may hold the next
  // ones back by returning a promise; without it, the first ROW_LIMIT are kept.
  private request(
    sql: string,
    params: unknown[],
    onRows?: (columns: string[], row: unknown[], request: Request) => void
  ): Promise<Read> {
    return this.exclusive(
      () =>
        new Promise<Read>((resolve, reject) => {
          const conn = this.connection()
          let columns: string[] | undefined
          let metadata: ColumnMetaData[] = []
          let resultSets = 0
          const rows: unknown[][] = []
          let total = 0
          const request = new Request(sql, (err, rowCount) => {
            this.running = undefined
            if (err) return reject(err)
            if (!columns) resolve({ columns: [], rows: [], rowCount: rowCount ?? 0 })
            else resolve({ columns, rows, rowCount: total })
          })
          params.forEach((value, i) => addParameter(request, `p${i + 1}`, value))
          request.on('columnMetadata', (cols) => {
            resultSets++
            if (resultSets > 1) return
            metadata = Array.isArray(cols) ? cols : Object.values(cols)
            columns = metadata.map((c) => c.colName)
          })
          request.on('row', (values) => {
            if (resultSets > 1) return
            const list = Array.isArray(values) ? values : Object.values(values)
            const row = list.map((v, i) => fromServer(v.value, metadata[i]))
            total++
            if (onRows) onRows(columns ?? [], row, request)
            else if (rows.length < ROW_LIMIT) rows.push(row)
          })
          this.running = request
          if (params.length) conn.execSql(request)
          else conn.execSqlBatch(request)
        })
    )
  }

  async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const start = performance.now()
    const { columns, rows, rowCount } = await this.request(sql, params)
    return {
      columns,
      rows,
      rowCount,
      ...(columns.length && rowCount > ROW_LIMIT ? { truncated: true } : {}),
      durationMs: performance.now() - start
    }
  }

  // The rows a batch at a time, holding the request while each batch is written.
  async stream(
    sql: string,
    params: unknown[],
    onBatch: (columns: string[], rows: unknown[][]) => Promise<void>
  ): Promise<number> {
    let batch: unknown[][] = []
    let seenColumns: string[] = []
    let failure: Error | undefined
    let writing: Promise<void> = Promise.resolve()
    const reading = this.request(sql, params, (columns, row, request) => {
      seenColumns = columns
      batch.push(row)
      if (batch.length < STREAM_BATCH) return
      const full = batch
      batch = []
      request.pause()
      writing = writing
        .then(() => onBatch(columns, full))
        .then(
          () => request.resume(),
          (err: Error) => {
            failure = err
            this.connection().cancel()
          }
        )
    })
    // A batch that failed cancelled the request; its own error is the one that counts.
    const read = await reading.catch((err: Error) => {
      throw failure ?? err
    })
    await writing
    if (failure) throw failure
    if (batch.length > 0 || read.rowCount === 0)
      await onBatch(read.columns.length ? read.columns : seenColumns, batch)
    return read.rowCount
  }

  // Sends SQL Server an attention, which stops the request running; it then rejects.
  async cancel(): Promise<void> {
    if (this.running && this.conn) this.conn.cancel()
  }

  async listTables(): Promise<TableInfo[]> {
    const { rows } = await this.query(LIST_TABLES)
    return rows.map((r) => ({
      schema: String(r[0]),
      name: String(r[1]),
      type: r[2] === 'view' ? 'view' : 'table',
      ...(r[3] ? { rowSecurity: true } : {})
    }))
  }

  async listColumns(table: TableRef): Promise<ColumnInfo[]> {
    const { rows } = await this.query(LIST_COLUMNS, [table.schema ?? null, table.name])
    return rows.map((r) => ({
      name: String(r[0]),
      dataType: String(r[1]),
      nullable: Boolean(r[2]),
      defaultValue: r[3] === null ? null : String(r[3] as string),
      primaryKey: Boolean(r[4]),
      ...(r[5] ? { autoIncrement: true } : {})
    }))
  }

  async listColumnsOf(tables: TableRef[]): Promise<ColumnInfo[][]> {
    const out: ColumnInfo[][] = []
    for (const table of tables) out.push(await this.listColumns(table))
    return out
  }

  async listForeignKeys(): Promise<ForeignKeyInfo[]> {
    const { rows } = await this.query(LIST_FOREIGN_KEYS)
    const keys: ForeignKeyInfo[] = []
    for (const r of rows) {
      const [name, schema, table, column, refSchema, refTable, refColumn, onUpdate, onDelete] =
        r.map((v) => String(v as string))
      let last = keys.at(-1)
      if (
        !last ||
        last.name !== name ||
        last.table.name !== table ||
        last.table.schema !== schema
      ) {
        last = {
          name,
          table: { schema, name: table },
          columns: [],
          references: { schema: refSchema, name: refTable },
          referencedColumns: [],
          onUpdate: onUpdate.replace('_', ' ').toLowerCase(),
          onDelete: onDelete.replace('_', ' ').toLowerCase()
        }
        keys.push(last)
      }
      last.columns.push(column)
      last.referencedColumns.push(refColumn)
    }
    return keys
  }
}
