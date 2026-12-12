import { qualifiedName, quoteIdent } from './sql'
import type { DbType, TableRef } from './types'

// The SQL of the Server tab's tools (features/server) and a table's Maintenance menu, for each
// database. Pure, with unit tests in server.test.ts. Everything here is shown to the user before
// it changes anything.

export const SERVER_VIEWS = ['processes', 'variables', 'status', 'users'] as const

export type ServerView = (typeof SERVER_VIEWS)[number]

export const SERVER_VIEW_LABELS: Record<ServerView, string> = {
  processes: 'Processes',
  variables: 'Variables',
  status: 'Status',
  users: 'Users'
}

// The views each database has: SQLite has no server, so no processes and no accounts.
export const SERVER_VIEWS_OF: Record<DbType, ServerView[]> = {
  postgres: ['processes', 'variables', 'status', 'users'],
  mysql: ['processes', 'variables', 'status', 'users'],
  mssql: ['processes', 'variables', 'status', 'users'],
  sqlite: ['variables', 'status']
}

// Whether a connection's running statement can be stopped without ending it: SQL Server can only
// end another connection (KILL); its client stops its own statement itself.
export function canStopQuery(type: DbType): boolean {
  return type !== 'mssql'
}

// The connections to the server, with what each is running; the first column is the id Kill takes.
export function processesSql(type: DbType): string | null {
  if (type === 'postgres') {
    return `select pid as "Id", usename as "User", datname as "Database", client_addr::text as "Host",
  application_name as "Program", state as "State",
  date_trunc('second', now() - coalesce(query_start, backend_start))::text as "Time",
  wait_event as "Waiting for", query as "Query"
from pg_stat_activity
where pid <> pg_backend_pid() and backend_type = 'client backend'
order by query_start nulls last`
  }
  if (type === 'mssql') {
    return `select s.session_id as Id, s.login_name as [User], db_name(s.database_id) as [Database],
  s.host_name as Host, s.program_name as Program, coalesce(r.status, s.status) as State,
  datediff(second, coalesce(r.start_time, s.last_request_start_time), sysdatetime()) as Seconds,
  r.wait_type as [Waiting for], t.text as Query
from sys.dm_exec_sessions s
left join sys.dm_exec_requests r on r.session_id = s.session_id
outer apply sys.dm_exec_sql_text(r.sql_handle) t
where s.is_user_process = 1 and s.session_id <> @@spid
order by s.session_id`
  }
  if (type === 'mysql') {
    return `select id as Id, user as User, db as \`Database\`, host as Host, command as Command,
  time as Time, state as State, info as Query
from information_schema.processlist
where id <> connection_id()
order by time desc`
  }
  return null
}

// Stops what a connection is running (`query`), or ends the connection.
export function killSql(type: DbType, id: string | number, what: 'query' | 'connection'): string {
  const n = Number(id)
  if (!Number.isInteger(n)) throw new Error(`Not a connection id: ${String(id)}`)
  if (type === 'postgres') {
    return what === 'query' ? `select pg_cancel_backend(${n})` : `select pg_terminate_backend(${n})`
  }
  if (type === 'mssql') {
    if (what === 'query') throw new Error('SQL Server can only end another connection.')
    return `kill ${n}`
  }
  return what === 'query' ? `kill query ${n}` : `kill ${n}`
}

// The server's settings, a row each: its name and value first.
export function variablesSql(type: DbType): string {
  if (type === 'postgres') {
    return `select name as "Name", setting as "Value", unit as "Unit", context as "Changes need",
  short_desc as "Description"
from pg_settings order by name`
  }
  if (type === 'mysql') return 'show global variables'
  if (type === 'mssql') {
    return `select name as Name, cast(value_in_use as nvarchar(100)) as Value,
  cast(value as nvarchar(100)) as Configured, description as Description
from sys.configurations order by name`
  }
  return `select 'journal_mode' as Name, journal_mode as Value from pragma_journal_mode
union all select 'synchronous', synchronous from pragma_synchronous
union all select 'foreign_keys', foreign_keys from pragma_foreign_keys
union all select 'page_size', page_size from pragma_page_size
union all select 'cache_size', cache_size from pragma_cache_size
union all select 'auto_vacuum', auto_vacuum from pragma_auto_vacuum
union all select 'encoding', encoding from pragma_encoding
union all select 'user_version', user_version from pragma_user_version
union all select 'busy_timeout', timeout from pragma_busy_timeout`
}

// How the server is doing: its counters, a row each.
export function statusSql(type: DbType): string {
  if (type === 'postgres') {
    return `select 'Version' as "Name", version() as "Value"
union all select 'Running for', date_trunc('second', now() - pg_postmaster_start_time())::text
union all select 'Connections', count(*)::text from pg_stat_activity where backend_type = 'client backend'
union all select 'Database size', pg_size_pretty(pg_database_size(current_database()))
union all select key, value from pg_stat_database d,
  lateral (values
    ('Transactions committed', d.xact_commit::text),
    ('Transactions rolled back', d.xact_rollback::text),
    ('Blocks read', d.blks_read::text),
    ('Blocks found in cache', d.blks_hit::text),
    ('Rows returned', d.tup_returned::text),
    ('Rows inserted', d.tup_inserted::text),
    ('Rows updated', d.tup_updated::text),
    ('Rows deleted', d.tup_deleted::text),
    ('Deadlocks', d.deadlocks::text)
  ) as s(key, value)
  where d.datname = current_database()`
  }
  if (type === 'mysql') return 'show global status'
  if (type === 'mssql') {
    return `select N'Version' as Name, cast(@@version as nvarchar(max)) as Value
union all select N'Running since', convert(nvarchar(max), sqlserver_start_time, 120) from sys.dm_os_sys_info
union all select N'Connections', cast(count(*) as nvarchar(max)) from sys.dm_exec_sessions where is_user_process = 1
union all select N'Database size (MB)', cast(sum(cast(size as bigint)) * 8 / 1024 as nvarchar(max)) from sys.database_files
union all select rtrim(counter_name), cast(cntr_value as nvarchar(max)) from sys.dm_os_performance_counters
  where object_name like N'%:General Statistics%' or object_name like N'%:SQL Statistics%'`
  }
  return `select 'SQLite version' as Name, sqlite_version() as Value
union all select 'Pages', page_count from pragma_page_count
union all select 'Free pages', freelist_count from pragma_freelist_count
union all select 'Size in bytes', (select page_count from pragma_page_count) * (select page_size from pragma_page_size)`
}

// The accounts: Postgres's roles that can log in or own things (not its built-in ones), MySQL's
// users by name and host.
export function usersSql(type: DbType): string | null {
  if (type === 'postgres') {
    return `select rolname as "Name", rolcanlogin as "Can log in", rolsuper as "Superuser",
  rolcreatedb as "Creates databases", rolcreaterole as "Creates roles",
  rolconnlimit as "Connection limit", rolvaliduntil::text as "Valid until"
from pg_roles where rolname !~ '^pg_' order by rolname`
  }
  if (type === 'mssql') {
    return `select name as Name, type_desc as Kind, is_disabled as Disabled,
  default_database_name as [Default database]
from sys.server_principals
where type in ('S', 'U', 'G') and name not like '##%' order by name`
  }
  if (type === 'mysql') {
    // Only what MySQL's and MariaDB's mysql.user both have.
    return 'select user as User, host as Host from mysql.user order by user, host'
  }
  return null
}

// An account as SQL names it: a Postgres role, or MySQL's 'user'@'host'.
export function accountName(type: DbType, user: string, host = '%'): string {
  if (type === 'postgres' || type === 'mssql') return quoteIdent(type, user)
  const quote = (s: string): string => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
  return `${quote(user)}@${quote(host)}`
}

function literal(type: DbType, text: string): string {
  const escaped = type === 'mysql' ? text.replaceAll('\\', '\\\\') : text
  return `${type === 'mssql' ? 'N' : ''}'${escaped.replaceAll("'", "''")}'`
}

// What an account has been granted, as statements.
export function grantsSql(type: DbType, user: string, host?: string): string | null {
  if (type === 'mysql') return `show grants for ${accountName(type, user, host)}`
  if (type === 'mssql') {
    // A login's rights in this database are its database user's, found by its sid.
    // The catalogs' columns differ in collation, which a UNION won't mix.
    return `select p.permission_name collate database_default as Privilege,
  coalesce(schema_name(o.schema_id) + '.' + o.name, p.class_desc) collate database_default as [On]
from sys.database_permissions p
join sys.database_principals u on u.principal_id = p.grantee_principal_id
join sys.server_principals l on l.sid = u.sid
left join sys.objects o on p.class = 1 and o.object_id = p.major_id
where l.name = ${literal(type, user)} and p.state in ('G', 'W')
union all
select ('member of ' + r.name) collate database_default, ''
from sys.database_role_members m
join sys.database_principals r on r.principal_id = m.role_principal_id
join sys.database_principals u on u.principal_id = m.member_principal_id
join sys.server_principals l on l.sid = u.sid
where l.name = ${literal(type, user)}
order by 2, 1`
  }
  if (type === 'postgres') {
    return `select privilege_type as "Privilege", table_schema || '.' || table_name as "On"
from information_schema.role_table_grants where grantee = ${literal(type, user)}
union all
select 'member of ' || r.rolname, '' from pg_auth_members m
join pg_roles r on r.oid = m.roleid join pg_roles u on u.oid = m.member
where u.rolname = ${literal(type, user)}
order by 2, 1`
  }
  return null
}

export function createUserSql(type: DbType, user: string, password: string, host = '%'): string {
  if (type === 'mssql') {
    // A login for the server, and a user for it in this database.
    const name = accountName(type, user)
    return `create login ${name} with password = ${literal(type, password)}; create user ${name} for login ${name}`
  }
  if (type === 'postgres') {
    return `create role ${accountName(type, user)} login password ${literal(type, password)}`
  }
  return `create user ${accountName(type, user, host)} identified by ${literal(type, password)}`
}

export function passwordSql(type: DbType, user: string, password: string, host = '%'): string {
  if (type === 'mssql') {
    return `alter login ${accountName(type, user)} with password = ${literal(type, password)}`
  }
  if (type === 'postgres') {
    return `alter role ${accountName(type, user)} password ${literal(type, password)}`
  }
  return `alter user ${accountName(type, user, host)} identified by ${literal(type, password)}`
}

// Postgres won't drop a role that owns something or was granted something, so DROP OWNED goes
// first: it revokes what the role was granted in this database and drops what it owns here.
export function dropUserSql(type: DbType, user: string, host = '%'): string[] {
  if (type === 'postgres') {
    const role = accountName(type, user)
    return [`drop owned by ${role}`, `drop role ${role}`]
  }
  if (type === 'mssql') {
    const name = accountName(type, user)
    // The login first: it fails while connected, which then leaves everything as it was.
    return [`drop login ${name}`, `drop user if exists ${name}`]
  }
  return [`drop user ${accountName(type, user, host)}`]
}

export const GRANTABLE = ['select', 'insert', 'update', 'delete'] as const

export type Grantable = (typeof GRANTABLE)[number]

// Grants (or revokes) privileges on a table, or on every table: on Postgres every table in the
// schema, on MySQL every table in the database.
export function grantSql(
  type: DbType,
  grant: boolean,
  privileges: Grantable[],
  on: TableRef | { all: true; schema?: string },
  user: string,
  host = '%'
): string {
  const what = privileges.join(', ')
  let target: string
  if ('all' in on) {
    target =
      type === 'postgres'
        ? `all tables in schema ${quoteIdent(type, on.schema ?? 'public')}`
        : type === 'mssql'
          ? `schema::${quoteIdent(type, on.schema ?? 'dbo')}`
          : `${on.schema ? quoteIdent(type, on.schema) : '*'}.*`
  } else {
    target = qualifiedName(type, on)
  }
  const who = accountName(type, user, host)
  return grant ? `grant ${what} on ${target} to ${who}` : `revoke ${what} on ${target} from ${who}`
}

// A table's maintenance, as each database has it: what each item does, and its SQL. The results
// (MySQL's CHECK says what it found) show as a query's.
export interface Maintenance {
  label: string
  sql: string
}

export function maintenanceOf(type: DbType, table: TableRef): Maintenance[] {
  const t = qualifiedName(type, table)
  if (type === 'postgres') {
    return [
      { label: 'Analyze', sql: `analyze verbose ${t}` },
      { label: 'Vacuum', sql: `vacuum (verbose, analyze) ${t}` },
      { label: 'Reindex', sql: `reindex table ${t}` }
    ]
  }
  if (type === 'mysql') {
    return [
      { label: 'Analyze', sql: `analyze table ${t}` },
      { label: 'Check', sql: `check table ${t}` },
      { label: 'Optimize', sql: `optimize table ${t}` },
      { label: 'Repair', sql: `repair table ${t}` }
    ]
  }
  if (type === 'mssql') {
    return [
      { label: 'Update statistics', sql: `update statistics ${t}` },
      { label: 'Check', sql: `dbcc checktable (${literal(type, t)})` },
      { label: 'Rebuild indexes', sql: `alter index all on ${t} rebuild` }
    ]
  }
  return [
    { label: 'Analyze', sql: `analyze ${t}` },
    { label: 'Check integrity', sql: `pragma integrity_check(${quoteIdent(type, table.name)})` },
    { label: 'Reindex', sql: `reindex ${t}` }
  ]
}
