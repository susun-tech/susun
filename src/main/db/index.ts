import type { ConnectionConfig } from '@shared/types'
import type { DbClient, StreamingClient } from './client'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'
import { ReadOnlyClient } from './readonly'
import { SqliteClient } from './sqlite'
import { TunneledClient } from './tunneled'

export type { DbClient, StreamingClient } from './client'
export { ReconnectingClient } from './reconnecting'

export function createClient(config: ConnectionConfig): StreamingClient {
  if (config.type !== 'sqlite' && config.ssh) {
    const target = { host: config.host, port: config.port }
    return new TunneledClient(config.ssh, target, (route) =>
      config.type === 'postgres'
        ? new PostgresClient(config, route)
        : new MysqlClient(config, route)
    )
  }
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
