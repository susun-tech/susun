import type { AgentCall, AgentResult, AgentStatus } from './agent'
import type { ChangeOutcome, ChangeRequest, ChangeSource } from './change'
import type {
  AssistantTurn,
  ChatContext,
  ChatDelta,
  ChatKeys,
  ChatProvider,
  ChatTurn
} from './chat'
import type {
  AiAccessState,
  ColumnInfo,
  ConnectionConfig,
  FeedbackDetails,
  FeedbackInput,
  ForeignKeyInfo,
  HistoryEntry,
  NewHistoryEntry,
  QueryFileEntry,
  QueryResult,
  SavedConnection,
  SavedConnectionInput,
  Settings,
  SettingsSection,
  TableInfo,
  TableRef,
  UpdateState
} from './types'
import type { DdlPlan, TableDef } from './ddl'
import type { KeptLayout } from './keptTabs'
import type { ScriptPreview } from './previewScript'
import type { DbObject } from './objects'
import type { CsvDelimiter, CsvFile, CsvImport, ImportProgress, ImportResult } from './csv'
import type { ExportFormat, ExportProgress, ExportResult } from './export'
import type { Filter, Order, RowChange } from './sql'

// What preload exposes as `window.api`. Each method is an `ipcMain.handle` channel named
// `<group>:<method>`, so `api.db.query` is `db:query`. The exceptions are the `on...` methods of
// `AppApi`, which listen for messages the main process sends (see `AppEvents`).
export interface Api {
  db: DbApi
  connections: ConnectionsApi
  dialog: DialogApi
  files: FilesApi
  export: ExportApi
  import: ImportApi
  history: HistoryApi
  tabs: TabsApi
  settings: SettingsApi
  updates: UpdatesApi
  feedback: FeedbackApi
  usage: UsageApi
  agent: AgentApi
  chat: ChatApi
  app: AppApi
}

// A connection has its own session, which calls given the connection id run on, and can open more.
// A session is one database connection (on SQLite, one process), so the queries of different
// sessions run side by side, and each has its own transactions, temp tables and settings.
export interface DbApi {
  // Opens a connection and returns its id. Closing or reloading the window closes it. `savedId` is
  // the saved connection it is, if any, which marks it (and `accountId`, its account connected as)
  // as just used, and files the connection's query files and history under it (rather than under
  // its address).
  connect(config: ConnectionConfig, savedId?: string, accountId?: string): Promise<string>
  // Closes the connection and its sessions.
  disconnect(connectionId: string): Promise<void>
  // Moves a server connection and all its sessions to another login. The connection's own session
  // connects as it first, and if that fails this rejects and nothing changes. Then every other
  // session closes its connection (stopping a running query) and reconnects as the new login when
  // next used, as after a dropped connection: one that may have held state rejects its next call
  // once, saying so. `accountId` is the saved account it is, if any, to connect as next time.
  // Returns the sessions it moved: not the AI's where that logs in as an account of its own, whose
  // running query goes on.
  switchAccount(
    connectionId: string,
    login: { user: string; password: string },
    accountId?: string
  ): Promise<string[]>
  // Replaces the connection's own session's connection if it has been lost, which otherwise happens
  // when it is next used (`AppApi.onConnectionChanged` says when). Rejects if connecting fails.
  reconnect(connectionId: string): Promise<void>
  // Opens another session on the connection and returns its id. Each query tab has one. An
  // in-memory SQLite database exists only in the connection's own session, so for one this
  // returns the connection id. A `readOnly` session can't change the database (the AI's queries
  // run in one): it runs only statements that read, each in a read-only transaction. A server
  // connection must allow it (`aiAccess`), or this rejects; it logs in as the saved connection's
  // AI account if it has one, staying on it when the user's account switches. An in-memory SQLite
  // database has none, so this rejects.
  openSession(connectionId: string, readOnly?: boolean): Promise<string>
  // Whether AI apps may read the connection's database now, and as which account: what its saved
  // connection says (for a session already open, the account it did log in as, even if the saved
  // connection has changed since, unless that now says 'off'). SQLite is always 'own'.
  aiAccess(connectionId: string): Promise<AiAccessState>
  // Closes a session from `openSession`, stopping its running query. Does nothing for a connection
  // id or a session already closed.
  closeSession(sessionId: string): Promise<void>
  // Whether a session from `openSession` is still open: the main process closes an AI session
  // whose login a change to its saved connection's “AI access uses” has made wrong.
  hasSession(sessionId: string): Promise<boolean>
  listTables(connectionId: string): Promise<TableInfo[]>
  listColumns(connectionId: string, table: TableRef): Promise<ColumnInfo[]>
  // The columns of each table, in the order given (none for a table that isn't there), in one query.
  listColumnsOf(connectionId: string, tables: TableRef[]): Promise<ColumnInfo[][]>
  // Every foreign key in the database (on Postgres, in every schema but the system's).
  listForeignKeys(connectionId: string): Promise<ForeignKeyInfo[]>
  // The table's whole definition: columns, primary key, indexes and foreign keys.
  describeTable(connectionId: string, table: TableRef): Promise<TableDef>
  // Runs a plan from src/shared/ddl.ts (a table created or changed) on a session of its own: in
  // one transaction if it says so, rolled back whole if a statement fails; otherwise statement by
  // statement, stopping at the first that fails. Rejects saying which statement (from 1) failed.
  applyDdl(connectionId: string, plan: DdlPlan): Promise<void>
  // What a script's statements would do to the tables, found without keeping any of it: they run
  // in a transaction on a session of its own, the tables are read, and it is rolled back
  // (src/main/preview.ts). Rejects for a script that can't be tried that way (MySQL, which commits
  // table changes as they run; a script with a ROLLBACK or a COMMIT of its own).
  // `cancelPreview(id)` stops it, which rolls back too.
  // `fromAi`: an AI app's script, refused if AI access uses an account of its own or the script
  // reaches outside the database (`reachesOutside`).
  previewScript(
    id: string,
    connectionId: string,
    statements: string[],
    fromAi?: boolean
  ): Promise<ScriptPreview>
  cancelPreview(id: string): Promise<void>
  // The database's views, routines, triggers and events (src/shared/objects.ts). Like the table
  // reads, it takes a connection's id or a session's, whose login then decides what it sees.
  listObjects(connectionId: string): Promise<DbObject[]>
  // The script that edits one: run, it replaces the object with what the script says.
  objectSql(connectionId: string, object: DbObject): Promise<string>
  // `sessionId` is from `openSession`, or a connection id for the connection's own session. A
  // session that has lost its connection reconnects first, unless it may have held state (an open
  // transaction, a setting, a temporary table): then the first call rejects, saying what was lost,
  // and the next reconnects. A statement running when the connection went rejects, and isn't sent
  // again.
  query(sessionId: string, sql: string, params?: unknown[]): Promise<QueryResult>
  // Adds, changes and deletes rows in one transaction on a session of its own (so other tabs'
  // queries on the connection's own session can't run inside it). Each statement must touch
  // exactly one row; otherwise all of it is rolled back, and this rejects, naming the row.
  applyChanges(connectionId: string, changes: RowChange[]): Promise<void>
  // Stops the query running in the session, which then rejects. Does nothing if none is running or
  // the session is closed. On SQLite this reopens the database, which loses the session's state
  // (an open transaction, temp tables, attached databases, settings).
  cancel(sessionId: string): Promise<void>
}

// Saved connections. These are stored configs, not open connections: pass one's `config` to
// `db.connect` to open it.
export interface ConnectionsApi {
  // Sorted by name, with passwords decrypted.
  list(): Promise<SavedConnection[]>
  save(connection: SavedConnectionInput): Promise<SavedConnection>
  // Does nothing if no saved connection has that id.
  remove(id: string): Promise<void>
}

export interface DialogApi {
  // Asks the user to pick a SQLite database file. Resolves to its path, or null if cancelled.
  openSqliteFile(): Promise<string | null>
  // Asks the user to pick an SSH private key, or a certificate or key file for TLS. Resolves to
  // its path, or null if cancelled.
  openKeyFile(kind: 'ssh' | 'tls'): Promise<string | null>
  // Asks the user to confirm something that can't be undone, in a native dialog whose default
  // button is Cancel. Resolves to whether they chose `confirmLabel`.
  confirm(message: string, detail: string, confirmLabel: string): Promise<boolean>
  // Tells the user something failed, in a native dialog.
  showError(message: string, detail: string): Promise<void>
}

// A .sql file and its text.
export interface SqlFile {
  path: string
  sql: string
}

// Query tabs' .sql files. A window can only write to files the user picked in its Open or Save
// dialogs, or opened from a connection's list, so a page can't write wherever it likes. A file
// opened or saved while connected (given a `connectionId`) goes on that connection's list.
export interface FilesApi {
  // Asks the user for a .sql file to open. Resolves to it, or null if cancelled or reading failed
  // (the user is told why in a dialog).
  openSql(connectionId: string | null): Promise<SqlFile | null>
  // Reads a file on the connection's list. Resolves to null if reading failed (the user is told).
  readSql(connectionId: string, path: string): Promise<SqlFile | null>
  // Writes the SQL to `path` (a file this window opened or saved), or with no path first asks where
  // to save it, suggesting `name`. Resolves to the path written, or null if the user cancelled or
  // writing failed (the user is told why in a dialog).
  saveSql(
    sql: string,
    path: string | null,
    name: string,
    connectionId: string | null
  ): Promise<string | null>
  // The connection's files, most recently used first.
  list(connectionId: string): Promise<QueryFileEntry[]>
  // Takes a file off the connection's list (the file itself stays).
  forget(connectionId: string, path: string): Promise<void>
}

// Which of a table's rows to export: all of them, or those passing a filter, in an order.
export interface TableExport {
  table: TableRef
  filter?: Filter
  order?: Order[]
}

// Rows to a file, as CSV, JSON or SQL INSERTs (src/shared/export.ts). The user picks the file in
// a Save dialog each time; each resolves to null if they cancel there.
export interface ExportApi {
  // Writes rows the page already has (a query's result). `name` is the file name suggested.
  rows(
    format: ExportFormat,
    name: string,
    columns: string[],
    rows: unknown[][]
  ): Promise<ExportResult | null>
  // Reads the table's rows on a connection of its own, as the account connected as, and writes
  // them as they arrive, so the table can be any size. How far it is arrives as
  // `AppApi.onExportProgress` with this `id`, and `cancel(id)` stops it, which resolves this to
  // null and leaves no file. An in-memory SQLite database can only be read through its one
  // connection, so of one at most ROW_LIMIT rows are written (`truncated` says if there were more).
  table(
    id: string,
    connectionId: string,
    format: ExportFormat,
    what: TableExport
  ): Promise<ExportResult | null>
  cancel(id: string): Promise<void>
  // Shows a file this window exported in the system's file manager.
  reveal(path: string): Promise<void>
}

// A CSV file into a table (src/main/import.ts).
export interface ImportApi {
  // Asks the user for a CSV file and reads its start. Resolves to null if they cancel.
  pickCsv(): Promise<CsvFile | null>
  // Reads the start of a file this window picked again, split by another delimiter.
  previewCsv(path: string, delimiter: CsvDelimiter): Promise<CsvFile>
  // Inserts the file's records into the table, a batch at a time, all in one transaction on a
  // connection of its own, as the account connected as: if one row is refused, none are kept.
  // `path` must be a file this window picked. How far it is arrives as `AppApi.onImportProgress`
  // with this `id`, and `cancel(id)` stops it, which rolls it back and resolves this to null.
  table(
    id: string,
    connectionId: string,
    path: string,
    what: CsvImport
  ): Promise<ImportResult | null>
  cancel(id: string): Promise<void>
}

// Each connection's runs, kept between launches (the last 1,000).
export interface HistoryApi {
  // Newest first.
  list(connectionId: string): Promise<HistoryEntry[]>
  add(connectionId: string, entry: NewHistoryEntry): Promise<void>
  clear(connectionId: string): Promise<void>
}

// The tabs a window has open on a connection, kept until it is next connected to (src/main/kept.ts)
// while the `keepTabs` setting is on.
export interface TabsApi {
  // Those left open when it was last connected to, for this window to have; null if there are none.
  // The query files they are on are read again, and this window may save to them. Tabs another
  // window has open on the connection are that window's, and aren't among them.
  take(connectionId: string): Promise<KeptLayout | null>
  // Keeps the tabs as they are now; null when none is open. Resolves to whether they will come
  // back: not when the setting is off or the connection is closed, or was saved and is deleted.
  keep(connectionId: string, layout: KeptLayout | null): Promise<boolean>
}

export interface SettingsApi {
  get(): Promise<Settings>
  // Changes some settings and tells every window (`AppApi.onSettingsChanged`).
  set(changes: Partial<Settings>): Promise<Settings>
}

// The app's updater. Its state reaches every window through `AppApi.onUpdateChanged`.
export interface UpdatesApi {
  status(): Promise<UpdateState>
  // Checks now, whether or not automatic checks are on. Resolves once the check has finished.
  check(): Promise<UpdateState>
  // Downloads the version found. Resolves once it has started; the state follows its progress.
  download(): Promise<void>
  // Quits to install the downloaded update and starts the new version. Each window with unsaved
  // work asks first, as when quitting; cancelling there keeps the app open.
  install(): Promise<void>
  // Hides the offer or the badge until the next launch. A downloaded update still installs at quit,
  // unless the user has turned that off.
  later(): Promise<void>
}

// Help > Send Feedback…, which posts to the website (src/main/feedback.ts).
export interface FeedbackApi {
  // What is sent with a message.
  details(): Promise<FeedbackDetails>
  // Sends it. Rejects, saying why, if it is invalid, the site can't be reached or it was refused.
  send(input: FeedbackInput): Promise<void>
}

// Anonymous usage reports (src/main/usage.ts). Whether they are sent is the `usageReports` setting.
export interface UsageApi {
  // Whether this copy can report at all: an installed one can, one run from the source code can't.
  available(): Promise<boolean>
}

// The chat panel's side in the main process (src/main/chat): the API keys and the requests to
// the model. The provider and model are settings.
export interface ChatApi {
  // Which providers have a key saved. A change reaches every window (`AppApi.onChatKeysChanged`).
  keys(): Promise<ChatKeys>
  // Saves the provider's key, encrypted, or forgets it (null or empty).
  setKey(provider: ChatProvider, key: string | null): Promise<ChatKeys>
  // The ids of the models the provider offers this key.
  models(provider: ChatProvider): Promise<string[]>
  // Sends the conversation to the chosen provider's model and returns its next turn. Its text
  // also arrives as it is written (`AppApi.onChatDelta`, with this `id`).
  send(id: string, turns: ChatTurn[], context: ChatContext): Promise<AssistantTurn>
  // Stops a request under way, which then rejects.
  cancel(id: string): Promise<void>
}

// AI access: the MCP server AI apps connect to (src/main/agent). It is on while the `aiAccess`
// setting is; its state reaches every window through `AppApi.onAgentChanged`.
export interface AgentApi {
  status(): Promise<AgentStatus>
  // Replaces the token, so an AI app set up with the old one can no longer connect.
  newToken(): Promise<AgentStatus>
  // This page's answer to a tool call it was sent (`AppApi.onAgentCall`).
  reply(id: string, result: AgentResult): Promise<void>
  // For the run_change tool: asks the user, in a window of its own, whether a statement an AI
  // wants to run may run on the connection, and runs it if they press Run (@shared/change). The
  // main process shows the window, takes the answer only from it, and runs the text it showed.
  // `callId` and `from` are the tool call's; `unsaved` names tables with unsaved changes, to
  // mention. Rejects if it can't be asked about at all, saying why for the model.
  askChange(
    callId: string,
    from: ChangeSource,
    connectionId: string,
    sql: string,
    unsaved: string[]
  ): Promise<ChangeOutcome>
  // Withdraws the question the chat panel's model is waiting on, if there is one.
  withdrawChange(): Promise<void>
  // For the window that asks, and refused to any other: what it asks about, and the user's
  // answer. Allowing it resolves once the statement has ended, to the error if it failed.
  // `stopAsking` refuses this one and every later one until the connection is next opened.
  change(): Promise<ChangeRequest>
  answerChange(run: boolean, stopAsking?: boolean): Promise<string | null>
  // Stops the statement while it runs.
  stopChange(): Promise<void>
}

// Why tabs with unsaved changes are about to close.
export type CloseReason = 'close-tab' | 'disconnect' | 'switch' | 'close-window'

// The answer to the save prompt. When the user has turned the prompt off, it is 'discard'.
// What a window has unsaved: changes to a table's rows or structure, and SQL in query tabs.
export interface Unsaved {
  tables: boolean
  queries: boolean
}

export type SaveChoice = 'save' | 'discard' | 'cancel'

// What the app menu (or the main process) asks the focused window's page to do.
export type AppCommand =
  | 'new-query'
  | 'open'
  | 'save'
  | 'save-as'
  | 'close-tab'
  // Edit > Reformat SQL: the focused query tab lays out its selection, or all of its SQL.
  | 'reformat'
  // View > Command Palette…: the workspace opens it.
  | 'palette'
  // The window is closing (its close button, Close Window, or quitting): the page settles its
  // unsaved tabs, then calls `closeWindow`, or `cancelClose` if the user cancels.
  | 'close-window'

// That a connection's own session has lost its connection (the server closed it or the network
// dropped it), or has a new one.
export interface ConnectionChange {
  connectionId: string
  lost: boolean
}

// Messages the main process sends a window's page, by channel.
export interface AppEvents {
  'app:command': AppCommand
  'app:settingsChanged': Settings
  // The Settings window is to show this section.
  'app:settingsSection': SettingsSection
  'app:connectionChanged': ConnectionChange
  'app:updateChanged': UpdateState
  'app:agentChanged': AgentStatus
  // A tool call from an AI app for this window's page to carry out and answer.
  'app:agentCall': AgentCall
  'app:chatDelta': ChatDelta
  'app:chatKeysChanged': ChatKeys
  'app:exportProgress': ExportProgress
  'app:importProgress': ImportProgress
}

export interface AppApi {
  // Asks whether to save the tabs with these titles before they close, in a native dialog
  // with Save, Don't Save and Cancel. With `sqlOnly` (they are all query tabs) it has a "Don't ask
  // again" checkbox, which turns the setting off; changes to a table are always asked about.
  confirmSave(titles: string[], reason: CloseReason, sqlOnly: boolean): Promise<SaveChoice>
  // Tells the app what the window has unsaved, whenever that changes: Windows shutting down wants to
  // know at once whether it may (src/main/windows.ts).
  setUnsaved(unsaved: Unsaved): Promise<void>
  // Closes this window without asking again, and carries on quitting if quitting is what closed it.
  closeWindow(): Promise<void>
  // The user cancelled closing this window: stops a quit that was waiting on it.
  cancelClose(): Promise<void>
  // Listen for messages from the main process; each returns a function that stops listening.
  onCommand(listener: (command: AppCommand) => void): () => void
  onSettingsChanged(listener: (settings: Settings) => void): () => void
  onSettingsSection(listener: (section: SettingsSection) => void): () => void
  onConnectionChanged(listener: (change: ConnectionChange) => void): () => void
  onUpdateChanged(listener: (state: UpdateState) => void): () => void
  onAgentChanged(listener: (status: AgentStatus) => void): () => void
  onAgentCall(listener: (call: AgentCall) => void): () => void
  onChatDelta(listener: (delta: ChatDelta) => void): () => void
  onChatKeysChanged(listener: (keys: ChatKeys) => void): () => void
  onExportProgress(listener: (progress: ExportProgress) => void): () => void
  onImportProgress(listener: (progress: ImportProgress) => void): () => void
  // Opens the Settings window, as the app menu's Settings… does, on `section` if given.
  openSettings(section?: SettingsSection): Promise<void>
}

// How a handler's outcome crosses IPC. An error thrown in a handler would reach the renderer
// prefixed with "Error invoking remote method 'db:query': Error: ", so handlers return this
// instead and preload throws `message` as a plain Error.
export type IpcResult<T> = { ok: true; value: T } | { ok: false; message: string }
