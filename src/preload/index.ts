import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { Api, AppEvents, IpcResult } from '@shared/api'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result: IpcResult<T> = await ipcRenderer.invoke(channel, ...args)
  if (!result.ok) throw new Error(result.message)
  return result.value
}

// Calls `listener` with each message the main process sends on the channel, until the returned
// function is called. The listener isn't given the IPC event, which would expose ipcRenderer.
function listen<C extends keyof AppEvents>(
  channel: C,
  listener: (value: AppEvents[C]) => void
): () => void {
  const handler = (_event: IpcRendererEvent, value: AppEvents[C]): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

// Custom APIs for renderer
const api: Api = {
  db: {
    connect: (config, savedId, accountId) => invoke('db:connect', config, savedId, accountId),
    disconnect: (connectionId) => invoke('db:disconnect', connectionId),
    switchAccount: (connectionId, login, accountId) =>
      invoke('db:switchAccount', connectionId, login, accountId),
    reconnect: (connectionId) => invoke('db:reconnect', connectionId),
    openSession: (connectionId, readOnly) => invoke('db:openSession', connectionId, readOnly),
    aiAccess: (connectionId) => invoke('db:aiAccess', connectionId),
    closeSession: (sessionId) => invoke('db:closeSession', sessionId),
    hasSession: (sessionId) => invoke('db:hasSession', sessionId),
    applyChanges: (connectionId, changes) => invoke('db:applyChanges', connectionId, changes),
    listTables: (connectionId) => invoke('db:listTables', connectionId),
    listColumns: (connectionId, table) => invoke('db:listColumns', connectionId, table),
    listColumnsOf: (connectionId, tables) => invoke('db:listColumnsOf', connectionId, tables),
    listForeignKeys: (connectionId) => invoke('db:listForeignKeys', connectionId),
    describeTable: (connectionId, table) => invoke('db:describeTable', connectionId, table),
    applyDdl: (connectionId, plan) => invoke('db:applyDdl', connectionId, plan),
    previewScript: (id, connectionId, statements, fromAi) =>
      invoke('db:previewScript', id, connectionId, statements, fromAi),
    cancelPreview: (id) => invoke('db:cancelPreview', id),
    listObjects: (connectionId) => invoke('db:listObjects', connectionId),
    objectSql: (connectionId, object) => invoke('db:objectSql', connectionId, object),
    query: (sessionId, sql, params) => invoke('db:query', sessionId, sql, params),
    cancel: (sessionId) => invoke('db:cancel', sessionId)
  },
  connections: {
    list: () => invoke('connections:list'),
    save: (connection) => invoke('connections:save', connection),
    remove: (id) => invoke('connections:remove', id)
  },
  dialog: {
    openSqliteFile: () => invoke('dialog:openSqliteFile'),
    openKeyFile: (kind) => invoke('dialog:openKeyFile', kind),
    confirm: (message, detail, confirmLabel) =>
      invoke('dialog:confirm', message, detail, confirmLabel),
    showError: (message, detail) => invoke('dialog:showError', message, detail)
  },
  files: {
    openSql: (connectionId) => invoke('files:openSql', connectionId),
    readSql: (connectionId, path) => invoke('files:readSql', connectionId, path),
    saveSql: (sql, path, name, connectionId) =>
      invoke('files:saveSql', sql, path, name, connectionId),
    list: (connectionId) => invoke('files:list', connectionId),
    forget: (connectionId, path) => invoke('files:forget', connectionId, path)
  },
  export: {
    rows: (format, name, columns, rows) => invoke('export:rows', format, name, columns, rows),
    table: (id, connectionId, format, what) =>
      invoke('export:table', id, connectionId, format, what),
    cancel: (id) => invoke('export:cancel', id),
    reveal: (path) => invoke('export:reveal', path)
  },
  import: {
    pickCsv: () => invoke('import:pickCsv'),
    previewCsv: (path, delimiter) => invoke('import:previewCsv', path, delimiter),
    table: (id, connectionId, path, what) => invoke('import:table', id, connectionId, path, what),
    cancel: (id) => invoke('import:cancel', id)
  },
  history: {
    list: (connectionId) => invoke('history:list', connectionId),
    add: (connectionId, entry) => invoke('history:add', connectionId, entry),
    clear: (connectionId) => invoke('history:clear', connectionId)
  },
  tabs: {
    take: (connectionId) => invoke('tabs:take', connectionId),
    keep: (connectionId, layout) => invoke('tabs:keep', connectionId, layout)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (changes) => invoke('settings:set', changes)
  },
  updates: {
    status: () => invoke('updates:status'),
    check: () => invoke('updates:check'),
    download: () => invoke('updates:download'),
    install: () => invoke('updates:install'),
    later: () => invoke('updates:later')
  },
  feedback: {
    details: () => invoke('feedback:details'),
    send: (input) => invoke('feedback:send', input)
  },
  usage: {
    available: () => invoke('usage:available')
  },
  chat: {
    keys: () => invoke('chat:keys'),
    setKey: (provider, key) => invoke('chat:setKey', provider, key),
    models: (provider) => invoke('chat:models', provider),
    send: (id, turns, context) => invoke('chat:send', id, turns, context),
    cancel: (id) => invoke('chat:cancel', id)
  },
  agent: {
    status: () => invoke('agent:status'),
    newToken: () => invoke('agent:newToken'),
    reply: (id, result) => invoke('agent:reply', id, result),
    askChange: (callId, from, connectionId, sql, unsaved) =>
      invoke('agent:askChange', callId, from, connectionId, sql, unsaved),
    withdrawChange: () => invoke('agent:withdrawChange'),
    change: () => invoke('agent:change'),
    answerChange: (run, stopAsking) => invoke('agent:answerChange', run, stopAsking),
    stopChange: () => invoke('agent:stopChange')
  },
  app: {
    confirmSave: (titles, reason, sqlOnly) => invoke('app:confirmSave', titles, reason, sqlOnly),
    setUnsaved: (unsaved) => invoke('app:setUnsaved', unsaved),
    closeWindow: () => invoke('app:closeWindow'),
    cancelClose: () => invoke('app:cancelClose'),
    onCommand: (listener) => listen('app:command', listener),
    onSettingsChanged: (listener) => listen('app:settingsChanged', listener),
    onSettingsSection: (listener) => listen('app:settingsSection', listener),
    onConnectionChanged: (listener) => listen('app:connectionChanged', listener),
    onUpdateChanged: (listener) => listen('app:updateChanged', listener),
    onAgentChanged: (listener) => listen('app:agentChanged', listener),
    onAgentCall: (listener) => listen('app:agentCall', listener),
    onChatDelta: (listener) => listen('app:chatDelta', listener),
    onChatKeysChanged: (listener) => listen('app:chatKeysChanged', listener),
    onExportProgress: (listener) => listen('app:exportProgress', listener),
    onImportProgress: (listener) => listen('app:importProgress', listener),
    openSettings: (section) => invoke('app:openSettings', section)
  }
}

// `window.api` is all a page gets: no `ipcRenderer`, so it can't send on a channel of its choosing.
contextBridge.exposeInMainWorld('api', api)
