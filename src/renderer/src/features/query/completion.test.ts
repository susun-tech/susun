import { describe, expect, it } from 'vitest'
import { CompletionContext, type Completion } from '@codemirror/autocomplete'
import { MySQL, PostgreSQL, SQLite, schemaCompletionSource, sql } from '@codemirror/lang-sql'
import type { SQLDialect } from '@codemirror/lang-sql'
import { EditorState } from '@uiw/react-codemirror'
import type { DbType, TableInfo } from '@shared/types'
import { tableCompletions } from './completion'

// What the editor offers with the cursor at the end of `doc`.
async function options(
  type: DbType,
  dialect: SQLDialect,
  tables: TableInfo[],
  doc: string
): Promise<readonly Completion[]> {
  const state = EditorState.create({ doc, extensions: [sql({ dialect })] })
  const source = schemaCompletionSource({ dialect, ...tableCompletions(type, tables) })
  const result = await source(new CompletionContext(state, doc.length, true))
  return result?.options ?? []
}

const labels = (list: readonly Completion[]): string[] => list.map((o) => o.label).sort()

describe('tableCompletions', () => {
  const postgres: TableInfo[] = [
    { schema: 'public', name: 'books', type: 'table' },
    { schema: 'public', name: 'titles', type: 'view' },
    { schema: 'archive', name: 'old_books', type: 'table' }
  ]

  it('completes the public schema’s tables by name, and other schemas’ through the schema', async () => {
    expect(labels(await options('postgres', PostgreSQL, postgres, 'select * from '))).toEqual([
      'archive',
      'books',
      'public',
      'titles'
    ])
    expect(
      labels(await options('postgres', PostgreSQL, postgres, 'select * from archive.'))
    ).toEqual(['old_books'])
  })

  it('has no default schema when no table is in it', () => {
    const only = [{ schema: 'app', name: 'users', type: 'table' as const }]
    expect(tableCompletions('postgres', only).defaultSchema).toBeUndefined()
    expect(tableCompletions('mssql', only).defaultSchema).toBeUndefined()
  })

  it('lists tables without a schema at the top', async () => {
    const tables: TableInfo[] = [
      { name: 'authors', type: 'table' },
      { name: 'books', type: 'table' }
    ]
    expect(labels(await options('mysql', MySQL, tables, 'select * from '))).toEqual([
      'authors',
      'books'
    ])
  })

  // In the dialect's first quote: SQLite takes MySQL's backticks too.
  it('quotes a name that needs it, a dot in it included', async () => {
    const tables: TableInfo[] = [
      { name: 'Order Lines', type: 'table' },
      { name: 'v1.2', type: 'table' }
    ]
    const list = await options('sqlite', SQLite, tables, 'select * from ')
    expect(list.map((o) => [o.label, o.apply])).toEqual([
      ['Order Lines', '`Order Lines`'],
      ['v1.2', '`v1.2`']
    ])
  })
})
