import { describe, expect, it } from 'vitest'
import { exportWriter, uniqueKeys, type ExportFormat, type ExportOptions } from './export'

// The whole file a writer makes of the rows, given in the batches listed.
function file(
  format: ExportFormat,
  columns: string[],
  batches: unknown[][][],
  options: ExportOptions = { type: 'postgres' }
): string {
  const writer = exportWriter(format, options)
  return writer.start(columns) + batches.map((b) => writer.rows(b)).join('') + writer.end()
}

describe('uniqueKeys', () => {
  it('gives a repeated name the next free suffix', () => {
    expect(uniqueKeys(['id', 'id', 'id_2', 'name'])).toEqual(['id', 'id_3', 'id_2', 'name'])
  })
})

describe('CSV', () => {
  it('writes a header and a line for each row', () => {
    expect(file('csv', ['id', 'title'], [[[1, 'Dune']], [[2, 'Emma']]])).toBe(
      'id,title\n1,Dune\n2,Emma\n'
    )
  })

  it('writes only the header for no rows', () => {
    expect(file('csv', ['id', 'title'], [[]])).toBe('id,title\n')
  })

  it('quotes what a reader would otherwise split or trim', () => {
    const rows = [['a,b', 'say "hi"', 'two\nlines', ' padded ', 'plain']]
    expect(file('csv', ['a', 'b', 'c', 'd', 'e'], [rows])).toBe(
      'a,b,c,d,e\n"a,b","say ""hi""","two\nlines"," padded ",plain\n'
    )
  })

  it('tells NULL from an empty string', () => {
    expect(file('csv', ['a', 'b'], [[[null, '']]])).toBe('a,b\n,""\n')
  })

  it('quotes a column name that needs it', () => {
    expect(file('csv', ['first, last'], [[]])).toBe('"first, last"\n')
  })

  it('writes JSON columns as JSON, bytes as the database prints them and booleans as words', () => {
    const row = [{ a: [1, 2] }, new Uint8Array([0, 255]), true]
    expect(file('csv', ['j', 'b', 't'], [[row]])).toBe('j,b,t\n"{""a"":[1,2]}",\\x00ff,true\n')
    expect(file('csv', ['b'], [[[new Uint8Array([0, 255])]]], { type: 'mysql' })).toBe(
      'b\n0x00ff\n'
    )
  })
})

describe('JSON', () => {
  it('writes an array of objects that parses back to the rows', () => {
    const text = file('json', ['id', 'title'], [[[1, 'Dune']], [[2, null]]])
    expect(text).toBe('[\n  { "id": 1, "title": "Dune" },\n  { "id": 2, "title": null }\n]\n')
    expect(JSON.parse(text)).toEqual([
      { id: 1, title: 'Dune' },
      { id: 2, title: null }
    ])
  })

  it('writes an empty array for no rows', () => {
    expect(file('json', ['id'], [[]])).toBe('[]\n')
  })

  it('keeps the columns in order and repeated names apart', () => {
    expect(file('json', ['2', '1', '1'], [[['a', 'b', 'c']]])).toBe(
      '[\n  { "2": "a", "1": "b", "1_2": "c" }\n]\n'
    )
  })

  it('keeps what JSON can’t hold as text, and nested JSON as it is', () => {
    const row = [NaN, 10n ** 20n, new Uint8Array([171]), { tags: ['a'] }]
    expect(JSON.parse(file('json', ['n', 'big', 'bytes', 'doc'], [[row]]))).toEqual([
      { n: 'NaN', big: '100000000000000000000', bytes: '\\xab', doc: { tags: ['a'] } }
    ])
  })
})

describe('SQL inserts', () => {
  const books = { schema: 'public', name: 'books' }

  it('names the table and its columns, quoted for the database', () => {
    expect(file('sql', ['id', 'title'], [[[1, 'Dune']]], { type: 'postgres', table: books })).toBe(
      'insert into "public"."books" ("id", "title") values\n  (1, \'Dune\');\n'
    )
    expect(
      file('sql', ['id', 'title'], [[[1, 'Dune']]], { type: 'mysql', table: { name: 'books' } })
    ).toBe("insert into `books` (`id`, `title`) values\n  (1, 'Dune');\n")
  })

  it('uses a stand-in name for rows that aren’t one table’s', () => {
    expect(file('sql', ['n'], [[[1]]])).toBe('insert into "table_name" ("n") values\n  (1);\n')
  })

  it('writes nothing for no rows', () => {
    expect(file('sql', ['id'], [[]])).toBe('')
  })

  it('puts at most 100 rows in a statement', () => {
    const rows = Array.from({ length: 250 }, (_, i) => [i])
    const text = file('sql', ['n'], [rows])
    expect(text.match(/insert into/g)).toHaveLength(3)
    expect(text.match(/\);\n/g)).toHaveLength(3)
    expect(text).toContain('  (99);\ninsert into "table_name" ("n") values\n  (100),')
  })

  it('writes each kind of value as a literal the database reads back', () => {
    const row = [
      null,
      1.5,
      true,
      "it's",
      'a\\b',
      new Uint8Array([1, 171]),
      { a: "o'k" },
      '9007199254740993'
    ]
    const columns = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(file('sql', columns, [[row]]).split('\n')[1]).toBe(
      `  (NULL, 1.5, true, 'it''s', 'a\\b', '\\x01ab', '{"a":"o''k"}', '9007199254740993');`
    )
    expect(file('sql', columns, [[row]], { type: 'mysql' }).split('\n')[1]).toBe(
      `  (NULL, 1.5, 1, 'it''s', 'a\\\\b', X'01ab', '{"a":"o''k"}', '9007199254740993');`
    )
    expect(file('sql', columns, [[row]], { type: 'sqlite' }).split('\n')[1]).toBe(
      `  (NULL, 1.5, 1, 'it''s', 'a\\b', X'01ab', '{"a":"o''k"}', '9007199254740993');`
    )
  })
})

describe('SQL inserts for SQL Server', () => {
  it('writes strings as N literals, bytes as 0x and booleans as 1 and 0', () => {
    const writer = exportWriter('sql', { type: 'mssql', table: { schema: 'dbo', name: 't' } })
    const text =
      writer.start(['s', 'b', 'f']) + writer.rows([["it's 日本", Uint8Array.from([0, 255]), true]])
    expect(text).toBe(
      "insert into [dbo].[t] ([s], [b], [f]) values\n  (N'it''s 日本', 0x00ff, 1);\n"
    )
  })
})
