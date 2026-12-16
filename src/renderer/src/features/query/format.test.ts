import { describe, expect, it } from 'vitest'
import { applyChanges, reformat } from './format'
import type { DbType } from '@shared/types'

function formatted(sql: string, type: DbType = 'postgres', capitals = true): string {
  return applyChanges(sql, reformat(sql, type, capitals).changes)
}

describe('reformat', () => {
  it('puts a clause to a line and keywords in capitals', () => {
    expect(formatted("select a,b from t where a=1 and b='x' order by 1")).toBe(
      "SELECT\n  a,\n  b\nFROM\n  t\nWHERE\n  a = 1\n  AND b = 'x'\nORDER BY\n  1"
    )
  })

  it('leaves keywords as typed without capitals', () => {
    expect(formatted('Select a From t', 'postgres', false)).toBe('Select\n  a\nFrom\n  t')
  })

  it('changes nothing in a script already laid out', () => {
    const sql = 'SELECT\n  1;\n\nSELECT\n  2;\n'
    expect(reformat(sql, 'postgres', true).changes).toEqual([])
  })

  it('separates statements that share a line, and keeps what lies between the others', () => {
    expect(formatted('select 1; select 2;\n-- then\nselect 3;')).toBe(
      'SELECT\n  1;\n\nSELECT\n  2;\n-- then\nSELECT\n  3;'
    )
  })

  it("keeps Postgres's operators and a dollar-quoted body", () => {
    expect(formatted("select data->>'a', x::text from t where id = $1")).toBe(
      "SELECT\n  data ->> 'a',\n  x::text\nFROM\n  t\nWHERE\n  id = $1"
    )
    const body = '$$ begin  return   1; end $$'
    expect(
      formatted(`create function f() returns int language plpgsql as ${body}; select 1`)
    ).toContain(body)
  })

  it("leaves MySQL's DELIMITER lines alone", () => {
    const sql =
      'DELIMITER //\ncreate procedure p() begin select 1; end//\nDELIMITER ;\nselect `a b` from t'
    const out = formatted(sql, 'mysql')
    expect(out).toContain('DELIMITER //\n')
    expect(out).toContain('//\nDELIMITER ;\n')
    expect(out.endsWith('SELECT\n  `a b`\nFROM\n  t')).toBe(true)
  })

  it("leaves SQL Server's GO lines alone", () => {
    expect(formatted('select top 5 [a b] from dbo.t\nGO\nselect 2\nGO', 'mssql')).toBe(
      'SELECT\n  TOP 5 [a b]\nFROM\n  dbo.t\nGO\nSELECT\n  2\nGO'
    )
  })

  it("reads SQLite's numbered parameters", () => {
    expect(formatted('select "x" from t where a=?1', 'sqlite')).toBe(
      'SELECT\n  "x"\nFROM\n  t\nWHERE\n  a = ?1'
    )
  })

  it('leaves a statement it cannot read as it is, and says which line', () => {
    const sql = 'select 1;\nselect ((2 from t;\nselect  3'
    const result = reformat(sql, 'postgres', true)
    expect(result.failed).toEqual([2])
    expect(applyChanges(sql, result.changes)).toBe('SELECT\n  1;\nselect ((2 from t;\nSELECT\n  3')
  })
})
