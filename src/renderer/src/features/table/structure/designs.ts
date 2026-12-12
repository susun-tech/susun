import { FK_ACTIONS, type EditedColumn, type EditedTable, type FkAction } from '@shared/ddl'
import type { DbType } from '@shared/types'

// What the Structure view offers while editing a table: a new table's start, and the types each
// database's column types suggest.

export const TYPE_SUGGESTIONS: Record<DbType, string[]> = {
  postgres: [
    'integer',
    'bigint',
    'smallint',
    'numeric(10,2)',
    'real',
    'double precision',
    'boolean',
    'text',
    'varchar(255)',
    'char(1)',
    'date',
    'time',
    'timestamp',
    'timestamptz',
    'interval',
    'uuid',
    'json',
    'jsonb',
    'bytea'
  ],
  mysql: [
    'int',
    'bigint',
    'smallint',
    'tinyint(1)',
    'decimal(10,2)',
    'float',
    'double',
    'varchar(255)',
    'char(1)',
    'text',
    'mediumtext',
    'longtext',
    'date',
    'time',
    'datetime',
    'timestamp',
    'json',
    'blob'
  ],
  mssql: [
    'int',
    'bigint',
    'smallint',
    'bit',
    'decimal(10,2)',
    'float',
    'nvarchar(255)',
    'nvarchar(max)',
    'varchar(255)',
    'date',
    'time',
    'datetime2',
    'datetimeoffset',
    'uniqueidentifier',
    'varbinary(max)'
  ],
  sqlite: ['integer', 'real', 'text', 'blob', 'numeric']
}

export const ACTION_LABELS: Record<FkAction, string> = {
  'no action': 'No action',
  restrict: 'Restrict',
  cascade: 'Cascade',
  'set null': 'Set null',
  'set default': 'Set default'
}

export const ACTION_ITEMS = FK_ACTIONS.map((a) => ({ value: a, label: ACTION_LABELS[a] }))

export function newColumn(type: DbType, name: string): EditedColumn {
  return {
    name,
    type: type === 'mysql' ? 'varchar(255)' : type === 'mssql' ? 'nvarchar(255)' : 'text',
    nullable: true,
    default: null,
    autoIncrement: false,
    comment: ''
  }
}

// A new table: an `id` column numbered by the database, as its primary key.
export function newTable(type: DbType, schema?: string): EditedTable {
  return {
    table: { schema, name: '' },
    columns: [
      {
        name: 'id',
        type: type === 'mysql' || type === 'mssql' ? 'int' : 'integer',
        nullable: false,
        default: null,
        autoIncrement: true,
        comment: ''
      }
    ],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    sqlite: type === 'sqlite' ? { triggers: [], withoutRowid: false, strict: false } : undefined
  }
}

// A name not taken yet: `base`, else `base_2`, `base_3`, ...
export function freeName(base: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  let n = 2
  while (used.has(`${base}_${n}`.toLowerCase())) n++
  return `${base}_${n}`
}

// A list of names typed with commas between them.
export function parseNames(text: string): string[] {
  return text
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
}
