import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DbType, ServerConnectionConfig } from '@shared/types'
import type { DbClient } from './client'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'

// Which columns the database numbers itself, on real servers. An AI that isn't told picks a number,
// and the next row the database numbers may then clash with it. Each runs when its variable names
// a server (as in readonly.conformance.test.ts). SQLite's is tried through the app, by
// e2e/agent.spec.ts.

type ServerType = Exclude<DbType, 'sqlite'>

const PORTS = { postgres: 5432, mysql: 3306, mssql: 1433 }

const SERVERS = (
  [
    ['PostgreSQL', 'SUSUN_TEST_POSTGRES', 'postgres'],
    ['MySQL', 'SUSUN_TEST_MYSQL', 'mysql'],
    ['MariaDB', 'SUSUN_TEST_MARIADB', 'mysql'],
    ['SQL Server', 'SUSUN_TEST_MSSQL', 'mssql']
  ] as const
).flatMap(([name, env, type]) => {
  const url = process.env[env]
  return url ? [{ name, type, config: config(url, type) }] : []
})

function config(url: string, type: ServerType): ServerConnectionConfig {
  const { hostname, port, username, password, pathname } = new URL(url)
  return {
    type,
    host: hostname,
    port: Number(port) || PORTS[type],
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    ssl: type === 'mssql' ? 'require' : 'off'
  }
}

function client(config: ServerConnectionConfig): DbClient {
  if (config.type === 'postgres') return new PostgresClient(config)
  return config.type === 'mysql' ? new MysqlClient(config) : new MssqlClient(config)
}

const NUMBERED: Record<ServerType, string> = {
  postgres: 'int generated always as identity primary key',
  mysql: 'int auto_increment primary key',
  mssql: 'int identity(1,1) primary key'
}

it.skipIf(SERVERS.length > 0)('needs a server (see the comment above)', () => {})

describe.each(SERVERS)('columns on $name', ({ type, config }) => {
  let db: DbClient

  beforeAll(async () => {
    db = client(config)
    await db.connect()
    for (const table of ['susun_columns_auto', 'susun_columns_plain']) {
      await db.query(`drop table if exists ${table}`)
    }
    await db.query(`create table susun_columns_auto (id ${NUMBERED[type]}, n int not null)`)
    await db.query('create table susun_columns_plain (id int primary key, n int default 1)')
  })
  afterAll(async () => {
    for (const table of ['susun_columns_auto', 'susun_columns_plain']) {
      await db.query(`drop table if exists ${table}`).catch(() => {})
    }
    await db.disconnect()
  })

  it('says which are numbered by the database, for one table and for several', async () => {
    const auto = await db.listColumns({ name: 'susun_columns_auto' })
    expect(auto).toMatchObject([
      { name: 'id', primaryKey: true, autoIncrement: true },
      { name: 'n', primaryKey: false }
    ])
    expect(auto[1]).not.toHaveProperty('autoIncrement')

    const plain = await db.listColumns({ name: 'susun_columns_plain' })
    expect(plain).toHaveLength(2)
    for (const column of plain) expect(column).not.toHaveProperty('autoIncrement')

    expect(
      await db.listColumnsOf([{ name: 'susun_columns_plain' }, { name: 'susun_columns_auto' }])
    ).toEqual([plain, auto])
  })
})
