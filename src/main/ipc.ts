import { randomUUID } from 'crypto'
import { stat } from 'fs/promises'
import { basename, join } from 'path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  shell,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
  type WebContents
} from 'electron'
import type {
  AgentApi,
  ChatApi,
  AppApi,
  AppEvents,
  ConnectionsApi,
  DbApi,
  DialogApi,
  ExportApi,
  FeedbackApi,
  ImportApi,
  UsageApi,
  FilesApi,
  HistoryApi,
  IpcResult,
  SaveChoice,
  SettingsApi,
  SqlFile,
  TabsApi,
  Unsaved,
  UpdatesApi
} from '@shared/api'
import {
  exportWriter,
  type ExportFormat,
  type ExportProgress,
  type ExportResult
} from '@shared/export'
import type { CsvFile, ImportProgress } from '@shared/csv'
import { changeSummary, connectionAddress, planChange } from '@shared/change'
import { keptFiles, withFiles } from '@shared/keptTabs'
import { editScript } from '@shared/objects'
import { AI_PREVIEW_REFUSAL, OUTSIDE_REFUSAL, reachesOutside } from '@shared/outside'
import { planPreview } from '@shared/previewScript'
import { beginSql, selectAllSql } from '@shared/sql'
import {
  isSettingsSection,
  type AiAccessState,
  type ConnectionConfig,
  type DbType,
  type FeedbackDetails,
  type QueryResult,
  type TableRef
} from '@shared/types'
import { applyChanges } from './applyChanges'
import { Changes, type ChangeJob } from './agent/changes'
import { agentReply, agentStatus, isWaiting, onCallGone, resetAgentToken } from './agent/server'
import { cancelChat, chatKeys, chatModels, saveChatKey, sendChat } from './chat'
import {
  aiAccessOf,
  isSaved,
  listConnections,
  markUsed,
  removeConnection,
  saveConnection
} from './connections'
import { ReconnectingClient, createClient, createReadOnlyClient, type DbClient } from './db'
import { describeTable } from './db/describe'
import { listObjects, objectCreateSql } from './db/objects'
import {
  canSee,
  canSeeObject,
  postgresVisible,
  visibleKeys,
  visibleTables,
  type Visible
} from './db/aiVisible'
import { errorMessage } from './db/errors'
import { runChange } from './db/runChange'
import { rowsSource, writeExport } from './export'
import { previewScript, type PreviewJob } from './preview'
import { sendFeedback } from './feedback'
import { ImportCancelled, importCsv, previewCsv, readCsvFile } from './import'
import { keepTabs, takeTabs } from './kept'
import {
  addHistory,
  clearHistory,
  connectionKey,
  forgetFile,
  hasFile,
  listFiles,
  listHistory,
  rememberFile
} from './library'
import { getSettings, setSettings, onSettingsChanged } from './settings'
import { readSqlFile, writeSqlFile } from './sqlFile'
import { usageAvailable } from './usageReports'
import {
  cancelInstall,
  checkForUpdates,
  dismissUpdate,
  downloadUpdate,
  installUpdate,
  updateState
} from './updates'
import {
  allowClose,
  cancelClose,
  closingToQuit,
  openChangeWindow,
  openSettingsWindow
} from './windows'

// The main-process side of an API group in @shared/api: the same methods, each also given the
// invoking event.
type Handlers<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (event: IpcMainInvokeEvent, ...args: A) => R
    : never
}

// An open connection: the config it was opened with, its own session's client (which the sidebar
// and table tabs use) and the ids of the sessions opened on it, which query tabs use.
interface OpenConnection {
  // Its login changes with `switchAccount`.
  config: ConnectionConfig
  // The saved connection it is, if any.
  savedId?: string
  // What its query files, history and tabs are filed under (library.ts).
  key: string
  // Its window's set of kept tabs, once it has one (kept.ts).
  keptId?: string
  // They are kept as they last were.
  tabsKept?: boolean
  client: ReconnectingClient
  owner: WebContents
  sessions: Set<string>
}

interface OpenSession {
  client: ReconnectingClient
  connectionId: string
  // It can't change the database (`DbApi.openSession`).
  readOnly: boolean
  // The user name it logs in as when that is the connection's AI account, which a switch of the
  // user's account leaves be. Undefined when it logs in as the connection's own account.
  pinnedUser?: string
}

// Whether AI apps may read an open connection's database, and the login their queries use. A
// SQLite file has no accounts and is opened read-only for them, so it is always allowed; a server
// connection says in its saved connection, and one not saved has nowhere to. `writes` is whether
// an AI may ask to make changes, which a SQLite file's saved connection must say too.
async function savedAiAccess(open: OpenConnection): Promise<{
  mode: AiAccessState['mode']
  login?: { user: string; password: string }
  writes: boolean
  name?: string
}> {
  const saved = open.savedId ? await aiAccessOf(open.savedId) : undefined
  if (open.config.type === 'sqlite') {
    return { mode: 'own', writes: saved?.writes ?? false, name: saved?.name }
  }
  return saved ?? { mode: 'unsaved', writes: false }
}

const openConnections = new Map<string, OpenConnection>()
const openSessions = new Map<string, OpenSession>()
const watchedOwners = new WeakSet<WebContents>()

// Whether the connection's tabs may be kept: not once it is deleted, from another window's connect
// screen, since nothing would connect to it again.
function mayKeepTabs(open: OpenConnection): boolean {
  return getSettings().keepTabs && !(open.savedId && !isSaved(open.savedId))
}

const unsaved = new WeakMap<WebContents, Unsaved>()

// Whether a window would lose work that the user is to be asked about, if the app ended now.
export function wouldLoseWork(contents: WebContents): boolean {
  const { tables, queries } = unsaved.get(contents) ?? { tables: false, queries: false }
  // What a page that crashed had unsaved is gone already.
  if (contents.isCrashed() || !getSettings().askToSaveQueries) return false
  if (tables || !queries) return tables
  const open = [...openConnections.values()].find((o) => o.owner === contents)
  return !(open?.tabsKept && mayKeepTabs(open))
}

// An in-memory SQLite database exists only in one connection.
function isInMemory(config: ConnectionConfig): boolean {
  return config.type === 'sqlite' && config.file === ':memory:'
}

// A client for a session, which replaces its connection if it is lost.
function sessionClient(
  config: ConnectionConfig,
  onChange?: (lost: boolean) => void,
  readOnly = false
): ReconnectingClient {
  return new ReconnectingClient(() => clientFor(config, readOnly), {
    inMemory: isInMemory(config),
    onChange
  })
}

function clientFor(config: ConnectionConfig, readOnly: boolean): DbClient {
  return readOnly ? createReadOnlyClient(config) : createClient(config)
}

// The client of a session, or of a connection's own session.
function findClient(id: string): ReconnectingClient | undefined {
  return openSessions.get(id)?.client ?? openConnections.get(id)?.client
}

// The library key of an open connection.
function keyOf(connectionId: string): string {
  const open = openConnections.get(connectionId)
  if (!open) throw new Error('Connection is closed')
  return open.key
}

// The client of a session, or of a connection's own session, with its database's type.
function clientAndType(id: string): { client: ReconnectingClient; type: DbType } {
  const session = openSessions.get(id)
  const open = openConnections.get(session?.connectionId ?? id)
  if (!open) throw new Error('Connection is closed')
  return { client: session?.client ?? open.client, type: open.config.type }
}

// For an AI app's session (read-only) on PostgreSQL, what its account can use, which its schema
// reads then show no more than (db/aiVisible.ts); undefined for any other session, whose lists are
// as the database gives them.
async function aiVisible(id: string): Promise<Visible | undefined> {
  const session = openSessions.get(id)
  if (!session?.readOnly) return undefined
  if (openConnections.get(session.connectionId)?.config.type !== 'postgres') return undefined
  return postgresVisible(session.client)
}

const unseen = (table: TableRef): Error =>
  new Error(
    `There is no table or view named ${table.schema ? `${table.schema}.` : ''}${table.name}.`
  )

function client(id: string): ReconnectingClient {
  const client = findClient(id)
  if (!client) throw new Error('Connection is closed')
  return client
}

function closeSession(sessionId: string): Promise<void> {
  const session = openSessions.get(sessionId)
  if (!session) return Promise.resolve()
  openSessions.delete(sessionId)
  openConnections.get(session.connectionId)?.sessions.delete(sessionId)
  return session.client.disconnect()
}

// After a saved connection is saved: closes the AI's sessions (read-only) of its open connections
// that log in otherwise than its “AI access uses” now says, or that it no longer allows, so no AI
// tool keeps reading as an account the user has since taken away, and `aiAccess` reports only
// what the setting says. The AI's next read opens a session as the setting says.
async function closeOutdatedAiSessions(savedId: string): Promise<void> {
  // Which to close, all found first, so a failure below can't leave any open.
  const outdated: string[] = []
  for (const open of openConnections.values()) {
    if (open.savedId !== savedId) continue
    // If the setting can't be read, none of its AI sessions can be trusted to match it.
    const access = await savedAiAccess(open).catch(() => undefined)
    const allowed = access && access.mode !== 'off' && access.mode !== 'unsaved'
    for (const sessionId of open.sessions) {
      const session = openSessions.get(sessionId)
      if (!session?.readOnly) continue
      if (!allowed || session.pinnedUser !== access.login?.user) outdated.push(sessionId)
    }
  }
  // closeSession takes a session out of use before it disconnects, so even one whose disconnect
  // fails can't be used again; a failure is logged, and the save still succeeds.
  const results = await Promise.allSettled(outdated.map((id) => closeSession(id)))
  for (const result of results) {
    if (result.status === 'rejected') console.error('closing an AI session failed:', result.reason)
  }
}

// Closes the connection's sessions along with it, all at once.
async function close(connectionId: string): Promise<void> {
  const open = openConnections.get(connectionId)
  if (!open) return
  openConnections.delete(connectionId)
  changes.connectionClosed(connectionId)
  const results = await Promise.allSettled([
    open.client.disconnect(),
    ...[...open.sessions].map(closeSession)
  ])
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed) throw failed.reason
}

// A window that closes or reloads loses its connection ids, so close its connections with it.
function watchOwner(owner: WebContents): void {
  if (watchedOwners.has(owner)) return
  watchedOwners.add(owner)
  const closeAll = (): void => {
    unsaved.delete(owner)
    for (const [id, open] of openConnections) {
      if (open.owner !== owner) continue
      close(id).catch((err) => console.error('disconnect failed:', err.message))
    }
  }
  owner.on('destroyed', closeAll)
  owner.on('did-navigate', closeAll)
}

// The script previews under way (`previewScript`), by the id the page gave each.
const previewJobs = new Map<string, PreviewJob & { cancel: () => Promise<void> }>()

const db: Handlers<DbApi> = {
  async connect(event, config, savedId, accountId) {
    const id = randomUUID()
    const owner = event.sender
    const client = sessionClient(config, (lost) => {
      const channel: keyof AppEvents = 'app:connectionChanged'
      if (!owner.isDestroyed()) owner.send(channel, { connectionId: id, lost })
    })
    await client.connect()
    const key = connectionKey(config, savedId)
    openConnections.set(id, { config, savedId, key, client, owner, sessions: new Set() })
    if (savedId) markUsed(savedId, accountId)
    watchOwner(owner)
    return id
  },
  disconnect: (_event, connectionId) => close(connectionId),
  async switchAccount(_event, connectionId, { user, password }, accountId) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    if (open.config.type === 'sqlite') throw new Error('A SQLite database has no accounts')
    changes.withdrawFrom(connectionId)
    const config: ConnectionConfig = { ...open.config, user, password }
    await open.client.switchNow(() => createClient(config))
    open.config = config
    open.key = connectionKey(config, open.savedId)
    const name = user ? `“${user}”` : 'the new account'
    const moved: string[] = []
    for (const sessionId of open.sessions) {
      const session = openSessions.get(sessionId)
      if (session && session.pinnedUser === undefined) {
        session.client.switchLater(() => clientFor(config, session.readOnly), name)
        moved.push(sessionId)
      }
    }
    if (open.savedId) markUsed(open.savedId, accountId)
    return moved
  },
  async reconnect(_event, connectionId) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    await open.client.reconnect()
  },
  async openSession(_event, connectionId, readOnly = false) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    // A second connection to ':memory:' would be a new, empty database.
    if (isInMemory(open.config)) {
      if (readOnly) throw new Error('An in-memory database has no read-only session.')
      return connectionId
    }
    // A read-only session is the AI's: a server connection must allow it, and it logs in as the
    // account kept for that, if one is.
    const access = readOnly ? await savedAiAccess(open) : undefined
    if (access?.mode === 'unsaved') {
      throw new Error(
        'AI access needs a saved connection. Ask the user to save this connection in Susun and choose an account under “AI access uses”.'
      )
    }
    if (access?.mode === 'off') {
      throw new Error(
        'AI access is not allowed on this connection. The user can allow it in Susun: Edit connection, then “AI access uses”.'
      )
    }
    const login = access?.login
    const pinned = login !== undefined
    const config = login ? { ...open.config, ...login } : open.config
    const client = sessionClient(config, undefined, readOnly)
    await client.connect()
    // Disconnected (or the window closed) while this was connecting.
    if (openConnections.get(connectionId) !== open) {
      await client.disconnect()
      throw new Error('Connection is closed')
    }
    // The AI's “AI access uses” changed while this was connecting (saved from another window):
    // `closeOutdatedAiSessions` ran before this was listed, so it checks again itself.
    if (readOnly) {
      const now = await savedAiAccess(open).catch(() => undefined)
      const stillAllowed = now !== undefined && now.mode !== 'off' && now.mode !== 'unsaved'
      if (!stillAllowed || now.login?.user !== login?.user) {
        await client.disconnect()
        throw new Error('AI access changed while this was connecting. Try again.')
      }
    }
    // Switched account while this was connecting, so this is the old account's connection.
    if (!pinned && open.config !== config) {
      await client.switchNow(() => clientFor(open.config, readOnly))
    }
    const id = randomUUID()
    openSessions.set(id, { client, connectionId, readOnly, pinnedUser: login?.user })
    open.sessions.add(id)
    return id
  },
  async aiAccess(_event, connectionId) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    const { mode, login, writes } = await savedAiAccess(open)
    // Not allowed now, whatever a session opened earlier logged in as.
    if (mode === 'off' || mode === 'unsaved') return { mode, writes: false }
    // What an open read-only session really logged in as, which a later change to the saved
    // connection doesn't alter; with none open, what the next one will.
    for (const sessionId of open.sessions) {
      const session = openSessions.get(sessionId)
      if (session?.readOnly) {
        return session.pinnedUser === undefined
          ? { mode: 'own', writes }
          : { mode: 'account', user: session.pinnedUser, writes }
      }
    }
    return login ? { mode, user: login.user, writes } : { mode, writes }
  },
  closeSession: (_event, sessionId) => closeSession(sessionId),
  hasSession: async (_event, sessionId) => openSessions.has(sessionId),
  async applyChanges(_event, connectionId, changes) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    // An in-memory SQLite database exists only in the connection's own session.
    const shared = isInMemory(open.config)
    const client = shared ? open.client : createClient(open.config)
    if (!shared) await client.connect()
    try {
      await applyChanges(client, open.config.type, changes)
    } finally {
      if (!shared) await client.disconnect().catch(() => {})
    }
  },
  async listTables(_event, id) {
    const [tables, visible] = await Promise.all([client(id).listTables(), aiVisible(id)])
    return visible ? visibleTables(tables, visible) : tables
  },
  async listColumns(_event, id, table) {
    const visible = await aiVisible(id)
    if (visible && !canSee(table, visible)) throw unseen(table)
    return client(id).listColumns(table)
  },
  async listColumnsOf(_event, id, tables) {
    const visible = await aiVisible(id)
    const columns = await client(id).listColumnsOf(tables)
    return visible ? columns.map((c, i) => (canSee(tables[i], visible) ? c : [])) : columns
  },
  async listForeignKeys(_event, id) {
    const [keys, visible] = await Promise.all([client(id).listForeignKeys(), aiVisible(id)])
    return visible ? visibleKeys(keys, visible) : keys
  },
  async describeTable(_event, connectionId, table) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    return describeTable(open.client, open.config.type, table)
  },
  async previewScript(_event, id, connectionId, statements, fromAi) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    if (isInMemory(open.config)) {
      // Its one session is the user's, where a rollback could undo their own open transaction.
      throw new Error(
        'An in-memory database has only the one session, so a script can’t be tried apart from it.'
      )
    }
    // Before connecting: a script that can't be previewed is refused here.
    planPreview(open.config.type, statements)
    if (fromAi) {
      // An AI app's preview: only when its queries log in as the user does (see preview_script in
      // the page's actions.ts), and never a script that reaches outside the database.
      if ((await savedAiAccess(open)).mode !== 'own') throw new Error(AI_PREVIEW_REFUSAL)
      if (statements.some((s) => reachesOutside(s, open.config.type))) {
        throw new Error(OUTSIDE_REFUSAL)
      }
    }
    const client = createClient(open.config)
    const job = { cancelled: false, cancel: () => client.cancel() }
    previewJobs.set(id, job)
    try {
      await client.connect()
      return await previewScript(client, open.config.type, statements, job)
    } finally {
      previewJobs.delete(id)
      await client.disconnect().catch(() => {})
    }
  },
  async cancelPreview(_event, id) {
    const job = previewJobs.get(id)
    if (!job) return
    job.cancelled = true
    await job.cancel().catch(() => {})
  },
  async listObjects(_event, id) {
    const { client, type } = clientAndType(id)
    const [objects, visible] = await Promise.all([listObjects(client, type), aiVisible(id)])
    return visible ? objects.filter((o) => canSeeObject(o, visible)) : objects
  },
  async objectSql(_event, id, object) {
    const { client, type } = clientAndType(id)
    const visible = await aiVisible(id)
    if (visible && !canSeeObject(object, visible)) {
      throw new Error(`There is no ${object.kind} named ${object.name}.`)
    }
    return editScript(type, object, await objectCreateSql(client, type, object))
  },
  async applyDdl(_event, connectionId, plan) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    // An in-memory SQLite database exists only in the connection's own session.
    const shared = isInMemory(open.config)
    const client = shared ? open.client : createClient(open.config)
    if (!shared) await client.connect()
    let begun = false
    // SQLite's foreign key checks, put back as they were afterwards.
    let keysWere: unknown
    try {
      if (plan.foreignKeysOff) {
        keysWere = (await client.query('pragma foreign_keys')).rows[0]?.[0]
        await client.query('pragma foreign_keys = off')
      }
      if (plan.transaction) {
        await client.query(beginSql(open.config.type))
        begun = true
      }
      for (const [i, sql] of plan.statements.entries()) {
        await client.query(sql).catch((err: Error) => {
          throw new Error(`Statement ${i + 1} failed: ${errorMessage(err)}`)
        })
      }
      if (plan.checkForeignKeys) {
        const { rows } = await client.query('select * from pragma_foreign_key_check(?, ?)', [
          plan.checkForeignKeys.name,
          plan.checkForeignKeys.schema ?? 'main'
        ])
        if (rows.length) {
          throw new Error(
            `${rows.length.toLocaleString()} ${rows.length === 1 ? 'row refers' : 'rows refer'} to a row that isn’t there, which the table’s foreign keys don’t allow.`
          )
        }
      }
      if (begun) await client.query('commit')
    } catch (err) {
      if (begun) await client.query('rollback').catch(() => {})
      throw err
    } finally {
      if (plan.foreignKeysOff && Number(keysWere) === 1) {
        await client.query('pragma foreign_keys = on').catch(() => {})
      }
      if (!shared) await client.disconnect().catch(() => {})
    }
  },
  query: (_event, sessionId, sql, params) => client(sessionId).query(sql, params),
  cancel: async (_event, sessionId) => {
    await findClient(sessionId)?.cancel()
  }
}

const connections: Handlers<ConnectionsApi> = {
  list: () => listConnections(),
  async save(_event, connection) {
    const saved = await saveConnection(connection)
    await closeOutdatedAiSessions(saved.id)
    return saved
  },
  remove: (_event, id) => removeConnection(id)
}

const SQLITE_FILE_DIALOG: OpenDialogOptions = {
  title: 'Open SQLite database',
  properties: ['openFile'],
  filters: [
    { name: 'SQLite databases', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
    { name: 'All files', extensions: ['*'] }
  ]
}

const dialogs: Handlers<DialogApi> = {
  async confirm(event, message, detail, confirmLabel) {
    // macOS lays the buttons out right to left, so the action is on the right there.
    const buttons = [confirmLabel, 'Cancel']
    const { response } = await messageBox(event, {
      type: 'warning',
      message,
      detail,
      buttons,
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    return response === 0
  },
  async showError(event, message, detail) {
    await messageBox(event, { type: 'error', message, detail })
  },
  async openKeyFile(event, kind) {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = {
      title: kind === 'ssh' ? 'Choose SSH private key' : 'Choose certificate or key file',
      // OpenSSH keeps keys in a hidden folder.
      properties: ['openFile', 'showHiddenFiles'],
      defaultPath: kind === 'ssh' ? join(app.getPath('home'), '.ssh') : undefined,
      filters:
        kind === 'tls'
          ? [
              { name: 'PEM files', extensions: ['pem', 'crt', 'cer', 'key'] },
              { name: 'All files', extensions: ['*'] }
            ]
          : undefined
    }
    const { canceled, filePaths } = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return canceled ? null : (filePaths[0] ?? null)
  },
  async openSqliteFile(event) {
    const window = BrowserWindow.fromWebContents(event.sender)
    const { canceled, filePaths } = window
      ? await dialog.showOpenDialog(window, SQLITE_FILE_DIALOG)
      : await dialog.showOpenDialog(SQLITE_FILE_DIALOG)
    return canceled ? null : (filePaths[0] ?? null)
  }
}

// A dialog attached to the window that asked for it (a sheet on macOS), if it still exists.
function messageBox(
  event: IpcMainInvokeEvent,
  options: MessageBoxOptions
): ReturnType<typeof dialog.showMessageBox> {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
}

// The .sql files each window's user picked in an Open or Save dialog: the only ones
// `files.saveSql` writes without asking.
const pickedFiles = new WeakMap<WebContents, Set<string>>()

function pick(contents: WebContents, path: string): void {
  const picked = pickedFiles.get(contents) ?? new Set()
  picked.add(path)
  pickedFiles.set(contents, picked)
}

const SQL_FILTERS = [
  { name: 'SQL', extensions: ['sql'] },
  { name: 'All files', extensions: ['*'] }
]

// Reads a .sql file for a query tab, letting the window save to it and putting it on the
// connection's list. Resolves to null, having told the user why, if that fails.
async function readQueryFile(
  event: IpcMainInvokeEvent,
  path: string,
  connectionId: string | null
): Promise<SqlFile | null> {
  try {
    const sql = await readSqlFile(path)
    pick(event.sender, path)
    if (connectionId) rememberFile(keyOf(connectionId), path)
    return { path, sql }
  } catch (err) {
    await messageBox(event, {
      type: 'error',
      message: `Couldn’t open “${basename(path)}”`,
      detail: errorMessage(err)
    })
    return null
  }
}

const files: Handlers<FilesApi> = {
  async openSql(event, connectionId) {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = {
      title: 'Open query',
      properties: ['openFile'],
      filters: SQL_FILTERS
    }
    const { canceled, filePaths } = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    const path = filePaths[0]
    if (canceled || !path) return null
    return readQueryFile(event, path, connectionId)
  },

  async readSql(event, connectionId, path) {
    if (!hasFile(keyOf(connectionId), path))
      throw new Error('That file isn’t on this connection’s list')
    return readQueryFile(event, path, connectionId)
  },

  async saveSql(event, sql, path, name, connectionId) {
    if (path && !pickedFiles.get(event.sender)?.has(path)) {
      throw new Error('That file wasn’t opened or saved in this window')
    }
    let target = path
    if (!target) {
      const window = BrowserWindow.fromWebContents(event.sender)
      const options: SaveDialogOptions = {
        title: 'Save query',
        defaultPath: name,
        filters: SQL_FILTERS
      }
      const { canceled, filePath } = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options)
      if (canceled || !filePath) return null
      target = filePath
    }
    try {
      await writeSqlFile(target, sql)
    } catch (err) {
      await messageBox(event, {
        type: 'error',
        message: `Couldn’t save “${basename(target)}”`,
        detail: errorMessage(err)
      })
      return null
    }
    pick(event.sender, target)
    if (connectionId) rememberFile(keyOf(connectionId), target)
    return target
  },

  list: (_event, connectionId) => listFiles(keyOf(connectionId)),
  forget: async (_event, connectionId, path) => forgetFile(keyOf(connectionId), path)
}

const history: Handlers<HistoryApi> = {
  list: async (_event, connectionId) => listHistory(keyOf(connectionId)),
  add: async (_event, connectionId, entry) => addHistory(keyOf(connectionId), entry),
  clear: async (_event, connectionId) => clearHistory(keyOf(connectionId))
}

// How long to wait for a query file as its tab comes back: a file on a network drive that is gone
// may never answer, and connecting waits for this.
const FILE_WAIT_MS = 3000

// A query file's text, letting the window save to it, or null if it can't be read.
async function readKeptFile(event: IpcMainInvokeEvent, path: string): Promise<string | null> {
  const late = new Promise<null>((resolve) => setTimeout(resolve, FILE_WAIT_MS, null))
  const text = await Promise.race([readSqlFile(path).catch(() => null), late])
  if (text !== null) pick(event.sender, path)
  return text
}

const tabs: Handlers<TabsApi> = {
  async take(event, connectionId) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    if (!getSettings().keepTabs) return null
    const held = new Set([...openConnections.values()].flatMap((o) => o.keptId ?? []))
    const { id, layout } = takeTabs(open.key, connectionKey(open.config), held)
    open.keptId = id
    return layout && withFiles(layout, (path) => readKeptFile(event, path))
  },
  async keep(event, connectionId, layout) {
    const open = openConnections.get(connectionId)
    if (!open) return false
    open.tabsKept = false
    if (!mayKeepTabs(open)) return false
    // Taking the tabs back lets a window write to their files, so only those it may already.
    const picked = pickedFiles.get(event.sender)
    if (layout && !keptFiles(layout).every((path) => picked?.has(path))) {
      throw new Error('That file wasn’t opened or saved in this window')
    }
    open.keptId ??= randomUUID()
    keepTabs(open.key, open.keptId, layout)
    open.tabsKept = true
    return true
  }
}

const settings: Handlers<SettingsApi> = {
  get: async () => getSettings(),
  set: async (_event, changes) => setSettings(changes)
}

const updates: Handlers<UpdatesApi> = {
  status: async () => updateState(),
  check: async () => checkForUpdates(),
  download: async () => downloadUpdate(),
  install: async () => installUpdate(),
  later: async () => dismissUpdate()
}

function feedbackDetails(): FeedbackDetails {
  return { version: app.getVersion(), platform: `${process.platform}-${process.arch}` }
}

const feedback: Handlers<FeedbackApi> = {
  details: async () => feedbackDetails(),
  // Chromium's network stack, so the system's proxy settings apply.
  send: (_event, input) =>
    sendFeedback((url, init) => net.fetch(url, init), input, feedbackDetails())
}

const usage: Handlers<UsageApi> = {
  available: async () => usageAvailable()
}

// The changes an AI has asked to make, each with the window that asks the user about it.
const changes = new Changes<WebContents>((_request, asker) => {
  const parent = BrowserWindow.fromWebContents(asker)
  if (!parent) throw new Error('Connection is closed')
  const window = openChangeWindow(parent)
  return {
    page: window.webContents,
    close: () => {
      if (!window.isDestroyed()) window.close()
    },
    onClosed: (listener) => window.on('closed', listener)
  }
})
onCallGone((callId) => changes.withdraw(callId))

const NO_CHANGES =
  'Asking for changes isn’t turned on for this connection. Put the SQL in a tab with open_query for the user to read and run. They can turn it on in Susun: Edit connection, then “AI may ask to make changes”.'
const NO_CHANGES_UNSAVED =
  'An AI may ask for changes only on a saved connection that allows it. Put the SQL in a tab with open_query for the user to read and run. To allow it, they save this connection in Susun and turn on “AI may ask to make changes”.'

// The account an AI's change on this connection runs as, if one may be asked for now: the one its
// queries log in as, never the user's in place of an account of its own (their decision of
// 20 Dec 2026 on previews holds for changes too).
async function changeAccess(
  open: OpenConnection
): Promise<{ name: string; config: ConnectionConfig; account?: { user: string; own: boolean } }> {
  const { mode, login, writes, name = '' } = await savedAiAccess(open)
  if (mode === 'unsaved' || !open.savedId) throw new Error(NO_CHANGES_UNSAVED)
  if (mode === 'off' || !writes) throw new Error(NO_CHANGES)
  if (open.config.type === 'sqlite') return { name, config: open.config }
  const config = login ? { ...open.config, ...login } : open.config
  return { name, config, account: { user: config.user, own: !login } }
}

const agent: Handlers<AgentApi> = {
  status: async () => agentStatus(),
  newToken: () => resetAgentToken(),
  reply: async (event, id, result) => agentReply(event.sender, id, result),

  async askChange(event, callId, from, connectionId, sql, unsaved) {
    const open = openConnections.get(connectionId)
    if (!open || open.owner !== event.sender) throw new Error('Connection is closed')
    if (isInMemory(open.config)) {
      // Its one session is the user's, where the statement could land in their own transaction.
      throw new Error(
        'An in-memory database has only the user’s own session, so a change can’t be run apart from it. Put the SQL in a tab with open_query for the user to run.'
      )
    }
    const { name, config, account } = await changeAccess(open)
    const { type } = open.config
    const statement = planChange(sql, type)
    const isOpen = (): boolean => openConnections.get(connectionId) === open
    if (!isOpen()) throw new Error('Connection is closed')
    if (from === 'app' && !isWaiting(event.sender, callId)) {
      throw new Error('The AI app is no longer waiting for this.')
    }

    let durationMs = 0
    // Only ever called by `changes`, once the user has pressed Run.
    const run = async (job: ChangeJob): Promise<QueryResult> => {
      const client = createClient(config)
      job.cancel = () => client.cancel()
      try {
        await client.connect()
        // What the user agreed to must still be so: the setting on, and the account the one shown.
        const now = await changeAccess(open)
        if (!isOpen() || now.account?.user !== account?.user || now.account?.own !== account?.own) {
          throw new Error('The connection’s account changed after it was asked. Nothing ran.')
        }
        if (job.stopped) throw new Error('It was stopped before it started. Nothing ran.')
        const started = performance.now()
        try {
          return await runChange(client, type, statement, job)
        } finally {
          durationMs = performance.now() - started
        }
      } finally {
        await client.disconnect().catch(() => {})
      }
    }

    const outcome = await changes.ask({
      callId,
      from,
      connectionId,
      asker: event.sender,
      request: {
        from,
        connection: name,
        type,
        address: connectionAddress(open.config),
        account,
        sql: statement,
        unsaved: unsaved.slice(0, 20).map((table) => String(table).slice(0, 200))
      },
      run
    })
    // The user let it run, so it is kept with their own runs, where it outlasts the AI activity
    // view.
    if (outcome.kind !== 'refused') {
      const failed = outcome.kind === 'failed'
      const summary = failed ? outcome.message.split('\n')[0] : changeSummary(outcome.result)
      addHistory(open.key, {
        sql: statement,
        status: failed ? 'failed' : 'done',
        summary: `${summary} (asked for by AI)`,
        durationMs
      })
    }
    return outcome
  },

  withdrawChange: async (event) => changes.withdrawChat(event.sender),
  // These three reach only the change whose window the sender is.
  change: async (event) => changes.requestFor(event.sender),
  answerChange: (event, run, stopAsking) => changes.answer(event.sender, run, stopAsking),
  stopChange: (event) => changes.stop(event.sender)
}

const chat: Handlers<ChatApi> = {
  keys: () => chatKeys(),
  setKey: (_event, provider, key) => saveChatKey(provider, key),
  models: (_event, provider) => chatModels(provider),
  send: (event, id, turns, context) => sendChat(event.sender, id, turns, context),
  cancel: async (_event, id) => cancelChat(id)
}

const IS_MAC = process.platform === 'darwin'

// The `on...` methods listen in preload; they aren't handlers.
type AppHandlersApi = Omit<
  AppApi,
  | 'onCommand'
  | 'onSettingsChanged'
  | 'onSettingsSection'
  | 'onConnectionChanged'
  | 'onUpdateChanged'
  | 'onAgentChanged'
  | 'onAgentCall'
  | 'onChatDelta'
  | 'onChatKeysChanged'
  | 'onExportProgress'
  | 'onImportProgress'
>

const appHandlers: Handlers<AppHandlersApi> = {
  async confirmSave(event, titles, reason) {
    if (!getSettings().askToSaveQueries) return 'discard'
    const one = titles.length === 1
    const what = one ? `“${titles[0]}”` : `${titles.length} tabs`
    const when =
      reason === 'disconnect'
        ? ' before disconnecting'
        : reason === 'switch'
          ? ' before switching connections'
          : reason === 'close-window'
            ? closingToQuit(event.sender)
              ? ' before quitting'
              : ' before closing the window'
            : ''
    const list = one ? '' : `${titles.map((t) => `• ${t}`).join('\n')}\n\n`
    // macOS lays the buttons out right to left: Save on the right, Don't Save on the far left.
    const save = one ? 'Save' : 'Save All'
    const choices: SaveChoice[] = IS_MAC
      ? ['save', 'cancel', 'discard']
      : ['save', 'discard', 'cancel']
    const labels: Record<SaveChoice, string> = { save, discard: 'Don’t Save', cancel: 'Cancel' }
    const { response, checkboxChecked } = await messageBox(event, {
      type: 'warning',
      message: `Do you want to save the changes to ${what}${when}?`,
      detail: `${list}Your changes will be lost if you don’t save them.`,
      buttons: choices.map((c) => labels[c]),
      defaultId: 0,
      cancelId: choices.indexOf('cancel'),
      checkboxLabel: 'Don’t ask again',
      noLink: true
    })
    const choice = choices[response] ?? 'cancel'
    if (checkboxChecked && choice !== 'cancel') setSettings({ askToSaveQueries: false })
    return choice
  },
  openSettings: async (_event, section) =>
    openSettingsWindow(isSettingsSection(section) ? section : undefined),
  setUnsaved: async (event, { tables, queries }) => {
    unsaved.set(event.sender, { tables, queries })
  },
  closeWindow: async (event) => allowClose(event.sender),
  cancelClose: async (event) => {
    cancelClose(event.sender)
    // A quit to install an update stops with it.
    cancelInstall()
  }
}

const EXPORT_FILTERS: Record<ExportFormat, { name: string; extensions: string[] }> = {
  csv: { name: 'CSV', extensions: ['csv'] },
  json: { name: 'JSON', extensions: ['json'] },
  sql: { name: 'SQL', extensions: ['sql'] }
}

// How often a page hears how far an export is, at most.
const EXPORT_PROGRESS_MS = 100

// The exports under way, by the id the page gave each.
const exportJobs = new Map<string, { cancelled: boolean; cancel: () => Promise<void> }>()
// The files each window exported: the only ones `export.reveal` shows.
const exportedFiles = new WeakMap<WebContents, Set<string>>()

// Asks where to save an export. Resolves to the path, or null if the user cancels.
async function exportPath(
  event: IpcMainInvokeEvent,
  name: string,
  format: ExportFormat
): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(event.sender)
  const options: SaveDialogOptions = {
    title: 'Export rows',
    // A table's name can hold characters a file name can't.
    defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_')}.${format}`,
    filters: [EXPORT_FILTERS[format], { name: 'All files', extensions: ['*'] }]
  }
  const { canceled, filePath } = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  return canceled || !filePath ? null : filePath
}

function exported(contents: WebContents, result: ExportResult): ExportResult {
  const files = exportedFiles.get(contents) ?? new Set()
  files.add(result.path)
  exportedFiles.set(contents, files)
  return result
}

const exportHandlers: Handlers<ExportApi> = {
  async rows(event, format, name, columns, rows) {
    // A window has one connection. SQL is written for its database, whose quoting differs from
    // the others', so without one there is no safe guess.
    const open = [...openConnections.values()].find((o) => o.owner === event.sender)
    if (!open && format === 'sql') throw new Error('Connection is closed')
    const path = await exportPath(event, name, format)
    if (!path) return null
    const writer = exportWriter(format, { type: open?.config.type ?? 'postgres' })
    const written = await writeExport(path, writer, rowsSource(columns, rows))
    return exported(event.sender, { path, rows: written })
  },

  async table(event, id, connectionId, format, what) {
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    const path = await exportPath(event, what.table.name, format)
    if (!path) return null
    const { type } = open.config
    const { sql, params } = selectAllSql(type, what.table, what)
    const writer = exportWriter(format, { type, table: what.table })
    // An in-memory SQLite database exists only in the connection's own session, where a long
    // read would hold up everything else, so this takes what one query gives.
    if (isInMemory(open.config)) {
      const result = await open.client.query(sql, params)
      const written = await writeExport(path, writer, rowsSource(result.columns, result.rows))
      return exported(event.sender, { path, rows: written, truncated: result.truncated })
    }
    const client = createClient(open.config)
    const job = { cancelled: false, cancel: () => client.cancel() }
    exportJobs.set(id, job)
    let told = 0
    const progress = (rows: number): void => {
      // The window has gone, and with it anyone to ask for the file.
      if (event.sender.isDestroyed()) job.cancelled = true
      else if (Date.now() - told >= EXPORT_PROGRESS_MS) {
        told = Date.now()
        const message: ExportProgress = { id, rows }
        event.sender.send('app:exportProgress' satisfies keyof AppEvents, message)
      }
    }
    try {
      await client.connect()
      const written = await writeExport(
        path,
        writer,
        (onBatch) =>
          client.stream(sql, params, async (columns, rows) => {
            // A cancel only stops the database mid-read; between reads, this does.
            if (job.cancelled) throw new Error('The export was cancelled.')
            await onBatch(columns, rows)
          }),
        progress
      )
      return exported(event.sender, { path, rows: written })
    } catch (err) {
      if (job.cancelled) return null
      throw err
    } finally {
      exportJobs.delete(id)
      await client.disconnect().catch(() => {})
    }
  },

  async cancel(_event, id) {
    const job = exportJobs.get(id)
    if (!job) return
    job.cancelled = true
    await job.cancel().catch((err: Error) => console.error('export cancel failed:', err.message))
  },

  async reveal(event, path) {
    if (!exportedFiles.get(event.sender)?.has(path)) {
      throw new Error('That file wasn’t exported from this window')
    }
    shell.showItemInFolder(path)
  }
}

// The CSV files each window's user picked to import: the only ones `import` reads.
const pickedCsv = new WeakMap<WebContents, Set<string>>()
// The imports under way, by the id the page gave each.
const importJobs = new Map<string, { cancelled: boolean; cancel: () => Promise<void> }>()

function checkPickedCsv(contents: WebContents, path: string): void {
  if (!pickedCsv.get(contents)?.has(path)) throw new Error('That file wasn’t picked in this window')
}

async function csvFile(path: string, delimiter?: CsvFile['delimiter']): Promise<CsvFile> {
  return { path, name: basename(path), ...(await previewCsv(path, delimiter)) }
}

const importHandlers: Handlers<ImportApi> = {
  async pickCsv(event) {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = {
      title: 'Import CSV file',
      properties: ['openFile'],
      filters: [
        { name: 'CSV and text files', extensions: ['csv', 'tsv', 'txt'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const { canceled, filePaths } = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    const path = filePaths[0]
    if (canceled || !path) return null
    const picked = pickedCsv.get(event.sender) ?? new Set()
    picked.add(path)
    pickedCsv.set(event.sender, picked)
    return csvFile(path)
  },

  async previewCsv(event, path, delimiter) {
    checkPickedCsv(event.sender, path)
    return csvFile(path, delimiter)
  },

  async table(event, id, connectionId, path, what) {
    checkPickedCsv(event.sender, path)
    const open = openConnections.get(connectionId)
    if (!open) throw new Error('Connection is closed')
    // An in-memory SQLite database exists only in the connection's own session. Cancelling a
    // query there would reopen it, empty, so a cancel only stops the import between batches.
    const shared = isInMemory(open.config)
    const client = shared ? open.client : createClient(open.config)
    const job = { cancelled: false, cancel: () => (shared ? Promise.resolve() : client.cancel()) }
    const { size } = await stat(path)
    importJobs.set(id, job)
    let bytes = 0
    let told = 0
    const progress = (rows: number): void => {
      if (event.sender.isDestroyed()) job.cancelled = true
      else if (Date.now() - told >= EXPORT_PROGRESS_MS) {
        told = Date.now()
        const message: ImportProgress = { id, rows, fraction: size ? bytes / size : 1 }
        event.sender.send('app:importProgress' satisfies keyof AppEvents, message)
      }
    }
    let begun = false
    try {
      if (!shared) await client.connect()
      const types = new Map((await client.listColumns(what.table)).map((c) => [c.name, c.dataType]))
      await client.query(beginSql(open.config.type))
      begun = true
      const rows = await importCsv(
        readCsvFile(path, (n) => (bytes = n)),
        {
          type: open.config.type,
          table: what.table,
          delimiter: what.delimiter,
          header: what.header,
          mapping: what.mapping,
          dataTypes: what.mapping.columns.map((c) => types.get(c) ?? ''),
          insert: async ({ sql, params }) => {
            await client.query(sql, params)
          },
          cancelled: () => job.cancelled,
          onRows: progress
        }
      )
      if (job.cancelled) throw new ImportCancelled()
      await client.query('commit')
      return { rows }
    } catch (err) {
      if (begun) await client.query('rollback').catch(() => {})
      if (job.cancelled) return null
      throw err
    } finally {
      importJobs.delete(id)
      if (!shared) await client.disconnect().catch(() => {})
    }
  },

  async cancel(_event, id) {
    const job = importJobs.get(id)
    if (!job) return
    job.cancelled = true
    await job.cancel().catch((err: Error) => console.error('import cancel failed:', err.message))
  }
}

function handle<T>(group: string, handlers: Handlers<T>): void {
  for (const [method, fn] of Object.entries(handlers)) {
    const handler = fn as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    ipcMain.handle(`${group}:${method}`, async (event, ...args): Promise<IpcResult<unknown>> => {
      try {
        return { ok: true, value: await handler(event, ...args) }
      } catch (err) {
        return { ok: false, message: errorMessage(err) }
      }
    })
  }
}

export function registerIpc(): void {
  handle<DbApi>('db', db)
  handle<ConnectionsApi>('connections', connections)
  handle<DialogApi>('dialog', dialogs)
  handle<FilesApi>('files', files)
  handle<ExportApi>('export', exportHandlers)
  handle<ImportApi>('import', importHandlers)
  handle<HistoryApi>('history', history)
  handle<TabsApi>('tabs', tabs)
  handle<SettingsApi>('settings', settings)
  handle<UpdatesApi>('updates', updates)
  handle<FeedbackApi>('feedback', feedback)
  handle<UsageApi>('usage', usage)
  handle<AgentApi>('agent', agent)
  handle<ChatApi>('chat', chat)
  handle<AppHandlersApi>('app', appHandlers)

  // Turning the setting off forgets the tabs kept (followKeepTabs), and turning it on again doesn't
  // bring them back.
  onSettingsChanged((settings) => {
    if (settings.keepTabs) return
    for (const open of openConnections.values()) open.tabsKept = false
  })
}
