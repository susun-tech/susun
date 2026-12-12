import { describe, expect, it } from 'vitest'
import {
  accountName,
  createUserSql,
  dropUserSql,
  grantSql,
  killSql,
  maintenanceOf,
  passwordSql
} from './server'

describe('server SQL', () => {
  it('kills by a whole-number id only', () => {
    expect(killSql('postgres', 42, 'query')).toBe('select pg_cancel_backend(42)')
    expect(killSql('postgres', '42', 'connection')).toBe('select pg_terminate_backend(42)')
    expect(killSql('mysql', 7, 'query')).toBe('kill query 7')
    expect(killSql('mysql', 7, 'connection')).toBe('kill 7')
    expect(() => killSql('mysql', '7; drop table x', 'query')).toThrow('Not a connection id')
  })

  it('names accounts and quotes passwords for each database', () => {
    expect(accountName('mysql', "o'neil", '%')).toBe("'o''neil'@'%'")
    expect(accountName('postgres', 'Ann')).toBe('"Ann"')
    expect(createUserSql('postgres', 'ann', "it's")).toBe(
      `create role "ann" login password 'it''s'`
    )
    expect(createUserSql('mysql', 'ann', 'a\\b', 'localhost')).toBe(
      `create user 'ann'@'localhost' identified by 'a\\\\b'`
    )
    expect(passwordSql('mysql', 'ann', 'x')).toBe(`alter user 'ann'@'%' identified by 'x'`)
  })

  it('grants and revokes on a table or every table', () => {
    expect(
      grantSql('postgres', true, ['select', 'insert'], { schema: 'app', name: 't' }, 'ann')
    ).toBe('grant select, insert on "app"."t" to "ann"')
    expect(grantSql('postgres', false, ['select'], { all: true, schema: 'public' }, 'ann')).toBe(
      'revoke select on all tables in schema "public" from "ann"'
    )
    expect(grantSql('mysql', true, ['select'], { all: true, schema: 'shop' }, 'ann', '%')).toBe(
      "grant select on `shop`.* to 'ann'@'%'"
    )
  })

  it('offers each database’s own maintenance', () => {
    expect(maintenanceOf('mysql', { name: 't' }).map((m) => m.sql)).toEqual([
      'analyze table `t`',
      'check table `t`',
      'optimize table `t`',
      'repair table `t`'
    ])
    expect(maintenanceOf('sqlite', { name: 't' })[1].sql).toBe('pragma integrity_check("t")')
  })
})

describe('SQL Server', () => {
  it('ends a connection, but can’t stop only its query', () => {
    expect(killSql('mssql', 53, 'connection')).toBe('kill 53')
    expect(() => killSql('mssql', 53, 'query')).toThrow('can only end')
  })

  it('makes a login and its user, and grants on a schema', () => {
    expect(createUserSql('mssql', 'ann', "it's")).toBe(
      "create login [ann] with password = N'it''s'; create user [ann] for login [ann]"
    )
    expect(dropUserSql('mssql', 'ann')).toEqual(['drop user if exists [ann]', 'drop login [ann]'])
    expect(grantSql('mssql', true, ['select'], { all: true, schema: 'dbo' }, 'ann')).toBe(
      'grant select on schema::[dbo] to [ann]'
    )
  })
})
