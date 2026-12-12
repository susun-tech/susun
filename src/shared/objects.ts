import { qualifiedName, quoteIdent } from './sql'
import type { DbType } from './types'

// A database's views, routines, triggers and events: what the sidebar's Views and routines view
// lists, the SQL that opens to edit one, and the templates for a new one. Pure, with unit tests in
// objects.test.ts; the main process reads them (src/main/db/objects.ts).

export const OBJECT_KINDS = [
  'view',
  'materialized view',
  'function',
  'procedure',
  'trigger',
  'event'
] as const

export type ObjectKind = (typeof OBJECT_KINDS)[number]

export const KIND_LABELS: Record<ObjectKind, string> = {
  view: 'Views',
  'materialized view': 'Materialized views',
  function: 'Functions',
  procedure: 'Procedures',
  trigger: 'Triggers',
  event: 'Events'
}

// The kinds each database has.
export const KINDS_OF: Record<DbType, ObjectKind[]> = {
  postgres: ['view', 'materialized view', 'function', 'procedure', 'trigger'],
  mysql: ['view', 'function', 'procedure', 'trigger', 'event'],
  mssql: ['view', 'function', 'procedure', 'trigger'],
  sqlite: ['view', 'trigger']
}

export interface DbObject {
  kind: ObjectKind
  schema?: string
  name: string
  // A Postgres routine's argument types, as `drop function` needs them (`integer, text`): its
  // name alone may be overloaded.
  args?: string
  // A trigger's table.
  table?: string
}

// How the sidebar shows it: a routine with its arguments, a trigger with its table.
export function objectLabel(object: DbObject): string {
  if (object.args !== undefined) return `${object.name}(${object.args})`
  return object.name
}

function name(type: DbType, object: { schema?: string; name: string }): string {
  return qualifiedName(type, object)
}

// The statement that drops it.
export function dropObjectSql(type: DbType, object: DbObject): string {
  const target = name(type, object)
  switch (object.kind) {
    case 'function':
    case 'procedure':
      return type === 'postgres'
        ? `drop ${object.kind} ${target}(${object.args ?? ''})`
        : `drop ${object.kind} ${target}`
    case 'trigger':
      return type === 'postgres'
        ? `drop trigger ${quoteIdent(type, object.name)} on ${name(type, { schema: object.schema, name: object.table ?? '' })}`
        : `drop trigger ${target}`
    default:
      return `drop ${object.kind} ${target}`
  }
}

// The script that opens to edit an object: what replaces it as it is now, given the database's
// own CREATE statement for it. Where the database can replace it in place (CREATE OR REPLACE), the
// script does that; elsewhere it drops it first.
export function editScript(type: DbType, object: DbObject, create: string): string {
  const body = create.trim().replace(/;\s*$/, '')
  // SQL Server keeps the text as written, comments before CREATE included; CREATE OR ALTER (2016
  // and newer) replaces any of its kinds in place.
  if (type === 'mssql') {
    return `${body.replace(/^((?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)create\s+(?!or\s+alter\b)/i, '$1create or alter ')}\n`
  }
  const replaced = (statement: string): string =>
    statement.replace(/^create\s+(?!or\s+replace\b)/i, 'create or replace ')
  if (
    type === 'postgres' &&
    (object.kind === 'view' || object.kind === 'function' || object.kind === 'procedure')
  ) {
    return `${replaced(body)};\n`
  }
  if (type === 'mysql' && object.kind === 'view') return `${replaced(body)};\n`
  const drop = dropObjectSql(type, object).replace(/^drop (\S+( view)?)/, 'drop $1 if exists')
  // Elsewhere it is dropped and made again. Postgres and SQLite can do that in one transaction,
  // so a CREATE that fails leaves it as it was; MySQL commits each statement by itself.
  if (type === 'mysql') {
    const grants =
      object.kind === 'function' || object.kind === 'procedure' ? ', with its grants' : ''
    return `-- MySQL can't undo the drop: if the CREATE fails, the ${object.kind} is gone${grants}.\n${drop};\n\n${body};\n`
  }
  return `-- In one transaction: if a statement fails, run rollback, and the ${object.kind} stays as it was.\nbegin;\n\n${drop};\n\n${body};\n\ncommit;\n`
}

// A new object's starting SQL, to fill in and run.
export function objectTemplate(type: DbType, kind: ObjectKind, schema?: string): string {
  const q = (n: string): string =>
    schema ? `${quoteIdent(type, schema)}.${quoteIdent(type, n)}` : quoteIdent(type, n)
  switch (kind) {
    case 'view':
      if (type === 'mssql') return `create view ${q('new_view')} as\nselect 1 as one\n`
      return `create view ${q('new_view')} as\nselect 1 as one;\n`
    case 'materialized view':
      return `create materialized view ${q('new_view')} as\nselect 1 as one;\n`
    case 'function':
      if (type === 'mssql') {
        return `create function ${q('new_function')}(@a int)\nreturns int\nas\nbegin\n  return @a + 1\nend\n`
      }
      if (type === 'postgres') {
        return `create function ${q('new_function')}(a integer)\nreturns integer\nlanguage sql\nas $$\n  select a + 1\n$$;\n`
      }
      return `create function ${q('new_function')}(a int)\nreturns int\ndeterministic\nbegin\n  return a + 1;\nend;\n`
    case 'procedure':
      if (type === 'mssql') {
        return `create procedure ${q('new_procedure')}\nas\nbegin\n  set nocount on;\n  select 1 as one;\nend\n`
      }
      if (type === 'postgres') {
        return `create procedure ${q('new_procedure')}()\nlanguage plpgsql\nas $$\nbegin\n  -- statements\nend\n$$;\n`
      }
      return `create procedure ${q('new_procedure')}()\nbegin\n  select 1;\nend;\n`
    case 'trigger':
      if (type === 'mssql') {
        return `create trigger ${q('new_trigger')}\non ${q('table_name')}\nafter insert\nas\nbegin\n  set nocount on;\n  -- inserted holds the new rows.\nend\n`
      }
      if (type === 'postgres') {
        return `-- A trigger runs a function that returns trigger.\ncreate function ${q('new_trigger_function')}()\nreturns trigger\nlanguage plpgsql\nas $$\nbegin\n  return new;\nend\n$$;\n\ncreate trigger new_trigger\nbefore insert on ${q('table_name')}\nfor each row execute function ${q('new_trigger_function')}();\n`
      }
      if (type === 'mysql') {
        return `create trigger ${q('new_trigger')}\nbefore insert on ${q('table_name')}\nfor each row\nbegin\n  set new.column_name = new.column_name;\nend;\n`
      }
      return `create trigger ${q('new_trigger')}\nafter insert on ${q('table_name')}\nbegin\n  select 1;\nend;\n`
    case 'event':
      return `create event ${q('new_event')}\non schedule every 1 day\ndo\n  delete from table_name where created_at < now() - interval 30 day;\n`
  }
}
