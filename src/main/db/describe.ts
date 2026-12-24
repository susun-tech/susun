import type {
  ColumnDef,
  FkAction,
  ForeignKeyDef,
  IndexDef,
  RowPolicy,
  RowSecurity,
  TableDef
} from '@shared/ddl'
import type { DbType, QueryResult, TableRef } from '@shared/types'
import type { DbClient } from './client'
import { MSSQL_TYPE } from './mssql'

// A table's whole definition (src/shared/ddl.ts), read from each database's catalog through
// ordinary queries, so any session's client can read it.

// Anything that runs a query: a session's client.
type Queries = Pick<DbClient, 'query'>

type Row = Record<string, unknown>

// A result's rows as objects, by lowercase column name.
function records(result: QueryResult): Row[] {
  const names = result.columns.map((c) => c.toLowerCase())
  return result.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])))
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value as string | number)
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't'
}

function action(value: unknown): FkAction {
  const word = text(value).toLowerCase().replace('_', ' ')
  return (
    (['restrict', 'cascade', 'set null', 'set default'] as const).find((a) => a === word) ??
    'no action'
  )
}

export async function describeTable(
  client: Queries,
  type: DbType,
  table: TableRef
): Promise<TableDef> {
  switch (type) {
    case 'postgres':
      return describePostgres(client, table)
    case 'mysql':
      return describeMysql(client, table)
    case 'mssql':
      return describeMssql(client, table)
    case 'sqlite':
      return describeSqlite(client, table)
  }
}

// --- PostgreSQL -----------------------------------------------------------------------------

// The names of a table's columns at the numbers in a key, in order, as JSON text.
const pgNames = (array: string, table: string): string =>
  `(select json_agg(a.attname order by k.o) from unnest(${array}) with ordinality k(n, o)
    join pg_attribute a on a.attrelid = ${table} and a.attnum = k.n)::text`

async function describePostgres(client: Queries, table: TableRef): Promise<TableDef> {
  const found = records(
    await client.query(
      `select c.oid::text as oid, n.nspname as schema, c.relkind in ('v', 'm') as view,
         c.relkind in ('r', 'p') as securable, c.relrowsecurity as secured,
         c.relforcerowsecurity as forced
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = coalesce($1, current_schema()) and c.relname = $2`,
      [table.schema ?? null, table.name]
    )
  )[0]
  if (!found) throw new Error(`There’s no table “${table.name}”.`)
  const oid = text(found.oid)
  const columns = records(
    await client.query(
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
         not a.attnotnull as nullable, a.attidentity <> '' as identity, a.attgenerated <> '' as generated,
         a.attgenerated = 's' as stored,
         pg_get_expr(d.adbin, d.adrelid) as expr, coalesce(col_description(a.attrelid, a.attnum), '') as comment
       from pg_attribute a
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = $1::oid and a.attnum > 0 and not a.attisdropped
       order by a.attnum`,
      [oid]
    )
  ).map((r): ColumnDef => ({
    name: text(r.name),
    type: text(r.type),
    nullable: flag(r.nullable),
    default: flag(r.generated) || r.expr === null ? null : text(r.expr),
    autoIncrement: flag(r.identity),
    comment: text(r.comment),
    ...(flag(r.generated) ? { generated: text(r.expr), stored: flag(r.stored) } : {})
  }))
  const pk = records(
    await client.query(
      `select con.conname as name, ${pgNames('con.conkey', 'con.conrelid')} as columns
       from pg_constraint con where con.conrelid = $1::oid and con.contype = 'p'`,
      [oid]
    )
  )[0]
  const indexes = records(
    await client.query(
      `select i.relname as name, ix.indisunique as is_unique,
         ${pgNames('ix.indkey::int2[]', 'ix.indrelid')} as columns,
         (ix.indexprs is not null or ix.indpred is not null or am.amname <> 'btree'
           or ix.indnatts <> ix.indnkeyatts
           or exists (select 1 from unnest(ix.indoption::int2[]) o where o <> 0)) as custom,
         pg_get_indexdef(ix.indexrelid) as definition,
         exists (select 1 from pg_constraint where conindid = ix.indexrelid and contype in ('u', 'x')) as is_constraint
       from pg_index ix
       join pg_class i on i.oid = ix.indexrelid
       join pg_am am on am.oid = i.relam
       where ix.indrelid = $1::oid and not ix.indisprimary
       order by i.relname`,
      [oid]
    )
  ).map((r): IndexDef => ({
    name: text(r.name),
    columns: flag(r.custom) ? [] : (JSON.parse(text(r.columns) || '[]') as string[]),
    unique: flag(r.is_unique),
    ...(flag(r.custom) ? { definition: text(r.definition) } : {}),
    ...(flag(r.is_constraint) ? { constraint: true } : {})
  }))
  const codes: Record<string, FkAction> = {
    a: 'no action',
    r: 'restrict',
    c: 'cascade',
    n: 'set null',
    d: 'set default'
  }
  const foreignKeys = records(
    await client.query(
      `select con.conname as name, ${pgNames('con.conkey', 'con.conrelid')} as columns,
         rn.nspname as ref_schema, rc.relname as ref_table,
         ${pgNames('con.confkey', 'con.confrelid')} as ref_columns,
         con.confupdtype as on_update, con.confdeltype as on_delete
       from pg_constraint con
       join pg_class rc on rc.oid = con.confrelid
       join pg_namespace rn on rn.oid = rc.relnamespace
       where con.conrelid = $1::oid and con.contype = 'f'
       order by con.conname`,
      [oid]
    )
  ).map((r): ForeignKeyDef => ({
    name: text(r.name),
    columns: JSON.parse(text(r.columns)) as string[],
    references: { schema: text(r.ref_schema), name: text(r.ref_table) },
    referencedColumns: JSON.parse(text(r.ref_columns)) as string[],
    onUpdate: codes[text(r.on_update)] ?? 'no action',
    onDelete: codes[text(r.on_delete)] ?? 'no action'
  }))
  const rowSecurity: RowSecurity | undefined = flag(found.securable)
    ? {
        enabled: flag(found.secured),
        ...(flag(found.forced) ? { forced: true } : {}),
        policies: await postgresPolicies(client, oid)
      }
    : undefined
  return {
    table: { schema: text(found.schema), name: table.name },
    ...(flag(found.view) ? { view: true } : {}),
    columns,
    primaryKey: pk ? (JSON.parse(text(pk.columns)) as string[]) : [],
    primaryKeyName: pk ? text(pk.name) : undefined,
    indexes,
    foreignKeys,
    ...(rowSecurity ? { rowSecurity } : {})
  }
}

async function postgresPolicies(client: Queries, oid: string): Promise<RowPolicy[]> {
  const commands: Record<string, string> = {
    r: 'select',
    a: 'insert',
    w: 'update',
    d: 'delete'
  }
  // Role 0 stands for everyone.
  return records(
    await client.query(
      `select p.polname as name, p.polcmd as command, p.polpermissive as permissive,
         (select json_agg(coalesce(r.rolname, 'public') order by r.rolname)
          from unnest(p.polroles) o(id) left join pg_roles r on r.oid = o.id)::text as roles,
         pg_get_expr(p.polqual, p.polrelid) as using_expr,
         pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
       from pg_policy p where p.polrelid = $1::oid order by p.polname`,
      [oid]
    )
  ).map((r) => ({
    name: text(r.name),
    applies: commands[text(r.command)] ?? 'all',
    enabled: true,
    roles: JSON.parse(text(r.roles) || '["public"]') as string[],
    ...(flag(r.permissive) ? {} : { restrictive: true }),
    using: r.using_expr === null ? null : text(r.using_expr),
    check: r.check_expr === null ? null : text(r.check_expr)
  }))
}

// --- MySQL and MariaDB ----------------------------------------------------------------------

const MYSQL_TEXT =
  /^(var)?char\b|^(tiny|medium|long)?text\b|^enum\b|^set\b|^(var)?binary\b|^(tiny|medium|long)?blob\b/i

function quoteMysql(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
}

// COLUMN_DEFAULT as SQL. MariaDB already writes it as SQL: a string quoted, NULL for none. MySQL
// writes a literal bare, with an expression marked DEFAULT_GENERATED in EXTRA.
function mysqlDefault(
  value: unknown,
  type: string,
  extra: string,
  mariadb: boolean
): string | null {
  if (value === null || value === undefined) return null
  const raw = text(value)
  if (mariadb) return raw === 'NULL' ? null : raw
  if (/default_generated/i.test(extra)) {
    return /^current_timestamp(\(\d*\))?$/i.test(raw) ? raw : `(${raw})`
  }
  return MYSQL_TEXT.test(type) || !/^-?\d+(\.\d+)?$/.test(raw) ? quoteMysql(raw) : raw
}

async function describeMysql(client: Queries, table: TableRef): Promise<TableDef> {
  const version = text((await client.query('select version()')).rows[0]?.[0])
  const mariadb = /mariadb/i.test(version)
  const where = 'table_schema = coalesce(?, database()) and table_name = ?'
  const params = [table.schema ?? null, table.name]
  const rows = records(
    await client.query(
      `select * from information_schema.columns where ${where} order by ordinal_position`,
      params
    )
  )
  if (rows.length === 0) throw new Error(`There’s no table “${table.name}”.`)
  const kind = records(
    await client.query(`select table_type from information_schema.tables where ${where}`, params)
  )[0]
  const view = text(kind?.table_type).toUpperCase() === 'VIEW'
  const columns = rows.map((r): ColumnDef => {
    const type = text(r.column_type)
    const extra = text(r.extra)
    const generated = text(r.generation_expression)
    const rest = extra
      .replace(/auto_increment|default_generated|(virtual|stored|persistent) generated/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    return {
      name: text(r.column_name),
      type,
      nullable: text(r.is_nullable) === 'YES',
      default: generated ? null : mysqlDefault(r.column_default, type, extra, mariadb),
      autoIncrement: /auto_increment/i.test(extra),
      comment: text(r.column_comment),
      ...(generated ? { generated, stored: /(stored|persistent) generated/i.test(extra) } : {}),
      ...(r.collation_name ? { collation: text(r.collation_name) } : {}),
      ...(rest ? { extra: rest } : {})
    }
  })
  const stats = records(
    await client.query(
      `select * from information_schema.statistics where ${where} order by index_name, seq_in_index`,
      params
    )
  )
  const primaryKey = stats.filter((s) => s.index_name === 'PRIMARY').map((s) => text(s.column_name))
  const t = `\`${table.name.replaceAll('`', '``')}\``
  const indexes: IndexDef[] = []
  for (const [name, parts] of Map.groupBy(
    stats.filter((s) => s.index_name !== 'PRIMARY'),
    (s) => text(s.index_name)
  )) {
    const unique = !flag(parts[0].non_unique)
    const kind = text(parts[0].index_type).toUpperCase()
    const custom =
      kind !== 'BTREE' || parts.some((p) => p.sub_part !== null || p.column_name === null)
    const quote = (n: string): string => `\`${n.replaceAll('`', '``')}\``
    const index: IndexDef = { name, columns: parts.map((p) => text(p.column_name)), unique }
    if (custom) {
      const keyword =
        kind === 'FULLTEXT'
          ? 'fulltext '
          : kind === 'SPATIAL'
            ? 'spatial '
            : unique
              ? 'unique '
              : ''
      const cols = parts.map((p) =>
        p.column_name === null
          ? `(${text(p.expression)})`
          : `${quote(text(p.column_name))}${p.sub_part !== null ? `(${text(p.sub_part)})` : ''}`
      )
      index.columns = []
      index.definition = `create ${keyword}index ${quote(name)} on ${t} (${cols.join(', ')})`
    }
    indexes.push(index)
  }
  const keyRows = records(
    await client.query(
      `select k.constraint_name as name, k.column_name as column_name,
         k.referenced_table_schema = database() as own, k.referenced_table_schema as ref_schema,
         k.referenced_table_name as ref_table, k.referenced_column_name as ref_column,
         r.update_rule as on_update, r.delete_rule as on_delete
       from information_schema.key_column_usage k
       join information_schema.referential_constraints r
         on r.constraint_schema = k.constraint_schema and r.constraint_name = k.constraint_name
         and r.table_name = k.table_name
       where k.table_schema = coalesce(?, database()) and k.table_name = ?
         and k.referenced_table_name is not null
       order by k.constraint_name, k.ordinal_position`,
      params
    )
  )
  const foreignKeys = [...Map.groupBy(keyRows, (r) => text(r.name)).entries()].map(
    ([name, parts]): ForeignKeyDef => ({
      name,
      columns: parts.map((p) => text(p.column_name)),
      references: flag(parts[0].own)
        ? { name: text(parts[0].ref_table) }
        : { schema: text(parts[0].ref_schema), name: text(parts[0].ref_table) },
      referencedColumns: parts.map((p) => text(p.ref_column)),
      onUpdate: action(parts[0].on_update),
      onDelete: action(parts[0].on_delete)
    })
  )
  return { table, ...(view ? { view: true } : {}), columns, primaryKey, indexes, foreignKeys }
}

// --- SQL Server -----------------------------------------------------------------------------

// Names joined by a character no name has, as STRING_AGG gives them.
const SEP = String.fromCharCode(1)

async function describeMssql(client: Queries, table: TableRef): Promise<TableDef> {
  const found = records(
    await client.query(
      `select o.object_id as id, s.name as [schema], o.type as type from sys.objects o
       join sys.schemas s on s.schema_id = o.schema_id
       where o.object_id = object_id(quotename(coalesce(@p1, schema_name())) + '.' + quotename(@p2))`,
      [table.schema ?? null, table.name]
    )
  )[0]
  if (!found) throw new Error(`There’s no table “${table.name}”.`)
  const id = Number(found.id)
  const ref = { schema: text(found.schema), name: table.name }
  const columns = records(
    await client.query(
      `select c.name as name, ${MSSQL_TYPE} as type, c.is_nullable as nullable,
         dc.definition as dflt, dc.name as dflt_name, c.is_identity as is_identity,
         cc.definition as computed, cc.is_persisted as persisted
       from sys.columns c join sys.types t on t.user_type_id = c.user_type_id
       left join sys.default_constraints dc on dc.object_id = c.default_object_id
       left join sys.computed_columns cc on cc.object_id = c.object_id and cc.column_id = c.column_id
       where c.object_id = @p1 order by c.column_id`,
      [id]
    )
  ).map((r): ColumnDef => ({
    name: text(r.name),
    type: text(r.type),
    nullable: flag(r.nullable),
    default: r.dflt === null ? null : text(r.dflt),
    autoIncrement: flag(r.is_identity),
    comment: '',
    ...(r.dflt_name !== null ? { defaultName: text(r.dflt_name) } : {}),
    ...(r.computed !== null ? { generated: text(r.computed), stored: flag(r.persisted) } : {})
  }))
  const policies = records(
    await client.query(
      `select s.name as [schema], p.name as name, p.is_enabled as is_enabled,
         sp.predicate_type_desc as kind, sp.operation_desc as operation,
         sp.predicate_definition as definition
       from sys.security_predicates sp
       join sys.security_policies p on p.object_id = sp.object_id
       join sys.schemas s on s.schema_id = p.schema_id
       where sp.target_object_id = @p1
       order by s.name, p.name, sp.security_predicate_id`,
      [id]
    )
  ).map((r): RowPolicy => ({
    schema: text(r.schema),
    name: text(r.name),
    applies: [text(r.kind), text(r.operation)].filter(Boolean).join(' ').toLowerCase(),
    enabled: flag(r.is_enabled),
    using: r.definition === null ? null : text(r.definition),
    check: null
  }))
  const rowSecurity: RowSecurity = { enabled: policies.some((p) => p.enabled), policies }
  if (text(found.type).trim() === 'V') {
    return {
      table: ref,
      view: true,
      columns,
      primaryKey: [],
      indexes: [],
      foreignKeys: [],
      ...(policies.length ? { rowSecurity } : {})
    }
  }
  const indexRows = records(
    await client.query(
      `select i.name as name, i.is_primary_key as pk, i.is_unique as is_unique,
         i.is_unique_constraint as is_constraint, i.type_desc as kind, i.filter_definition as filter,
         string_agg(case when ic.is_included_column = 0 then c.name end, '${SEP}')
           within group (order by ic.key_ordinal) as keys,
         string_agg(case when ic.is_included_column = 0 and ic.is_descending_key = 1 then c.name end, '${SEP}') as descending,
         string_agg(case when ic.is_included_column = 1 then c.name end, '${SEP}') as included
       from sys.indexes i
       join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id
       join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
       where i.object_id = @p1 and i.type > 0 and i.is_hypothetical = 0
       group by i.name, i.is_primary_key, i.is_unique, i.is_unique_constraint, i.type_desc, i.filter_definition
       order by i.name`,
      [id]
    )
  )
  const names = (v: unknown): string[] => (v === null ? [] : text(v).split(SEP))
  const pk = indexRows.find((r) => flag(r.pk))
  const q = (n: string): string => `[${n.replaceAll(']', ']]')}]`
  const t = `${q(ref.schema)}.${q(ref.name)}`
  const indexes = indexRows
    .filter((r) => !flag(r.pk))
    .map((r): IndexDef => {
      const name = text(r.name)
      const keys = names(r.keys)
      const descending = new Set(names(r.descending))
      const included = names(r.included)
      const kind = text(r.kind).toLowerCase()
      const custom =
        kind !== 'nonclustered' || r.filter !== null || included.length > 0 || descending.size > 0
      const index: IndexDef = {
        name,
        columns: custom ? [] : keys,
        unique: flag(r.is_unique),
        ...(flag(r.is_constraint) ? { constraint: true } : {})
      }
      if (custom) {
        const cols = keys.map((k) => `${q(k)}${descending.has(k) ? ' desc' : ''}`).join(', ')
        index.definition =
          `create ${flag(r.is_unique) ? 'unique ' : ''}${kind} index ${q(name)} on ${t} (${cols})` +
          (included.length ? ` include (${included.map(q).join(', ')})` : '') +
          (r.filter !== null ? ` where ${text(r.filter)}` : '')
      }
      return index
    })
  const keyRows = records(
    await client.query(
      `select fk.name as name, pc.name as column_name, rs.name as ref_schema, rt.name as ref_table,
         rc.name as ref_column, fk.update_referential_action_desc as on_update,
         fk.delete_referential_action_desc as on_delete
       from sys.foreign_keys fk
       join sys.foreign_key_columns fkc on fkc.constraint_object_id = fk.object_id
       join sys.columns pc on pc.object_id = fkc.parent_object_id and pc.column_id = fkc.parent_column_id
       join sys.tables rt on rt.object_id = fk.referenced_object_id
       join sys.schemas rs on rs.schema_id = rt.schema_id
       join sys.columns rc on rc.object_id = fkc.referenced_object_id and rc.column_id = fkc.referenced_column_id
       where fk.parent_object_id = @p1
       order by fk.name, fkc.constraint_column_id`,
      [id]
    )
  )
  const foreignKeys = [...Map.groupBy(keyRows, (r) => text(r.name)).entries()].map(
    ([name, parts]): ForeignKeyDef => ({
      name,
      columns: parts.map((p) => text(p.column_name)),
      references: { schema: text(parts[0].ref_schema), name: text(parts[0].ref_table) },
      referencedColumns: parts.map((p) => text(p.ref_column)),
      onUpdate: action(parts[0].on_update),
      onDelete: action(parts[0].on_delete)
    })
  )
  return {
    table: ref,
    columns,
    primaryKey: pk ? names(pk.keys) : [],
    primaryKeyName: pk ? text(pk.name) : undefined,
    indexes,
    foreignKeys,
    rowSecurity
  }
}

// --- SQLite ---------------------------------------------------------------------------------

// The table's SQL with its strings, quoted names and comments blanked out, so a word found in it
// is a keyword.
function sqlWords(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, ' _ ')
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
}

// Why a rebuild couldn't keep the table as it is: what its CREATE TABLE has that a definition here
// doesn't hold.
function sqliteBlocked(sql: string, generated: boolean): string | undefined {
  const words = sqlWords(sql)
  if (generated) return 'It has a generated column.'
  if (/\bcheck\s*\(/i.test(words)) return 'It has a CHECK constraint.'
  if (/\bcollate\b/i.test(words)) return 'A column has a collation.'
  if (/\bon\s+conflict\b/i.test(words)) return 'It has an ON CONFLICT clause.'
  if (/\bdeferrable\b/i.test(words)) return 'It has a deferrable foreign key.'
  return undefined
}

async function describeSqlite(client: Queries, table: TableRef): Promise<TableDef> {
  const schema = table.schema ?? 'main'
  const master = `"${schema.replaceAll('"', '""')}".sqlite_master`
  const created = records(
    await client.query(
      `select type, sql from ${master} where type in ('table', 'view') and name = ?`,
      [table.name]
    )
  )[0]
  if (!created) throw new Error(`There’s no table “${table.name}”.`)
  if (created.type === 'view') {
    const info = records(
      await client.query('select * from pragma_table_xinfo(?, ?)', [table.name, schema])
    )
    const columns = info.map((c): ColumnDef => ({
      name: text(c.name),
      type: text(c.type),
      nullable: !flag(c.notnull),
      default: null,
      autoIncrement: false,
      comment: ''
    }))
    return { table, view: true, columns, primaryKey: [], indexes: [], foreignKeys: [] }
  }
  const sql = text(created.sql)
  const words = sqlWords(sql)
  const info = records(
    await client.query('select * from pragma_table_xinfo(?, ?) order by cid', [table.name, schema])
  )
  const primaryKey = info
    .filter((c) => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((c) => text(c.name))
  const autoincrement = /\bautoincrement\b/i.test(words)
  const columns = info
    .filter((c) => Number(c.hidden) !== 1)
    .map((c): ColumnDef => ({
      name: text(c.name),
      type: text(c.type),
      nullable: !flag(c.notnull),
      default: c.dflt_value === null ? null : text(c.dflt_value),
      autoIncrement: autoincrement && primaryKey.length === 1 && primaryKey[0] === text(c.name),
      comment: '',
      ...(Number(c.hidden) >= 2 ? { generated: '?', stored: Number(c.hidden) === 3 } : {})
    }))
  const indexes: IndexDef[] = []
  const indexSql = new Map(
    records(
      await client.query(`select name, sql from ${master} where type = 'index' and tbl_name = ?`, [
        table.name
      ])
    ).map((r) => [text(r.name), text(r.sql)])
  )
  for (const index of records(
    await client.query('select * from pragma_index_list(?, ?)', [table.name, schema])
  )) {
    if (index.origin === 'pk') continue
    const name = text(index.name)
    const parts = records(
      await client.query('select * from pragma_index_xinfo(?, ?) where key = 1 order by seqno', [
        name,
        schema
      ])
    )
    const custom =
      flag(index.partial) ||
      parts.some((p) => p.name === null || flag(p.desc) || text(p.coll).toUpperCase() !== 'BINARY')
    indexes.push({
      name,
      columns: custom ? [] : parts.map((p) => text(p.name)),
      unique: flag(index.unique),
      ...(custom && indexSql.get(name) ? { definition: indexSql.get(name) } : {}),
      // A UNIQUE constraint in the CREATE TABLE: its index can't be dropped on its own.
      ...(index.origin === 'u' ? { constraint: true } : {})
    })
  }
  const keyRows = records(
    await client.query('select * from pragma_foreign_key_list(?, ?) order by id, seq', [
      table.name,
      schema
    ])
  )
  const foreignKeys: ForeignKeyDef[] = []
  for (const parts of Map.groupBy(keyRows, (r) => Number(r.id)).values()) {
    const references = text(parts[0].table)
    let referencedColumns = parts.map((p) => text(p.to))
    if (parts.some((p) => p.to === null)) {
      referencedColumns = records(
        await client.query('select name from pragma_table_info(?) where pk > 0 order by pk', [
          references
        ])
      ).map((r) => text(r.name))
    }
    foreignKeys.push({
      name: '',
      columns: parts.map((p) => text(p.from)),
      references: { name: references },
      referencedColumns,
      onUpdate: action(parts[0].on_update),
      onDelete: action(parts[0].on_delete)
    })
  }
  const triggers = records(
    await client.query(`select sql from ${master} where type = 'trigger' and tbl_name = ?`, [
      table.name
    ])
  ).map((r) => text(r.sql))
  const tail = words.slice(words.lastIndexOf(')') + 1)
  return {
    table,
    columns,
    primaryKey,
    indexes,
    foreignKeys,
    sqlite: {
      triggers,
      sql,
      withoutRowid: /\bwithout\s+rowid\b/i.test(tail),
      strict: /\bstrict\b/i.test(tail),
      blocked: sqliteBlocked(
        sql,
        columns.some((c) => c.generated)
      )
    }
  }
}
