// Types shared by the main process, preload and renderer. Keep this folder free of Node, Electron
// and DOM APIs, since it is compiled for both sides.

export const DB_TYPES = ['postgres', 'mysql', 'mssql', 'sqlite'] as const

export type DbType = (typeof DB_TYPES)[number]

// TLS for Postgres and MySQL. 'require' encrypts but accepts any certificate (Postgres's
// sslmode=require); 'verify' also checks the certificate chain against the trusted CAs and the
// host name against the certificate (sslmode=verify-full).
export const SSL_MODES = ['off', 'require', 'verify'] as const

export type SslMode = (typeof SSL_MODES)[number]

// How an SSH login proves who it is: a password, a private key file, or the system's SSH agent
// (Pageant on Windows).
export const SSH_AUTHS = ['password', 'key', 'agent'] as const

export type SshAuth = (typeof SSH_AUTHS)[number]

// An SSH server a connection is reached through. The password and the key's passphrase are
// stored encrypted, like an account's password, and come back decrypted.
export interface SshConfig {
  host: string
  port: number
  user: string
  auth: SshAuth
  password?: string
  // The private key file, in OpenSSH's format.
  keyFile?: string
  passphrase?: string
}

// Files for TLS: the CA that signed the server's certificate (trusted besides the system's), and
// a client certificate and its key for a server that asks for one. PEM files.
export interface TlsFiles {
  ca?: string
  cert?: string
  key?: string
}

export interface ServerConnectionConfig {
  type: 'postgres' | 'mysql' | 'mssql'
  host: string
  port: number
  user: string
  password: string
  // Empty means the server default: the user's own database on Postgres, none on MySQL.
  database: string
  ssl: SslMode
  // Used unless `ssl` is 'off'.
  tls?: TlsFiles
  // The host and port are then as the SSH server sees them (often `localhost`).
  ssh?: SshConfig
}

export interface SqliteConnectionConfig {
  type: 'sqlite'
  file: string
}

export type ConnectionConfig = ServerConnectionConfig | SqliteConnectionConfig

// One of a saved server connection's logins. Its password is stored encrypted and comes back
// decrypted.
export interface SavedAccount {
  id: string
  user: string
  password: string
}

// Whether AI apps may read a connection's database: not at all, as the account the user is
// connected as, or as an account kept for it.
export type AiAccess = 'off' | 'own' | 'account'

// What AI apps may do on an open connection now (`DbApi.aiAccess`). 'unsaved' is a server
// connection that isn't saved, which has nowhere to say, so it is refused like 'off'. `user` is
// the account's user name with 'account'.
export interface AiAccessState {
  mode: AiAccess | 'unsaved'
  user?: string
  // Whether an AI may also ask to make changes, each of which the user approves (./change). Only a
  // saved connection can say so, a SQLite one too.
  writes: boolean
}

// A connection saved on the connect screen. A server connection has one or more accounts, the
// logins it can connect as; `config` has the user and password of `accountId`'s, the one last
// connected as (or the first).
export interface SavedConnection {
  id: string
  name: string
  config: ConnectionConfig
  // In the order the form shows them. None for SQLite.
  accounts: SavedAccount[]
  accountId?: string
  // Whether AI apps may read the database (AI access), which a server connection must say:
  // 'off' until the user chooses. SQLite has no accounts and is always readable.
  aiAccess: AiAccess
  // With 'account', the account AI apps' queries log in as, whichever one the user is on.
  aiAccountId?: string
  // Whether an AI may ask to make changes: false until the user turns it on, and never true while
  // `aiAccess` is 'off'.
  aiWrites: boolean
  // When it was last connected to, in ms since the epoch, if ever.
  lastUsedAt?: number
}

// What `api.connections.save` takes: without an `id` it adds a connection, with one it replaces
// that saved connection. A server connection's logins are in `accounts` (the user and password in
// `config` are ignored): one without an `id` is added, and a saved one left out is deleted.
// `account` is the index of the one to connect as next. `aiAccess` is 'off', 'own', or the index
// of the account AI apps' queries log in as; left out, it is 'off'. `aiWrites` left out is false.
export interface SavedConnectionInput {
  id?: string
  name: string
  config: ConnectionConfig
  accounts: AccountInput[]
  account: number
  aiAccess?: 'off' | 'own' | number
  aiWrites?: boolean
}

export interface AccountInput {
  id?: string
  user: string
  password: string
}

// `schema` is the Postgres schema. MySQL (one database per connection) and SQLite leave it unset.
export interface TableRef {
  schema?: string
  name: string
}

export interface TableInfo extends TableRef {
  type: 'table' | 'view'
  // Row-level security is on: an account may see only some of the rows. Postgres's tables, and SQL
  // Server's tables and views, where it is told only to an account that may see the policy.
  rowSecurity?: true
}

export interface ColumnInfo {
  name: string
  // As the database declares it, e.g. `character varying(255)`, `int unsigned`, `TEXT`.
  dataType: string
  nullable: boolean
  // The default as the database reports it (an expression or a literal, quoting varies by
  // database), or null if there is none.
  defaultValue: string | null
  primaryKey: boolean
  // True for a column the database numbers itself, which an INSERT leaves out: Postgres's and SQL
  // Server's identity, MySQL's auto_increment, SQLite's INTEGER PRIMARY KEY. (A Postgres serial
  // has a default that says so instead.)
  autoIncrement?: boolean
}

// A foreign key: `columns` of `table` refer to `referencedColumns` of `references`, pairwise in
// order. A key of several columns lists them all.
export interface ForeignKeyInfo {
  // The constraint's name. SQLite's foreign keys have none.
  name: string | null
  table: TableRef
  columns: string[]
  references: TableRef
  referencedColumns: string[]
  // What happens to the row when the referenced row is updated or deleted, as the database words
  // it, e.g. `CASCADE`, `SET NULL`, `NO ACTION`.
  onUpdate: string
  onDelete: string
}

// The most rows a query result keeps, so a large result can't fill the app's memory.
export const ROW_LIMIT = 10_000

// Rows are arrays in `columns` order, so duplicate column names (`select a.id, b.id`) survive.
// Integers too large for a JS number arrive as strings. Statements that return no rows have empty
// `columns` and `rows`, and `rowCount` is the number of rows they changed.
//
// A statement that returns more than ROW_LIMIT rows keeps the first ROW_LIMIT, with `truncated`
// set. Its `rowCount` is then how many it returned in all if the driver read every row anyway
// (MySQL), or null if it stopped reading (Postgres, SQLite). `stopped` says whether the statement
// stopped running there too: a SELECT does, so it never worked out later rows nor called
// functions for them, while an INSERT, UPDATE or DELETE ... RETURNING has made all its changes.
export interface QueryResult {
  columns: string[]
  rows: unknown[][]
  rowCount: number | null
  truncated?: boolean
  stopped?: boolean
  durationMs: number
}

// The Settings window's sections, in the order its sidebar lists them.
export const SETTINGS_SECTIONS = ['queries', 'updates', 'usage', 'aiAccess', 'aiChat'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export function isSettingsSection(value: unknown): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly unknown[]).includes(value)
}

// The app's settings, kept in susun.db and changed in the Settings window.
export interface Settings {
  // Before a query tab with unsaved SQL closes, ask whether to save it: closed on its own, or, where
  // its SQL isn't kept (`keepTabs`), by disconnecting, closing the window or quitting. The prompt's
  // "Don't ask again" turns this off. Changes to a table are asked about either way.
  askToSaveQueries: boolean
  // Keep each connection's open tabs, with their unsaved SQL (src/main/kept.ts), so that they come
  // back when it is next connected to. Turning it off forgets those kept.
  keepTabs: boolean
  // Keywords the query editor completes come in capitals (SELECT rather than select). What the user
  // types is never changed.
  capitalizeKeywords: boolean
  // Check GitHub for a new version at launch and every few hours, and say when there is one. Null
  // until the user has answered the first launch's question: Susun doesn't check before then.
  checkForUpdates: boolean | null
  // Download a new version as soon as a check finds it. Off until the user turns it on: a yes to
  // checking was given on the promise that nothing downloads until they say so.
  downloadUpdates: boolean
  // Install a downloaded update when the app quits. Off, it waits for the user to choose Update now.
  installUpdates: boolean
  // Send an anonymous report each time the app opens (src/main/usage.ts): a random id for this
  // copy, the version and the kind of system. Null until the user has answered the question about
  // it: nothing is sent before then, or after a no.
  usageReports: boolean | null
  // Let AI apps on this computer use Susun over MCP (src/main/agent): read the connected
  // database and open tabs. Off until the user turns it on.
  aiAccess: boolean
  // The chat panel (src/shared/chat.ts): who serves the model, the model to use with each
  // provider, and the custom provider's address. The API keys are not settings: they are kept
  // encrypted, and no page ever reads them.
  chatProvider: 'anthropic' | 'openai' | 'custom'
  chatModelAnthropic: string
  chatModelOpenai: string
  chatModelCustom: string
  chatBaseUrl: string
}

export const DEFAULT_SETTINGS: Settings = {
  askToSaveQueries: true,
  keepTabs: true,
  capitalizeKeywords: true,
  checkForUpdates: null,
  downloadUpdates: false,
  installUpdates: true,
  usageReports: null,
  aiAccess: false,
  chatProvider: 'anthropic',
  chatModelAnthropic: 'claude-opus-5-5',
  chatModelOpenai: '',
  chatModelCustom: '',
  chatBaseUrl: ''
}

// Where the app's updater is (src/main/updates.ts). Every window shows the same.
export interface UpdateState {
  // `available`, `downloading`, `ready` and `preparing` have a `version`, and so does an `error`
  // that isn't a check's. An `available` one waits for the user to choose Download, and a `ready` one
  // for Update now or, with `installsOnQuit`, the app's next quit. `preparing` is after Update now,
  // until macOS has taken the update in and the app can quit.
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'preparing' | 'error'
  // The version this is.
  current: string
  // Whether this build can update itself: a packaged one. Otherwise nothing is checked or asked.
  supported: boolean
  // The new version found, being downloaded or ready to install.
  version: string | null
  // How much of it has downloaded, 0 to 100.
  percent: number
  // Why the last check or download failed.
  error: string | null
  // When a check last finished, in ms since the epoch.
  checkedAt: number | null
  // The user chose Later: the offer and the badge stay away until the next launch.
  dismissed: boolean
  // Whether a downloaded update installs when the app quits: the `installUpdates` setting, but for
  // an update macOS has already taken in, which installs then whatever the setting says since.
  installsOnQuit: boolean
}

// A run in a connection's history: the SQL run (the selection, or the whole editor) and how it went.
export interface HistoryEntry {
  id: number
  sql: string
  // When it ran, in ms since the epoch.
  ranAt: number
  durationMs: number
  status: 'done' | 'failed' | 'cancelled'
  // e.g. "40 rows", "3 statements", or the error.
  summary: string
}

export type NewHistoryEntry = Omit<HistoryEntry, 'id' | 'ranAt'>

// A .sql file saved or opened while connected to a connection.
export interface QueryFileEntry {
  path: string
  // When it was last saved or opened, in ms since the epoch.
  usedAt: number
  // It's no longer there (moved, renamed or deleted).
  missing: boolean
}

// What Help > Send Feedback… sends besides the product and client (src/main/feedback.ts).
export interface FeedbackInput {
  message: string
  // Empty when the user gave none.
  email: string
}

// What goes with a message, shown to the user before they send it.
export interface FeedbackDetails {
  // The app's version.
  version: string
  // The system and its architecture, like "darwin-arm64".
  platform: string
}
