// Saved connections, kept in susun.db (store.ts). A server connection has one or more accounts, its
// logins, each a row of the accounts table; its config is stored without the user and password.
// Passwords are encrypted with safeStorage (the macOS Keychain, Windows DPAPI or the Linux secret
// store) and decrypted again for the renderer, so they are protected only at rest. The async
// safeStorage calls don't block the main process if the OS shows a keychain prompt.
import { randomUUID } from 'crypto'
import { safeStorage } from 'electron'
import type {
  AiAccess,
  ConnectionConfig,
  SavedAccount,
  SavedConnection,
  SavedConnectionInput
} from '@shared/types'
import { forgetSavedConnection } from './library'
import { store } from './store'

// In the ai_account column: AI apps' queries log in as the account connected as.
const OWN = 'own'

interface Row {
  id: string
  name: string
  config: string
  account: string | null
  ai_account: string | null
  ai_writes: number
  last_used: number | null
  ssh_secret: Buffer | null
}

interface AccountRow {
  id: string
  connection: string
  user: string
  password: Buffer | null
}

export async function listConnections(): Promise<SavedConnection[]> {
  const db = store()
  const rows = db
    .prepare(
      'select id, name, config, account, ai_account, ai_writes, last_used, ssh_secret from connections order by name collate nocase, id'
    )
    .all() as Row[]
  const accounts = db
    .prepare('select id, connection, user, password from accounts order by connection, position')
    .all() as AccountRow[]
  return Promise.all(
    rows.map((row) =>
      toSaved(
        row,
        accounts.filter((a) => a.connection === row.id)
      )
    )
  )
}

export async function saveConnection(input: SavedConnectionInput): Promise<SavedConnection> {
  const name = input.name.trim()
  if (!name) throw new Error('Name is required')
  const id = input.id ?? randomUUID()
  const { config } = input
  const logins = config.type === 'sqlite' ? [] : input.accounts
  if (config.type !== 'sqlite') checkAccounts(input)
  const stored = JSON.stringify(withoutLogin(config))
  const ssh = config.type === 'sqlite' ? undefined : config.ssh
  const sshSecret =
    ssh && (ssh.password || ssh.passphrase)
      ? await encrypt(JSON.stringify({ password: ssh.password, passphrase: ssh.passphrase }))
      : null

  // Encrypted first, since a better-sqlite3 transaction can't wait for anything.
  const accounts = await Promise.all(
    logins.map(async (a) => ({
      id: a.id ?? randomUUID(),
      user: a.user.trim(),
      password: a.password,
      encrypted: a.password ? await encrypt(a.password) : null
    }))
  )
  const accountId = accounts[input.account]?.id ?? null
  // What the ai_account column holds: an account's id, 'own', or null for 'off'.
  const aiAccountId =
    typeof input.aiAccess === 'number' ? (accounts[input.aiAccess]?.id ?? null) : null
  const ai = aiAccountId ?? (input.aiAccess === 'own' ? OWN : null)
  // Turned off along with AI access, so turning that back on doesn't bring it back unasked.
  const aiWrites = Boolean(input.aiWrites) && (config.type === 'sqlite' || ai !== null)

  const db = store()
  db.transaction(() => {
    if (input.id) {
      const { changes } = db
        .prepare(
          'update connections set name = ?, config = ?, account = ?, ai_account = ?, ai_writes = ?, ssh_secret = ? where id = ?'
        )
        .run(name, stored, accountId, ai, Number(aiWrites), sshSecret, id)
      if (changes === 0) throw new Error('Saved connection not found')
    } else {
      db.prepare(
        'insert into connections (id, name, config, account, ai_account, ai_writes, ssh_secret) values (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, name, stored, accountId, ai, Number(aiWrites), sshSecret)
    }
    // An account id from the renderer that isn't this connection's becomes a new account.
    const kept = new Set(
      (db.prepare('select id from accounts where connection = ?').all(id) as { id: string }[]).map(
        (a) => a.id
      )
    )
    const drop = db.prepare('delete from accounts where id = ?')
    for (const old of kept) {
      if (!accounts.some((a) => a.id === old)) drop.run(old)
    }
    const update = db.prepare(
      'update accounts set position = ?, user = ?, password = ? where id = ?'
    )
    const insert = db.prepare(
      'insert into accounts (id, connection, position, user, password) values (?, ?, ?, ?, ?)'
    )
    accounts.forEach((a, position) => {
      if (kept.has(a.id)) update.run(position, a.user, a.encrypted, a.id)
      else insert.run(a.id, id, position, a.user, a.encrypted)
    })
  })()

  const saved = accounts.map(({ id, user, password }) => ({ id, user, password }))
  return {
    id,
    name,
    config: withLogin(config, saved, accountId),
    accounts: saved,
    accountId: accountId ?? undefined,
    aiAccess:
      config.type === 'sqlite' ? 'own' : aiAccountId ? 'account' : ai === OWN ? 'own' : 'off',
    aiAccountId: aiAccountId ?? undefined,
    aiWrites
  }
}

export async function removeConnection(id: string): Promise<void> {
  const db = store()
  db.transaction(() => {
    db.prepare('delete from accounts where connection = ?').run(id)
    db.prepare('delete from connections where id = ?').run(id)
  })()
  forgetSavedConnection(id)
}

export function isSaved(id: string): boolean {
  return !!store().prepare('select 1 from connections where id = ?').get(id)
}

// Whether AI apps may read a saved connection's database, with the login their queries use when
// it keeps an account for them, and whether they may ask to change it. A connection that is gone
// allows nothing.
export async function aiAccessOf(id: string): Promise<{
  name: string
  mode: AiAccess
  login?: Pick<SavedAccount, 'user' | 'password'>
  writes: boolean
}> {
  const saved = (await listConnections()).find((c) => c.id === id)
  if (!saved) return { name: '', mode: 'off', writes: false }
  const { name, aiWrites: writes } = saved
  const account = saved.accounts.find((a) => a.id === saved.aiAccountId)
  if (saved.aiAccess !== 'account') return { name, mode: saved.aiAccess, writes }
  return account
    ? { name, mode: 'account', login: { user: account.user, password: account.password }, writes }
    : { name, mode: 'off', writes: false }
}

// It was just connected to, as `accountId` (if that is one of its accounts), which puts it first
// among recent connections and makes that account the one to connect as next time.
export function markUsed(id: string, accountId?: string): void {
  store()
    .prepare(
      `update connections set last_used = ?,
       account = coalesce((select id from accounts where id = ? and connection = ?), account)
       where id = ?`
    )
    .run(Date.now(), accountId ?? null, id, id)
}

// Two accounts with the same user name would only differ in password, which can't be right.
function checkAccounts({ accounts, account }: SavedConnectionInput): void {
  if (accounts.length === 0) throw new Error('A connection needs at least one account')
  if (!accounts[account]) throw new Error('No such account')
  const seen = new Set<string>()
  for (const a of accounts) {
    const user = a.user.trim()
    if (seen.has(user)) {
      throw new Error(
        user ? `Two accounts have the user name “${user}”.` : 'Two accounts have no user name.'
      )
    }
    seen.add(user)
  }
}

async function toSaved(row: Row, accountRows: AccountRow[]): Promise<SavedConnection> {
  // Without the user and password, which withLogin adds, or the SSH login's secrets.
  const stored = JSON.parse(row.config) as ConnectionConfig
  if (stored.type !== 'sqlite' && stored.ssh && row.ssh_secret) {
    stored.ssh = { ...stored.ssh, ...(await decryptSshSecret(row)) }
  }
  const accounts = await Promise.all(
    accountRows.map(async (a): Promise<SavedAccount> => ({
      id: a.id,
      user: a.user,
      password: await decrypt(a, row.name)
    }))
  )
  const accountId = accounts.some((a) => a.id === row.account)
    ? (row.account ?? undefined)
    : accounts[0]?.id
  const aiAccountId = accounts.find((a) => a.id === row.ai_account)?.id
  return {
    id: row.id,
    name: row.name,
    config: withLogin(stored, accounts, accountId ?? null),
    accounts,
    accountId,
    aiAccess:
      stored.type === 'sqlite'
        ? 'own'
        : aiAccountId
          ? 'account'
          : row.ai_account === OWN
            ? 'own'
            : 'off',
    aiAccountId,
    aiWrites: row.ai_writes === 1,
    lastUsedAt: row.last_used ?? undefined
  }
}

// The config as stored, without the login, which is in the accounts table, or the SSH login's
// password and passphrase, which are in ssh_secret.
function withoutLogin(config: ConnectionConfig): object {
  if (config.type === 'sqlite') return config
  const rest: Partial<typeof config> = { ...config }
  delete rest.user
  delete rest.password
  if (config.ssh) {
    const ssh = { ...config.ssh }
    delete ssh.password
    delete ssh.passphrase
    rest.ssh = ssh
  }
  return rest
}

// The SSH login's password and passphrase, or none if they can't be decrypted (as a password).
async function decryptSshSecret(row: Row): Promise<{ password?: string; passphrase?: string }> {
  if (!row.ssh_secret) return {}
  try {
    const { result } = await safeStorage.decryptStringAsync(row.ssh_secret)
    const { password, passphrase } = JSON.parse(result) as {
      password?: string
      passphrase?: string
    }
    return { password, passphrase }
  } catch (err) {
    console.warn(`Can't decrypt the SSH login of "${row.name}":`, (err as Error).message)
    return {}
  }
}

// The config to connect with, as the account `accountId`.
function withLogin(
  config: ConnectionConfig,
  accounts: SavedAccount[],
  accountId: string | null
): ConnectionConfig {
  if (config.type === 'sqlite') return config
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0]
  return { ...config, user: account?.user ?? '', password: account?.password ?? '' }
}

async function encrypt(password: string): Promise<Buffer> {
  // Without a secret store (e.g. Linux with no keyring), safeStorage would fall back to a
  // hardcoded key, which is no better than plain text.
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error("Passwords can't be saved: no system keychain is available")
  }
  return safeStorage.encryptStringAsync(password)
}

// A password that can't be decrypted (the keychain entry was reset, or the file came from another
// machine or user) comes back empty, so the connection still lists and the user can retype it.
async function decrypt(account: AccountRow, connectionName: string): Promise<string> {
  if (!account.password) return ''
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(account.password)
    if (shouldReEncrypt) {
      // The key was rotated. Skip the update if the password was changed in the meantime.
      store()
        .prepare('update accounts set password = ? where id = ? and password = ?')
        .run(await safeStorage.encryptStringAsync(result), account.id, account.password)
    }
    return result
  } catch (err) {
    console.warn(
      `Can't decrypt the saved password of "${account.user}" on "${connectionName}":`,
      (err as Error).message
    )
    return ''
  }
}
