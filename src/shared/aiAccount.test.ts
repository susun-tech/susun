import { describe, expect, it } from 'vitest'
import { AI_ACCOUNT_NAME, PASSWORD_PLACEHOLDER, readOnlyAccountSql } from './aiAccount'

describe('readOnlyAccountSql', () => {
  it('grants only reading, on the connection’s database', () => {
    const postgres = readOnlyAccountSql('postgres', 'shop') ?? ''
    expect(postgres).toContain(`create role ${AI_ACCOUNT_NAME} login`)
    expect(postgres).toContain('grant connect on database "shop"')
    expect(postgres).toContain('default_transaction_read_only = on')
    const mysql = readOnlyAccountSql('mysql', 'shop') ?? ''
    expect(mysql).toContain('grant select, show view on `shop`.*')
    for (const sql of [postgres, mysql]) {
      const grants = sql.split('\n').filter((line) => /^(grant|alter default)/.test(line))
      expect(grants.length).toBeGreaterThan(0)
      for (const grant of grants) {
        expect(grant).toMatch(/grant (connect|usage|select|select, show view) on /)
      }
      expect(sql).toContain(PASSWORD_PLACEHOLDER)
    }
  })

  it('quotes a database name that needs it', () => {
    expect(readOnlyAccountSql('postgres', 'my "db"')).toContain('"my ""db"""')
    expect(readOnlyAccountSql('mysql', 'my`db')).toContain('`my``db`')
  })

  it('has none for SQLite, which has no accounts', () => {
    expect(readOnlyAccountSql('sqlite', '')).toBeNull()
  })
})
