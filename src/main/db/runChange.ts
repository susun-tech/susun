import type { DbType, QueryResult } from '@shared/types'
import type { DbClient } from './client'

// Runs one statement the user approved (src/main/agent/changes.ts) on a client of its own, as it
// is, and makes sure that what is reported as done is kept.

export const LEFT_OPEN =
  'The batch left a transaction open, so what it did inside that transaction was rolled back.'
export const LOST =
  'The connection was lost while it ran, so it may or may not have been kept. Check before asking for it again.'
export const STOPPED =
  'It was stopped while it ran. Check what was kept before asking for it again.'

export async function runChange(
  client: DbClient,
  type: DbType,
  sql: string,
  job: { stopped: boolean }
): Promise<QueryResult> {
  let lost = false
  client.onLost(() => {
    lost = true
  })
  try {
    const result = await client.query(sql)
    // A server set to autocommit = 0 opens a transaction for the statement, which closing the
    // connection would roll back. With autocommit on this does nothing.
    if (type === 'mysql') await client.query('commit')
    // A batch can begin a transaction and not end it, which closing the connection rolls back.
    if (type === 'mssql') {
      const { rows } = await client.query('select @@trancount')
      if (Number(rows[0]?.[0]) !== 0) throw new Error(LEFT_OPEN)
    }
    return result
  } catch (err) {
    // The database's own message goes on lines of its own: the AI is told only the first.
    const message = (err as Error).message
    if (job.stopped) throw new Error(`${STOPPED}\n\n${message}`, { cause: err })
    if (lost) throw new Error(`${LOST}\n\n${message}`, { cause: err })
    throw err
  }
}
