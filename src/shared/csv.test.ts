import { describe, expect, it } from 'vitest'
import {
  CsvParser,
  type CsvRecord,
  defaultMapping,
  fieldFor,
  guessDelimiter,
  insertRowsSql,
  mapRecord,
  parseCsv,
  rowsPerInsert
} from './csv'
import { exportWriter } from './export'

const fields = (text: string, delimiter: ',' | ';' | '\t' | '|' = ','): (string | null)[][] =>
  parseCsv(text, delimiter).map((r) => r.fields)

describe('parseCsv', () => {
  it('reads plain fields and every kind of line break', () => {
    expect(fields('a,b\r\nc,d\ne,f\rg,h')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
      ['g', 'h']
    ])
  })

  it('reads quoted fields with delimiters, line breaks and doubled quotes', () => {
    expect(fields('"a,b","say ""hi""","two\r\nlines"\n')).toEqual([
      ['a,b', 'say "hi"', 'two\r\nlines']
    ])
  })

  it('tells an empty field (NULL) from an empty string in quotes', () => {
    expect(fields('1,,""\n')).toEqual([['1', null, '']])
    expect(fields(',\n')).toEqual([[null, null]])
  })

  it('drops a byte order mark and skips blank lines', () => {
    expect(fields('﻿id\n\n1\r\n\r\n2\n')).toEqual([['id'], ['1'], ['2']])
  })

  it('keeps stray quotes and text after a closing quote', () => {
    expect(fields('a"b,"c"d\n')).toEqual([['a"b', 'cd']])
  })

  it('uses the delimiter it is given', () => {
    expect(fields('a;b,c\n', ';')).toEqual([['a', 'b,c']])
    expect(fields('a\tb\n', '\t')).toEqual([['a', 'b']])
  })

  it('says which line each record starts on, counting breaks inside quotes', () => {
    const records = parseCsv('a\n"b\r\nc"\n\nd\n', ',')
    expect(records.map((r) => r.line)).toEqual([1, 2, 5])
  })

  it('reads the same records however the text is split into pieces', () => {
    const text = 'id,name\r\n1,"Ann ""A"" \r\nLee"\r\n2,\r\n3,""'
    const whole = fields(text)
    for (let size = 1; size <= 5; size++) {
      const parser = new CsvParser(',')
      const records: CsvRecord[] = []
      for (let i = 0; i < text.length; i += size)
        records.push(...parser.push(text.slice(i, i + size)))
      records.push(...parser.end())
      expect(records.map((r) => r.fields)).toEqual(whole)
    }
  })

  it('refuses a quote that is never closed', () => {
    expect(() => parseCsv('1,"open\n2,x\n', ',')).toThrow(/line 1 is never closed/)
  })

  it('reads back what export wrote', () => {
    const writer = exportWriter('csv', { type: 'postgres' })
    const text =
      writer.start(['id', 'note']) +
      writer.rows([
        [1, 'a, "b"\nc'],
        [2, null],
        [3, '']
      ]) +
      writer.end()
    expect(fields(text)).toEqual([
      ['id', 'note'],
      ['1', 'a, "b"\nc'],
      ['2', null],
      ['3', '']
    ])
  })
})

describe('guessDelimiter', () => {
  it('picks the delimiter that splits the lines evenly', () => {
    expect(guessDelimiter('a;b;c\n1;2,5;3\n')).toBe(';')
    expect(guessDelimiter('a\tb\n1\t2\n')).toBe('\t')
    expect(guessDelimiter('a,b\n"1;2",3\n')).toBe(',')
    expect(guessDelimiter('a|b|c\n1|2|3')).toBe('|')
  })

  it('falls back to a comma', () => {
    expect(guessDelimiter('just one column\n')).toBe(',')
    expect(guessDelimiter('')).toBe(',')
  })
})

describe('mapping', () => {
  it('matches a header by name, case aside, and leaves the rest unmapped', () => {
    expect(defaultMapping(['id', 'Name', 'age'], ['NAME', ' id ', 'other'], 3)).toEqual([
      1,
      0,
      null
    ])
  })

  it('maps by position without a header', () => {
    expect(defaultMapping(['a', 'b', 'c'], null, 2)).toEqual([0, 1, null])
  })

  it('takes each mapped column its field', () => {
    const record = { fields: ['x', null, 'z'], line: 1 }
    expect(mapRecord(record, { columns: ['c', 'a', 'b'], sources: [2, 0, 1] })).toEqual([
      'z',
      'x',
      null
    ])
  })
})

describe('insertRowsSql', () => {
  it('numbers Postgres placeholders and quotes names', () => {
    expect(
      insertRowsSql(
        'postgres',
        { schema: 'public', name: 'my "t"' },
        ['id', 'name'],
        [
          ['1', 'a'],
          ['2', null]
        ]
      )
    ).toEqual({
      sql: 'insert into "public"."my ""t""" ("id", "name") values ($1, $2), ($3, $4)',
      params: ['1', 'a', '2', null]
    })
  })

  it('uses ? on MySQL and SQLite', () => {
    expect(insertRowsSql('mysql', { name: 't' }, ['a'], [['1'], ['2']]).sql).toBe(
      'insert into `t` (`a`) values (?), (?)'
    )
    expect(insertRowsSql('sqlite', { name: 't' }, ['a'], [['1']]).sql).toBe(
      'insert into "t" ("a") values (?)'
    )
  })

  it('keeps a statement under the placeholder limit', () => {
    expect(rowsPerInsert(3)).toBe(100)
    expect(rowsPerInsert(1000)).toBe(30)
    expect(rowsPerInsert(50000)).toBe(1)
  })
})

describe('fieldFor', () => {
  it('turns true and false into 1 and 0 in MySQL’s and SQLite’s boolean columns', () => {
    expect(fieldFor('mysql', 'tinyint(1)', 'TRUE')).toBe('1')
    expect(fieldFor('mysql', 'boolean', 'false')).toBe('0')
    expect(fieldFor('sqlite', 'BOOLEAN', 'true')).toBe('1')
    expect(fieldFor('mysql', 'tinyint(4)', 'true')).toBe('true')
    expect(fieldFor('postgres', 'boolean', 'true')).toBe('true')
    expect(fieldFor('mysql', 'varchar(5)', 'true')).toBe('true')
    expect(fieldFor('mysql', 'tinyint(1)', null)).toBe(null)
  })
})

describe('SQL Server inserts', () => {
  it('number @p placeholders and stay under its 2,100', () => {
    expect(insertRowsSql('mssql', { name: 't' }, ['a', 'b'], [['1', null]]).sql).toBe(
      'insert into [t] ([a], [b]) values (@p1, @p2)'
    )
    expect(rowsPerInsert(30, 'mssql')).toBe(66)
    expect(rowsPerInsert(3, 'mssql')).toBe(100)
  })
})

describe('line numbers after a field ending in CR', () => {
  it('count the next field’s line breaks from its own start', () => {
    const records = parseCsv('"a\r",x\n"\nb",y\nc,z\n', ',')
    expect(records.map((r) => r.line)).toEqual([1, 3, 5])
  })
})
