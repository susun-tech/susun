import type { DbObject, ObjectKind } from '@shared/objects'
import type { DbType, QueryResult } from '@shared/types'
import type { DbClient } from './client'

// A database's views, routines, triggers and events (src/shared/objects.ts), read from its catalog
// with ordinary queries, and the CREATE statement of one.

type Queries = Pick<DbClient, 'query'>

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value as string | number)
}

function first(result: QueryResult, column: string): string {
  const i = result.columns.findIndex((c) => c.toLowerCase() === column.toLowerCase())
  return i === -1 ? '' : text(result.rows[0]?.[i])
}

const PG_SCHEMAS = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp\\_%'`

export async function listObjects(client: Queries, type: DbType): Promise<DbObject[]> {
  switch (type) {
    case 'postgres': {
      const { rows } = await client.query(`
        select kind, schema, name, args, tbl from (
          select case c.relkind when 'v' then 'view' else 'materialized view' end as kind,
            n.nspname as schema, c.relname as name, null as args, null as tbl
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('v', 'm') and ${PG_SCHEMAS}
          union all
          select case p.prokind when 'p' then 'procedure' else 'function' end, n.nspname, p.proname,
            pg_get_function_identity_arguments(p.oid), null
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.prokind in ('f', 'p') and ${PG_SCHEMAS}
            and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
          union all
          select 'trigger', n.nspname, t.tgname, null, c.relname
          from pg_trigger t join pg_class c on c.oid = t.tgrelid
          join pg_namespace n on n.oid = c.relnamespace
          where not t.tgisinternal and ${PG_SCHEMAS}
        ) o order by kind, schema, name, args`)
      return rows.map((r) => ({
        kind: text(r[0]) as ObjectKind,
        schema: text(r[1]),
        name: text(r[2]),
        ...(r[3] !== null ? { args: text(r[3]) } : {}),
        ...(r[4] !== null ? { table: text(r[4]) } : {})
      }))
    }
    case 'mysql': {
      const { rows } = await client.query(`
        select 'view', table_name, null from information_schema.views where table_schema = database()
        union all
        select lower(routine_type), routine_name, null from information_schema.routines
          where routine_schema = database() and routine_type in ('FUNCTION', 'PROCEDURE')
        union all
        select 'trigger', trigger_name, event_object_table from information_schema.triggers
          where trigger_schema = database()
        union all
        select 'event', event_name, null from information_schema.events where event_schema = database()
        order by 1, 2`)
      return rows.map((r) => ({
        kind: text(r[0]) as ObjectKind,
        name: text(r[1]),
        ...(r[2] !== null ? { table: text(r[2]) } : {})
      }))
    }
    case 'mssql': {
      const { rows } = await client.query(`
        select case o.type when 'V' then 'view' when 'P' then 'procedure' when 'TR' then 'trigger'
            else 'function' end as kind,
          s.name as [schema], o.name as name,
          case when o.type = 'TR' then object_name(o.parent_object_id) end as tbl
        from sys.objects o join sys.schemas s on s.schema_id = o.schema_id
        where o.type in ('V', 'P', 'FN', 'IF', 'TF', 'TR') and o.is_ms_shipped = 0
        order by 1, 2, 3`)
      return rows.map((r) => ({
        kind: text(r[0]) as ObjectKind,
        schema: text(r[1]),
        name: text(r[2]),
        ...(r[3] !== null ? { table: text(r[3]) } : {})
      }))
    }
    case 'sqlite': {
      const { rows } = await client.query(
        `select type, name, tbl_name from sqlite_master where type in ('view', 'trigger') order by type, name`
      )
      return rows.map((r) => ({
        kind: text(r[0]) as ObjectKind,
        name: text(r[1]),
        ...(r[0] === 'trigger' ? { table: text(r[2]) } : {})
      }))
    }
  }
}

function mysqlName(name: string): string {
  return `\`${name.replaceAll('`', '``')}\``
}

// The database's own CREATE statement for it.
export async function objectCreateSql(
  client: Queries,
  type: DbType,
  object: DbObject
): Promise<string> {
  const missing = (): Error => new Error(`There’s no ${object.kind} “${object.name}” any more.`)
  if (type === 'sqlite') {
    const result = await client.query('select sql from sqlite_master where type = ? and name = ?', [
      object.kind,
      object.name
    ])
    const sql = first(result, 'sql')
    if (!sql) throw missing()
    return sql
  }
  if (type === 'mssql') {
    const result = await client.query(
      "select object_definition(object_id(quotename(@p1) + '.' + quotename(@p2))) as def",
      [object.schema ?? 'dbo', object.name]
    )
    const sql = first(result, 'def')
    // Null too for one encrypted WITH ENCRYPTION, or not this account's to see.
    if (!sql) throw new Error(`SQL Server doesn’t show this ${object.kind}’s SQL to this account.`)
    return sql
  }
  if (type === 'mysql') {
    const keyword = object.kind.toUpperCase()
    const result = await client.query(`show create ${keyword} ${mysqlName(object.name)}`)
    // SHOW CREATE TRIGGER calls its column "SQL Original Statement"; the others "Create View" and
    // so on.
    const column = result.columns.find((c) =>
      /^(create (view|function|procedure|event)|sql original statement)$/i.test(c)
    )
    const sql = column ? first(result, column) : ''
    // A routine's body is shown only to its definer and those with SHOW CREATE ROUTINE.
    if (!sql) throw new Error(`MySQL doesn’t show this ${object.kind}’s SQL to this account.`)
    return sql
  }
  const schema = object.schema ?? 'public'
  switch (object.kind) {
    case 'view':
    case 'materialized view': {
      // Its options too (security_invoker, security_barrier, check_option; a materialized view's
      // storage parameters): CREATE OR REPLACE VIEW replaces them with the statement's own.
      const result = await client.query(
        `select c.oid::text as oid, pg_get_viewdef(c.oid, true) as def,
           array_to_string(c.reloptions, ', ') as options, c.relispopulated as populated
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $1 and c.relname = $2`,
        [schema, object.name]
      )
      const def = first(result, 'def')
      if (!def) throw missing()
      const q = (n: string): string => `"${n.replaceAll('"', '""')}"`
      const target = `${q(schema)}.${q(object.name)}`
      const options = first(result, 'options')
      const create = `create ${object.kind} ${target}${options ? ` with (${options})` : ''} as\n${def}`
      if (object.kind === 'view') return create
      // A materialized view can only be dropped and made again, which drops its indexes and
      // grants: they follow it, and it stays empty if it was.
      const oid = first(result, 'oid')
      const populated = ['true', 't', '1'].includes(first(result, 'populated'))
      const indexes = await client.query(
        'select pg_get_indexdef(indexrelid) from pg_index where indrelid = $1::oid order by indexrelid',
        [oid]
      )
      const grants = await client.query(
        `select string_agg(a.privilege_type, ', ' order by a.privilege_type),
           case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end, a.is_grantable
         from pg_class c, aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee
         where c.oid = $1::oid and a.grantee <> c.relowner
         group by a.grantee, r.rolname, a.is_grantable
         order by 2`,
        [oid]
      )
      return [
        populated ? create : `${create.replace(/;\s*$/, '')}\nwith no data;`,
        ...indexes.rows.map((r) => `${text(r[0])};`),
        ...grants.rows.map(
          (r) =>
            `grant ${text(r[0])} on ${target} to ${text(r[1])}${['true', 't', '1'].includes(text(r[2])) ? ' with grant option' : ''};`
        )
      ].join('\n\n')
    }
    case 'function':
    case 'procedure': {
      const result = await client.query(
        `select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = $1 and p.proname = $2 and pg_get_function_identity_arguments(p.oid) = $3`,
        [schema, object.name, object.args ?? '']
      )
      const def = first(result, 'def')
      if (!def) throw missing()
      return def
    }
    case 'trigger': {
      const result = await client.query(
        `select pg_get_triggerdef(t.oid, true) as def from pg_trigger t join pg_class c on c.oid = t.tgrelid
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $1 and c.relname = $2 and t.tgname = $3`,
        [schema, object.table ?? '', object.name]
      )
      const def = first(result, 'def')
      if (!def) throw missing()
      return def
    }
    default:
      throw new Error(`PostgreSQL has no ${object.kind}s.`)
  }
}
