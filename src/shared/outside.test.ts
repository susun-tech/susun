import { describe, expect, it } from 'vitest'
import { reachesOutside } from './outside'

describe('reachesOutside', () => {
  it('finds what a rollback can’t undo', () => {
    expect(reachesOutside("select dblink_exec('dbname=shop', 'drop table x')", 'postgres')).toBe(
      true
    )
    expect(reachesOutside("copy t to program 'curl evil'", 'postgres')).toBe(true)
    expect(reachesOutside("copy t to '/var/lib/postgresql/x.csv'", 'postgres')).toBe(true)
    expect(reachesOutside("select pg_logical_emit_message(false, 'p', 'x')", 'postgres')).toBe(true)
    expect(reachesOutside("select lo_export(1, '/tmp/x')", 'postgres')).toBe(true)
    expect(reachesOutside("exec xp_cmdshell 'dir'", 'mssql')).toBe(true)
    expect(reachesOutside("exec ('drop table t') at loopback", 'mssql')).toBe(true)
    expect(reachesOutside("select * from openquery(srv, 'select 1')", 'mssql')).toBe(true)
    expect(reachesOutside("exec sp_configure 'show advanced options', 1", 'mssql')).toBe(true)
    // Built from text, past the list of names.
    expect(
      reachesOutside(
        "do $$begin execute 'select dbl' || 'ink_exec(''x'', ''y'')'; end$$",
        'postgres'
      )
    ).toBe(true)
    expect(
      reachesOutside(
        "create function f() returns void language plpgsql as $$begin execute format('%s', 1); end$$",
        'postgres'
      )
    ).toBe(true)
    expect(
      reachesOutside("create function f() returns int language plpython3u as 'x'", 'postgres')
    ).toBe(true)
    expect(reachesOutside("exec ('xp_' + 'cmdshell ''dir''')", 'mssql')).toBe(true)
    expect(reachesOutside('declare @s nvarchar(99) = 1; exec @s', 'mssql')).toBe(true)
    expect(reachesOutside("execute N'select 1'", 'mssql')).toBe(true)
  })

  it('lets an ordinary change script through', () => {
    expect(reachesOutside('alter table orders add column note text', 'postgres')).toBe(false)
    expect(reachesOutside("exec sp_rename 'dbo.t.a', 'b', 'COLUMN'", 'mssql')).toBe(false)
    expect(reachesOutside('grant execute on function f() to app', 'postgres')).toBe(false)
    expect(
      reachesOutside(
        'create trigger t after insert on o for each row execute function f()',
        'postgres'
      )
    ).toBe(false)
    expect(reachesOutside('do $$begin perform 1; end$$', 'postgres')).toBe(false)
    expect(reachesOutside('exec dbo.make_report 2026', 'mssql')).toBe(false)
    expect(reachesOutside("select sysdatetimeoffset() at time zone 'UTC'", 'mssql')).toBe(false)
  })
})
