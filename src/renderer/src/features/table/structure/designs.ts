import { FK_ACTIONS, type EditedColumn, type EditedTable, type FkAction } from '@shared/ddl'
import type { DbType } from '@shared/types'

// What the Structure view offers while editing a table: a new table's start, and the types each
// database's column types suggest, in capitals as SQL is usually written.

export const TYPE_SUGGESTIONS: Record<DbType, string[]> = {
  postgres: [
    'INTEGER',
    'BIGINT',
    'SMALLINT',
    'NUMERIC(10,2)',
    'REAL',
    'DOUBLE PRECISION',
    'BOOLEAN',
    'TEXT',
    'VARCHAR(255)',
    'CHAR(1)',
    'DATE',
    'TIME',
    'TIMESTAMP',
    'TIMESTAMPTZ',
    'INTERVAL',
    'UUID',
    'JSON',
    'JSONB',
    'BYTEA'
  ],
  mysql: [
    'INT',
    'BIGINT',
    'SMALLINT',
    'TINYINT(1)',
    'DECIMAL(10,2)',
    'FLOAT',
    'DOUBLE',
    'VARCHAR(255)',
    'CHAR(1)',
    'TEXT',
    'MEDIUMTEXT',
    'LONGTEXT',
    'DATE',
    'TIME',
    'DATETIME',
    'TIMESTAMP',
    'JSON',
    'BLOB'
  ],
  mssql: [
    'INT',
    'BIGINT',
    'SMALLINT',
    'BIT',
    'DECIMAL(10,2)',
    'FLOAT',
    'NVARCHAR(255)',
    'NVARCHAR(MAX)',
    'VARCHAR(255)',
    'DATE',
    'TIME',
    'DATETIME2',
    'DATETIMEOFFSET',
    'UNIQUEIDENTIFIER',
    'VARBINARY(MAX)'
  ],
  sqlite: ['INTEGER', 'REAL', 'TEXT', 'BLOB', 'NUMERIC']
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
    type: type === 'mysql' ? 'VARCHAR(255)' : type === 'mssql' ? 'NVARCHAR(255)' : 'TEXT',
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
        type: type === 'mysql' || type === 'mssql' ? 'INT' : 'INTEGER',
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

// Whether the design is still what New table opens with, so there is nothing in it to lose.
export function isBlank(type: DbType, design: EditedTable): boolean {
  return JSON.stringify(design) === JSON.stringify(newTable(type, design.table.schema))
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
