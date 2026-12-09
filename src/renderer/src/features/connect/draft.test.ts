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
      aiAccount: null
    })
  })
})

describe('the AI account', () => {
  const saved = { id: 'x', name: 'Shop', config: CONFIG, accounts: ACCOUNTS }

  it('is none until one is chosen', () => {
    expect(draftFromSaved(saved).aiAccount).toBeNull()
    expect(toSaveInput(draftFromSaved(saved), 'Shop', CONFIG).aiAccount).toBeNull()
  })

  it('opens on the saved one and saves it', () => {
    const draft = draftFromSaved({ ...saved, aiAccountId: 'a2' })
    expect(draft.aiAccount).toBe(1)
    expect(toSaveInput(draft, 'Shop', CONFIG).aiAccount).toBe(1)
  })

  it('is none again when its account is removed', () => {
    const draft = { ...draftFromSaved({ ...saved, aiAccountId: 'a2' }), account: 1 }
    expect(removeAccount(draft).aiAccount).toBeNull()
  })

  it('follows its account when one before it is removed', () => {
    const draft = { ...draftFromSaved({ ...saved, aiAccountId: 'a2' }), account: 0 }
    const after = removeAccount(draft)
    expect(after.accounts[after.aiAccount ?? -1]?.id).toBe('a2')
  })
})
