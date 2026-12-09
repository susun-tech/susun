import type { ConnectionConfig } from '@shared/types'
import type { DbClient } from './client'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'
import { ReadOnlyClient } from './readonly'
import { SqliteClient } from './sqlite'

export type { DbClient } from './client'
export { ReconnectingClient } from './reconnecting'

export function createClient(config: ConnectionConfig): DbClient {
  switch (config.type) {
    case 'postgres':
      return new PostgresClient(config)
    case 'mysql':
      return new MysqlClient(config)
    case 'sqlite':
      return new SqliteClient(config)
  }
}

// A client that can't change the database (readonly.ts).
export function createReadOnlyClient(config: ConnectionConfig): DbClient {
  const client = config.type === 'sqlite' ? new SqliteClient(config, true) : createClient(config)
  return new ReadOnlyClient(client, config.type)
}
