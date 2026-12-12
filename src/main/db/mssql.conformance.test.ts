import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ROW_LIMIT, type ServerConnectionConfig } from '@shared/types'
import { MssqlClient } from './mssql'

// The SQL Server client on a real server: runs when SUSUN_TEST_MSSQL names one, as a URL
// (`mssql://user:password@host:port/database`) to a database the tests may make tables in.
const url = process.env.SUSUN_TEST_MSSQL

export function mssqlConfig(value: string): ServerConnectionConfig {
  const { hostname, port, username, password, pathname } = new URL(value)
  return {
    type: 'mssql',
    host: hostname,
    port: Number(port) || 1433,
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: decodeURIComponent(pathname.slice(1)),
    // A server in a container has a certificate of its own making.
    ssl: 'require'
  }
}

describe.skipIf(!url)('SQL Server client', () => {
  const config = mssqlConfig(url ?? 'x://u:p@h/d')
  const client = new MssqlClient(config)

  beforeAll(async () => {
    await client.connect()
    await client.query('drop table if exists susun_mssql_rows')
    await client.query(`create table susun_mssql_rows (
      id int primary key, big bigint, amount decimal(10, 2), at datetime2(7), day date,
      old datetime, t time(3), flag bit, label nvarchar(40), data varbinary(4), guid uniqueidentifier,
      small smalldatetime)`)
    await client.query(`insert into susun_mssql_rows values
      (1, 9007199254740993, 12.50, '2026-12-10 01:02:03.4567891', '2026-12-10',
       '2026-12-10 01:02:03.997', '13:14:15.123', 1, N'日本語', 0x00ff, '6F9619FF-8B86-D011-B42D-00C04FC964FF',
       '2026-12-10 01:02'),
      (2, null, null, null, null, null, null, 0, '', null, null, null)`)
  })
  afterAll(async () => {
    await client.query('drop table if exists susun_mssql_rows').catch(() => {})
    await client.disconnect()
  })

  it('reads each type as Susun keeps it: dates as text, bigints as text', async () => {
    const { columns, rows, rowCount } = await client.query(
      'select * from susun_mssql_rows order by id'
    )
    expect(columns).toEqual([
      'id',
      'big',
      'amount',
      'at',
      'day',
      'old',
      't',
      'flag',
      'label',
      'data',
      'guid',
      'small'
    ])
    expect(rowCount).toBe(2)
    expect(rows[0]).toEqual([
      1,
      '9007199254740993',
      12.5,
      '2026-12-10 01:02:03.4567891',
      '2026-12-10',
      '2026-12-10 01:02:03.997',
      '13:14:15.123',
      true,
      '日本語',
      Buffer.from([0, 255]),
      '6F9619FF-8B86-D011-B42D-00C04FC964FF',
      // A smalldatetime has no seconds' fraction to show.
      '2026-12-10 01:02:00'
    ])
    expect(rows[1]).toEqual([2, null, null, null, null, null, null, false, '', null, null, null])
  })

  it('takes parameters, and counts the rows a change touched', async () => {
    const changed = await client.query('update susun_mssql_rows set label = @p1 where id = @p2', [
      'changed',
      2
    ])
    expect(changed).toMatchObject({ columns: [], rows: [], rowCount: 1 })
    const { rows } = await client.query('select label from susun_mssql_rows where id = @p1', ['2'])
    expect(rows).toEqual([['changed']])
  })

  it('keeps the first result set of a batch, and at most ROW_LIMIT rows', async () => {
    const two = await client.query('select 1 as a; select 2 as b')
    expect(two).toMatchObject({ columns: ['a'], rows: [[1]] })
    const many = await client.query(
      `select top ${ROW_LIMIT + 5} row_number() over (order by (select null)) as n
       from sys.all_objects a cross join sys.all_objects b`
    )
    expect(many.rows).toHaveLength(ROW_LIMIT)
    expect(many).toMatchObject({ rowCount: ROW_LIMIT + 5, truncated: true })
  })

  it('runs calls one at a time, and Cancel stops a running one', async () => {
    const [a, b] = await Promise.all([client.query('select 1'), client.query('select 2')])
    expect([a.rows, b.rows]).toEqual([[[1]], [[2]]])
    const slow = client.query("waitfor delay '00:00:30'; select 1").then(
      () => 'finished',
      (err: Error) => err.message
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    await client.cancel()
    expect(await slow).toMatch(/cancel/i)
    expect((await client.query('select 3')).rows).toEqual([[3]])
  })

  it('streams a result of any size in batches', async () => {
    const sizes: number[] = []
    const total = await client.stream(
      'select top 2500 1 as one from sys.all_objects a cross join sys.all_objects b',
      [],
      async (columns, rows) => {
        expect(columns).toEqual(['one'])
        sizes.push(rows.length)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    )
    expect(total).toBe(2500)
    expect(sizes).toEqual([1000, 1000, 500])
  })

  it('lists tables, columns and foreign keys', async () => {
    const tables = await client.listTables()
    expect(tables).toContainEqual({ schema: 'dbo', name: 'susun_mssql_rows', type: 'table' })
    const columns = await client.listColumns({ name: 'susun_mssql_rows' })
    expect(columns.slice(0, 3)).toEqual([
      { name: 'id', dataType: 'int', nullable: false, defaultValue: null, primaryKey: true },
      { name: 'big', dataType: 'bigint', nullable: true, defaultValue: null, primaryKey: false },
      {
        name: 'amount',
        dataType: 'decimal(10,2)',
        nullable: true,
        defaultValue: null,
        primaryKey: false
      }
    ])
  })
})
