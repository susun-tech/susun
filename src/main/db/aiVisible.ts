import type { DbObject } from '@shared/objects'
import type { ForeignKeyInfo, TableInfo, TableRef } from '@shared/types'
import type { DbClient } from './client'

// What an AI app's account can use on PostgreSQL, so its tools show it no more (ipc.ts, for a
// read-only session only; the user's own lists are untouched). PostgreSQL lets every role read its
// catalog, so this is what the tools show, not what the database stops: the account could still
// list the rest with run_query. MySQL and SQL Server show an account only what it has rights to
// themselves.

type Queries = Pick<DbClient, 'query'>

export interface Visible {
  // schema.name of each table, view and materialized view it can select from (the whole of it, or
  // any column), in a schema it can use.
  tables: Set<string>
  // schema.name(args) of each function and procedure it can execute, in a schema it can use.
  routines: Set<string>
}

const tableKey = (schema: string | undefined, name: string): string =>
  JSON.stringify([schema ?? '', name])
const routineKey = (schema: string | undefined, name: string, args: string | undefined): string =>
  JSON.stringify([schema ?? '', name, args ?? ''])

export async function postgresVisible(client: Queries): Promise<Visible> {
  const tables = await client.query(`
    select n.nspname, c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'f', 'v', 'm')
      and has_schema_privilege(n.oid, 'USAGE')
      and (has_table_privilege(c.oid, 'SELECT') or has_any_column_privilege(c.oid, 'SELECT'))`)
  const routines = await client.query(`
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind in ('f', 'p')
      and has_schema_privilege(n.oid, 'USAGE')
      and has_function_privilege(p.oid, 'EXECUTE')`)
  return {
    tables: new Set(tables.rows.map((r) => tableKey(String(r[0]), String(r[1])))),
    routines: new Set(
      routines.rows.map((r) => routineKey(String(r[0]), String(r[1]), String(r[2])))
    )
  }
}

export function canSee(table: TableRef, visible: Visible): boolean {
  return visible.tables.has(tableKey(table.schema, table.name))
}

export function visibleTables(tables: TableInfo[], visible: Visible): TableInfo[] {
  return tables.filter((t) => canSee(t, visible))
}

// A foreign key, only when the account can see both ends.
export function visibleKeys(keys: ForeignKeyInfo[], visible: Visible): ForeignKeyInfo[] {
  return keys.filter((k) => canSee(k.table, visible) && canSee(k.references, visible))
}

// A view by its rights on it, a routine by its right to execute it, a trigger by its table.
export function canSeeObject(object: DbObject, visible: Visible): boolean {
  switch (object.kind) {
    case 'view':
    case 'materialized view':
      return canSee(object, visible)
    case 'function':
    case 'procedure':
      return visible.routines.has(routineKey(object.schema, object.name, object.args))
    case 'trigger':
      return (
        object.table !== undefined && canSee({ schema: object.schema, name: object.table }, visible)
      )
    case 'event':
      return false
  }
}
