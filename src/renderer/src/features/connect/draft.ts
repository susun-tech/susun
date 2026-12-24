import { serverAddress } from '@shared/change'
import type {
  ConnectionConfig,
  DbType,
  SavedConnectionInput,
  SshAuth,
  SshConfig,
  SslMode,
  TlsFiles
} from '@shared/types'
import type { ConnectionSource } from '@renderer/store/session'

export const DB_LABELS: Record<DbType, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mssql: 'SQL Server',
  sqlite: 'SQLite'
}

const DEFAULT_PORTS = { postgres: '5432', mysql: '3306', mssql: '1433' }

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
// their queries log in as. `aiWrites` says whether an AI may ask to make changes.
export interface Draft {
  id?: string
  name: string
  type: DbType
  host: string
  port: string
  accounts: DraftAccount[]
  account: number
  aiAccess: 'off' | 'own' | number
  aiWrites: boolean
  database: string
  ssl: SslMode
  // Certificate files for TLS, used unless `ssl` is off.
  tls: Required<TlsFiles>
  // Whether the connection goes through an SSH server, and its login.
  useSsh: boolean
  ssh: DraftSsh
  file: string
}

export interface DraftSsh {
  host: string
  port: string
  user: string
  auth: SshAuth
  password: string
  keyFile: string
  passphrase: string
}

function emptySsh(): DraftSsh {
  return {
    host: '',
    port: '22',
    user: '',
    auth: 'password',
    password: '',
    keyFile: '',
    passphrase: ''
  }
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
    aiWrites: false,
    database: '',
    ssl: 'off',
    tls: { ca: '', cert: '', key: '' },
    useSsh: false,
    ssh: emptySsh(),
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
  aiAccountId,
  aiWrites = false
}: ConnectionSource): Draft {
  if (config.type === 'sqlite')
    return { ...emptyDraft(), id, name, type: 'sqlite', file: config.file, aiWrites }
  const { host, port, user, password, database, ssl, tls, ssh } = config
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
    aiWrites,
    database,
    // Connections saved before SSL modes existed have no `ssl`.
    ssl: ssl ?? 'off',
    tls: { ca: tls?.ca ?? '', cert: tls?.cert ?? '', key: tls?.key ?? '' },
    useSsh: Boolean(ssh),
    ssh: ssh
      ? {
          host: ssh.host,
          port: String(ssh.port),
          user: ssh.user,
          auth: ssh.auth,
          password: ssh.password ?? '',
          keyFile: ssh.keyFile ?? '',
          passphrase: ssh.passphrase ?? ''
        }
      : emptySsh()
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

// Whether an AI may ask to make changes: only where it may read (a SQLite file always).
export function mayWrite(draft: Draft): boolean {
  return draft.aiWrites && (draft.type === 'sqlite' || draft.aiAccess !== 'off')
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
    aiAccess: draft.aiAccess,
    aiWrites: mayWrite(draft)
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
  const ssh = draft.useSsh ? toSsh(draft.ssh) : undefined
  if (ssh && 'error' in ssh) return ssh
  const tls = toTls(draft)
  return {
    config: {
      type,
      host,
      port,
      user: user.trim(),
      password,
      database: database.trim(),
      ssl,
      ...(tls ? { tls } : {}),
      ...(ssh ? { ssh } : {})
    }
  }
}

// The certificate files given, if any, while TLS is on.
function toTls(draft: Draft): TlsFiles | undefined {
  if (draft.ssl === 'off') return undefined
  const files: TlsFiles = {}
  for (const key of ['ca', 'cert', 'key'] as const) {
    const path = draft.tls[key].trim()
    if (path) files[key] = path
  }
  return Object.keys(files).length ? files : undefined
}

function toSsh(ssh: DraftSsh): SshConfig | { error: string } {
  const host = ssh.host.trim()
  if (!host) return { error: 'Enter the SSH server’s host name or IP address.' }
  const port = Number(ssh.port.trim())
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'The SSH port must be a whole number from 1 to 65535.' }
  }
  const user = ssh.user.trim()
  if (!user) return { error: 'Enter the user name for the SSH server.' }
  const config: SshConfig = { host, port, user, auth: ssh.auth }
  if (ssh.auth === 'password') config.password = ssh.password
  if (ssh.auth === 'key') {
    const keyFile = ssh.keyFile.trim()
    if (!keyFile) return { error: 'Choose the private key file for the SSH login.' }
    config.keyFile = keyFile
    if (ssh.passphrase) config.passphrase = ssh.passphrase
  }
  return config
}

// One line saying where a connection goes: "shop on db.example.com:5432", or the file name.
export function describe(config: ConnectionConfig): string {
  return config.type === 'sqlite' ? fileName(config.file) : serverAddress(config)
}

// The name used when the user leaves the name field empty.
export function defaultName(config: ConnectionConfig): string {
  if (config.type === 'sqlite') return fileName(config.file)
  return config.database || config.host
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}
