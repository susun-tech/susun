import type { ConnectionConfig, DbType, SavedConnectionInput, SslMode } from '@shared/types'
import type { ConnectionSource } from '@renderer/store/session'

export const DB_LABELS: Record<DbType, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite'
}

const DEFAULT_PORTS = { postgres: '5432', mysql: '3306' }

// One of the form's logins. `id` is set once it is saved.
export interface DraftAccount {
  id?: string
  user: string
  password: string
}

// The connection form's state. Server and SQLite fields sit side by side so switching the type
// back and forth keeps what was typed. `id` is set when editing a saved connection. A server
// connection has one or more accounts, and the User and Password fields edit the one at index
// `account`, which is the one Connect connects as. `aiAccess` says whether AI apps may read
// the database: 'off', 'own' (as the account the user is connected as) or the index of the account
// their queries log in as.
export interface Draft {
  id?: string
  name: string
  type: DbType
  host: string
  port: string
  accounts: DraftAccount[]
  account: number
  aiAccess: 'off' | 'own' | number
  database: string
  ssl: SslMode
  file: string
}

export function emptyDraft(): Draft {
  return {
    name: '',
    type: 'postgres',
    host: 'localhost',
    port: DEFAULT_PORTS.postgres,
    accounts: [{ user: '', password: '' }],
    account: 0,
    aiAccess: 'off',
    database: '',
    ssl: 'off',
    file: ''
  }
}

// A saved connection's form, on the account `accountId` (or the one with config's user), or
// (without an id) a form filled in from a connection not saved.
export function draftFromSaved({
  id,
  name,
  config,
  accounts,
  accountId,
  aiAccess,
  aiAccountId
}: ConnectionSource): Draft {
  if (config.type === 'sqlite')
    return { ...emptyDraft(), id, name, type: 'sqlite', file: config.file }
  const { host, port, user, password, database, ssl } = config
  const drafts: DraftAccount[] = accounts?.length
    ? accounts.map((a) => ({ ...a }))
    : [{ user, password }]
  const byId = drafts.findIndex((a) => a.id !== undefined && a.id === accountId)
  const account =
    byId >= 0
      ? byId
      : Math.max(
          0,
          drafts.findIndex((a) => a.user === user)
        )
  const aiIndex = drafts.findIndex((a) => a.id !== undefined && a.id === aiAccountId)
  return {
    ...emptyDraft(),
    id,
    name,
    type: config.type,
    host,
    port: String(port),
    accounts: drafts,
    account,
    aiAccess: aiAccess === 'account' ? (aiIndex >= 0 ? aiIndex : 'off') : (aiAccess ?? 'off'),
    database,
    // Connections saved before SSL modes existed have no `ssl`.
    ssl: ssl ?? 'off'
  }
}

// The account the User and Password fields edit.
export function currentAccount(draft: Draft): DraftAccount {
  return draft.accounts[draft.account]
}

export function editAccount(draft: Draft, change: Partial<DraftAccount>): Draft {
  const accounts = draft.accounts.map((a, i) => (i === draft.account ? { ...a, ...change } : a))
  return { ...draft, accounts }
}

// Adds an empty account and moves the fields to it.
export function addAccount(draft: Draft): Draft {
  const accounts = [...draft.accounts, { user: '', password: '' }]
  return { ...draft, accounts, account: accounts.length - 1 }
}

// Removes the current account, unless it is the only one, and moves the fields to the one before
// it (or the new first one).
export function removeAccount(draft: Draft): Draft {
  if (draft.accounts.length <= 1) return draft
  const removed = draft.account
  const accounts = draft.accounts.filter((_, i) => i !== removed)
  // The AI's account keeps pointing at the same one. If it was the one removed, AI access is off.
  const ai = draft.aiAccess
  const aiAccess = typeof ai !== 'number' ? ai : ai === removed ? 'off' : ai > removed ? ai - 1 : ai
  return { ...draft, accounts, account: Math.max(0, removed - 1), aiAccess }
}

// What the account picker calls an account.
export function accountLabel(account: DraftAccount): string {
  return account.user.trim() || 'No user name'
}

// What Save sends. `config` is from toConfig.
export function toSaveInput(
  draft: Draft,
  name: string,
  config: ConnectionConfig
): SavedConnectionInput {
  const accounts = draft.accounts.map(({ id, user, password }) => ({ id, user, password }))
  return {
    id: draft.id,
    name,
    config,
    accounts,
    account: draft.account,
    aiAccess: draft.aiAccess
  }
}

// Switching between Postgres and MySQL also switches a default port to the other default.
export function withType(draft: Draft, type: DbType): Draft {
  const next = { ...draft, type }
  if (type !== 'sqlite' && Object.values(DEFAULT_PORTS).includes(draft.port)) {
    next.port = DEFAULT_PORTS[type]
  }
  return next
}

// The config the form describes, or what to fix first.
export function toConfig(draft: Draft): { config: ConnectionConfig } | { error: string } {
  if (draft.type === 'sqlite') {
    const file = draft.file.trim()
    if (!file) return { error: 'Choose a SQLite database file.' }
    return { config: { type: 'sqlite', file } }
  }
  const host = draft.host.trim()
  if (!host) return { error: 'Enter the server’s host name or IP address.' }
  const port = Number(draft.port.trim())
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'Port must be a whole number from 1 to 65535.' }
  }
  const { type, database, ssl } = draft
  const { user, password } = currentAccount(draft)
  return {
    config: { type, host, port, user: user.trim(), password, database: database.trim(), ssl }
  }
}

// One line saying where a connection goes: "shop on db.example.com:5432", or the file name.
export function describe(config: ConnectionConfig): string {
  if (config.type === 'sqlite') return fileName(config.file)
  const server = `${config.host}:${config.port}`
  return config.database ? `${config.database} on ${server}` : server
}

// The name used when the user leaves the name field empty.
export function defaultName(config: ConnectionConfig): string {
  if (config.type === 'sqlite') return fileName(config.file)
  return config.database || config.host
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}
