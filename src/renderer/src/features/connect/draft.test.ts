import { describe, expect, it } from 'vitest'
import type { ConnectionConfig } from '@shared/types'
import {
  addAccount,
  describe as describe_,
  currentAccount,
  draftFromSaved,
  editAccount,
  emptyDraft,
  removeAccount,
  toConfig,
  toSaveInput
} from './draft'

const CONFIG: ConnectionConfig = {
  type: 'postgres',
  host: 'db.example.com',
  port: 5432,
  user: 'cto',
  password: 'c',
  database: 'shop',
  ssl: 'require'
}

const ACCOUNTS = [
  { id: 'a1', user: 'system', password: 's' },
  { id: 'a2', user: 'cto', password: 'c' }
]

describe('draftFromSaved', () => {
  it('opens on the account it was given', () => {
    const draft = draftFromSaved({
      id: 'x',
      name: 'Shop',
      config: CONFIG,
      accounts: ACCOUNTS,
      accountId: 'a1'
    })
    expect(draft.accounts).toEqual(ACCOUNTS)
    expect(currentAccount(draft)).toEqual(ACCOUNTS[0])
  })

  it('falls back to the account with the config’s user', () => {
    const draft = draftFromSaved({ id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS })
    expect(currentAccount(draft).id).toBe('a2')
  })

  it('makes one account from the config of a connection not saved', () => {
    const draft = draftFromSaved({ name: 'Shop', config: CONFIG })
    expect(draft.accounts).toEqual([{ user: 'cto', password: 'c' }])
    expect(draft.account).toBe(0)
  })

  it('doesn’t share account objects with what it was given', () => {
    const draft = draftFromSaved({ id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS })
    editAccount(draft, { user: 'changed' })
    expect(draft.accounts[0]).not.toBe(ACCOUNTS[0])
  })
})

describe('accounts', () => {
  it('edits only the current account', () => {
    const draft = editAccount(
      {
        ...draftFromSaved({ id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS }),
        account: 0
      },
      { password: 'new' }
    )
    expect(draft.accounts.map((a) => a.password)).toEqual(['new', 'c'])
  })

  it('adds an empty account and moves to it', () => {
    const draft = addAccount(emptyDraft())
    expect(draft.accounts).toHaveLength(2)
    expect(draft.account).toBe(1)
    expect(currentAccount(draft)).toEqual({ user: '', password: '' })
  })

  it('removes the current account and moves to the one before it', () => {
    let draft = addAccount(addAccount(emptyDraft()))
    draft = editAccount(draft, { user: 'third' })
    draft = removeAccount({ ...draft, account: 1 })
    expect(draft.accounts.map((a) => a.user)).toEqual(['', 'third'])
    expect(draft.account).toBe(0)
  })

  it('keeps the last account', () => {
    const draft = emptyDraft()
    expect(removeAccount(draft)).toBe(draft)
  })

  it('connects and saves as the current account', () => {
    const draft = {
      ...draftFromSaved({ id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS }),
      account: 0
    }
    const result = toConfig(draft)
    expect(result).toMatchObject({ config: { user: 'system', password: 's' } })
    if (!('config' in result)) return
    expect(toSaveInput(draft, 'Shop', result.config)).toEqual({
      id: 'x',
      name: 'Shop',
      config: result.config,
      accounts: ACCOUNTS,
      account: 0,
      aiAccess: 'off',
      aiWrites: false
    })
  })
})

describe('AI access', () => {
  const saved = { id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS }
  const kept = { ...saved, aiAccess: 'account' as const, aiAccountId: 'a2' }

  it('is off until the user chooses', () => {
    expect(emptyDraft().aiAccess).toBe('off')
    expect(draftFromSaved(saved).aiAccess).toBe('off')
    expect(toSaveInput(draftFromSaved(saved), 'Shop', CONFIG).aiAccess).toBe('off')
  })

  it('may ask for changes only once the user says so, and only where it may read', () => {
    expect(emptyDraft().aiWrites).toBe(false)
    expect(draftFromSaved(kept).aiWrites).toBe(false)
    const draft = draftFromSaved({ ...kept, aiWrites: true })
    expect(toSaveInput(draft, 'Shop', CONFIG).aiWrites).toBe(true)
    expect(toSaveInput({ ...draft, aiAccess: 'off' }, 'Shop', CONFIG).aiWrites).toBe(false)
    // A SQLite file has no accounts to choose from, so there is only this.
    const file = { type: 'sqlite', file: 'a.db' } as const
    const sqlite = draftFromSaved({ id: 'y', name: 'File', config: file, aiWrites: true })
    expect(toSaveInput(sqlite, 'File', file).aiWrites).toBe(true)
  })

  it('can be the account the user is connected as', () => {
    const draft = draftFromSaved({ ...saved, aiAccess: 'own' })
    expect(draft.aiAccess).toBe('own')
    expect(toSaveInput(draft, 'Shop', CONFIG).aiAccess).toBe('own')
    expect(removeAccount({ ...draft, account: 1 }).aiAccess).toBe('own')
  })

  it('opens on the saved account and saves it', () => {
    const draft = draftFromSaved(kept)
    expect(draft.aiAccess).toBe(1)
    expect(toSaveInput(draft, 'Shop', CONFIG).aiAccess).toBe(1)
  })

  it('is off again when its account is removed, or is gone', () => {
    expect(removeAccount({ ...draftFromSaved(kept), account: 1 }).aiAccess).toBe('off')
    expect(draftFromSaved({ ...kept, aiAccountId: 'nope' }).aiAccess).toBe('off')
  })

  it('follows its account when one before it is removed', () => {
    const after = removeAccount({ ...draftFromSaved(kept), account: 0 })
    expect(after.aiAccess).toBe(0)
    expect(after.accounts[0].id).toBe('a2')
  })
})

describe('SSH and certificate files', () => {
  const WITH_SSH: ConnectionConfig = {
    ...CONFIG,
    host: 'localhost',
    tls: { ca: '/etc/ca.pem' },
    ssh: {
      host: 'bastion',
      port: 2222,
      user: 'me',
      auth: 'key',
      keyFile: '~/.ssh/id',
      passphrase: 'p'
    }
  }

  it('round-trips a saved connection’s tunnel and files', () => {
    const draft = draftFromSaved({ id: 'x', name: 'Shop', config: WITH_SSH, accounts: ACCOUNTS })
    expect(draft.useSsh).toBe(true)
    expect(toConfig(draft)).toEqual({ config: { ...WITH_SSH, user: 'cto', password: 'c' } })
    expect(describe_(WITH_SSH)).toBe('shop on localhost:5432 through bastion')
  })

  it('leaves the tunnel out when it is off, and the files when TLS is', () => {
    const draft = draftFromSaved({ id: 'x', name: 'Shop', config: WITH_SSH, accounts: ACCOUNTS })
    const result = toConfig({ ...draft, useSsh: false, ssl: 'off' })
    expect(result).toEqual({ config: { ...CONFIG, host: 'localhost', ssl: 'off' } })
  })

  it('keeps only what the chosen login method needs', () => {
    const draft = {
      ...emptyDraft(),
      useSsh: true,
      ssh: {
        host: 'b',
        port: '22',
        user: 'u',
        auth: 'agent' as const,
        password: 'x',
        keyFile: 'k',
        passphrase: 'y'
      }
    }
    expect(toConfig(draft)).toMatchObject({
      config: { ssh: { host: 'b', port: 22, user: 'u', auth: 'agent' } }
    })
    const config = toConfig(draft)
    expect('config' in config && config.config.type !== 'sqlite' && config.config.ssh).toEqual({
      host: 'b',
      port: 22,
      user: 'u',
      auth: 'agent'
    })
  })

  it('says what is missing', () => {
    const draft = { ...emptyDraft(), useSsh: true }
    expect(toConfig(draft)).toEqual({ error: 'Enter the SSH server’s host name or IP address.' })
    expect(toConfig({ ...draft, ssh: { ...draft.ssh, host: 'b', port: 'x' } })).toEqual({
      error: 'The SSH port must be a whole number from 1 to 65535.'
    })
    expect(toConfig({ ...draft, ssh: { ...draft.ssh, host: 'b' } })).toEqual({
      error: 'Enter the user name for the SSH server.'
    })
    expect(
      toConfig({ ...draft, ssh: { ...draft.ssh, host: 'b', user: 'u', auth: 'key' } })
    ).toEqual({
      error: 'Choose the private key file for the SSH login.'
    })
  })
})
