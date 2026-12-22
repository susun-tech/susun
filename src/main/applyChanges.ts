import { beginSql, type RowChange } from '@shared/sql'
import type { DbType } from '@shared/types'
import type { DbClient } from './db/client'
import { errorMessage } from './db/errors'

// What a save needs of a client.
type Client = Pick<DbClient, 'query'>

// Why a statement that should have touched one row touched `count`, or null if it touched one.
function wrongCount({ kind, row }: RowChange, count: number | null): string | null {
  if (count === 1) return null
  if (count) return `${row}: ${count} rows would be ${kind === 'delete' ? 'deleted' : 'changed'}.`
  return kind === 'insert'
    ? `${row}: the database added nothing. A trigger may have stopped it.`
    : `${row} wasn’t found: it may have been changed or deleted since it was read.`
}

async function affected(
  client: Client,
  type: DbType,
  { sql, params }: RowChange
): Promise<number | null> {
  if (type !== 'mssql') return (await client.query(sql, params)).rowCount
  // SQL Server's count takes in what the table's triggers changed too; @@rowcount afterwards is the
  // statement's own.
  const { rows } = await client.query(`set nocount on; ${sql}; select @@rowcount`, params)
  return Number(rows[0]?.[0])
}

// A table tab's Save: every change in one transaction, each having to touch exactly one row. If
// one doesn't, or the database refuses it, all are rolled back and the error names its row.
export async function applyChanges(
  client: Client,
  type: DbType,
  changes: RowChange[]
): Promise<void> {
  try {
    await client.query(beginSql(type))
    for (const change of changes) {
      const count = await affected(client, type, change).catch((err: unknown) => {
        throw new Error(`${change.row}: ${errorMessage(err)}`)
      })
      const wrong = wrongCount(change, count)
      if (wrong) throw new Error(wrong)
    }
    await client.query('commit')
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  }
}
