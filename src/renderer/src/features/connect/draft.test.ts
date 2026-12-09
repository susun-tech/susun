import { describe, expect, it } from 'vitest'
import type { ConnectionConfig } from '@shared/types'
import {
  addAccount,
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
      aiAccess: 'off'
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
