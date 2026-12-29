import { describe, expect, it } from 'vitest'
import { saveScript } from './saveScript'
import { deleteRowSql, insertRowSql, updateRowSql, type RowChange } from './sql'
import type { DbType } from './types'

const id = [{ column: 'id', value: 7 }]
const update = (type: DbType, column: string, value: unknown): RowChange => ({
  kind: 'update',
  row: 'Row id = 7',
  ...updateRowSql(type, { name: 't' }, [{ column, value }], id)
})

describe('saveScript', () => {
  it('writes the values in, in one transaction', () => {
    const table = { schema: 'public', name: 'users' }
    const values = [
      { column: 'name', value: "O'Brien" },
      { column: 'note', value: null }
    ]
    const changes: RowChange[] = [
      { kind: 'delete', row: '', ...deleteRowSql('postgres', table, id) },
      { kind: 'update', row: '', ...updateRowSql('postgres', table, values, id) },
      { kind: 'insert', row: '', ...insertRowSql('postgres', table, values) },
      { kind: 'insert', row: '', ...insertRowSql('postgres', table, []) }
    ]
    expect(saveScript('postgres', changes)).toBe(
      `begin;

delete from "public"."users" where "id" = 7;

update "public"."users" set "name" = 'O''Brien', "note" = NULL where "id" = 7;

insert into "public"."users" ("name", "note") values ('O''Brien', NULL);

insert into "public"."users" default values;

commit;
`
    )
  })

  it('leaves alone what looks like a placeholder in a name or a value', () => {
    const lines = (type: DbType, column: string): string =>
      saveScript(type, [update(type, column, '$2 ? @p2 $&')])
    expect(lines('postgres', 'a"$1')).toContain(`set "a""$1" = '$2 ? @p2 $&' where "id" = 7;`)
    expect(lines('sqlite', 'ok?')).toContain(`set "ok?" = '$2 ? @p2 $&' where "id" = 7;`)
    expect(lines('mysql', 'a`?')).toContain("set `a``?` = '$2 ? @p2 $&' where `id` = 7;")
    expect(lines('mssql', 'a]@p1')).toContain("set [a]]@p1] = N'$2 ? @p2 $&' where [id] = 7;")
  })

  it('doubles a backslash on MySQL, and has SQL Server undo all of a failed script', () => {
    expect(saveScript('mysql', [update('mysql', 'a', 'c:\\x')])).toContain("= 'c:\\\\x'")
    expect(saveScript('mssql', [update('mssql', 'a', 'x')])).toMatch(/^set xact_abort on;\ngo\n/)
  })
})
