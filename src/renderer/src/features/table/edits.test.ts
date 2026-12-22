import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '@renderer/store/session'
import { useTabs, type TableTabState } from '@renderer/store/tabs'
import {
  addRow,
  discardEdits,
  editStatements,
  editsSummary,
  hasEdits,
  removeAdded,
  saveEdits,
  setAddedCell,
  setCell,
  setDeleted
} from './edits'

const tab = (): TableTabState => {
  const [first] = useTabs.getState().tabs
  if (first.type !== 'table') throw new Error('not a table tab')
  return first
}
const row = (id: number): { id: string; key: { column: string; value: unknown }[] } => ({
  id: JSON.stringify([id]),
  key: [{ column: 'id', value: id }]
})

beforeEach(() => {
  useTabs.getState().reset()
  useTabs.getState().openTable({ name: 't' })
})

describe('changing cells', () => {
  it('keeps a change until it is undone or back to what was read', () => {
    setCell(tab().id, row(1), 'a', 'x', 'was')
    expect(tab().edits).toEqual({ '[1]': { key: row(1).key, changes: { a: 'x' } } })
    setCell(tab().id, row(1), 'a', 'was', 'was')
    expect(hasEdits(tab())).toBe(false)
    setCell(tab().id, row(1), 'a', null, 'was')
    setCell(tab().id, row(1), 'a', undefined, 'was')
    expect(hasEdits(tab())).toBe(false)
  })
})

describe('deleting rows', () => {
  it('gives a restored row its changes back', () => {
    setCell(tab().id, row(1), 'a', 'x', 'was')
    setDeleted(tab().id, row(1), true)
    expect(editsSummary(tab())).toBe('1 row deleted')
    setDeleted(tab().id, row(1), false)
    expect(tab().edits).toEqual({ '[1]': { key: row(1).key, changes: { a: 'x' } } })
  })

  it('leaves nothing of a row that had no changes', () => {
    setDeleted(tab().id, row(1), true)
    expect(hasEdits(tab())).toBe(true)
    setDeleted(tab().id, row(1), false)
    expect(hasEdits(tab())).toBe(false)
  })
})

describe('adding rows', () => {
  it('counts an empty row, and drops it when it is deleted', () => {
    const id = addRow(tab().id)
    expect(hasEdits(tab())).toBe(true)
    setAddedCell(tab().id, id, 'a', 'x')
    setAddedCell(tab().id, id, 'b', null)
    setAddedCell(tab().id, id, 'a', undefined)
    expect(tab().added).toEqual([{ id, values: { b: null } }])
    removeAdded(tab().id, id)
    expect(tab().added).toBeUndefined()
  })
})

describe('the changes together', () => {
  const all = (): void => {
    const first = addRow(tab().id)
    addRow(tab().id)
    setAddedCell(tab().id, first, 'a', 'new')
    setCell(tab().id, row(1), 'a', 'x', 'was')
    setDeleted(tab().id, row(2), true)
    setCell(tab().id, row(3), 'a', 'y', 'was')
  }

  it('says what they are', () => {
    expect(editsSummary(tab())).toBe('')
    setCell(tab().id, row(1), 'a', 'x', 'was')
    expect(editsSummary(tab())).toBe('1 row changed')
    discardEdits(tab().id)
    expect(hasEdits(tab())).toBe(false)
    all()
    expect(editsSummary(tab())).toBe('2 rows added, 2 changed, 1 deleted')
  })

  it('deletes first and adds last, naming each row', () => {
    all()
    expect(editStatements('postgres', tab())).toEqual([
      { kind: 'delete', row: 'Row id = 2', sql: 'delete from "t" where "id" = $1', params: [2] },
      {
        kind: 'update',
        row: 'Row id = 1',
        sql: 'update "t" set "a" = $1 where "id" = $2',
        params: ['x', 1]
      },
      {
        kind: 'update',
        row: 'Row id = 3',
        sql: 'update "t" set "a" = $1 where "id" = $2',
        params: ['y', 3]
      },
      {
        kind: 'insert',
        row: 'New row 1',
        sql: 'insert into "t" ("a") values ($1)',
        params: ['new']
      },
      { kind: 'insert', row: 'New row 2', sql: 'insert into "t" default values', params: [] }
    ])
  })

  it('goes with a split tab’s original only', () => {
    all()
    useTabs.getState().split(tab().id, 'right')
    const [original, copy] = useTabs.getState().tabs
    expect(original.type === 'table' && hasEdits(original)).toBe(true)
    expect(copy.type === 'table' && hasEdits(copy)).toBe(false)
  })
})

describe('saving', () => {
  const session = { connectionId: 'c', type: 'sqlite' }
  const stub = (applyChanges: () => Promise<void>): ReturnType<typeof vi.fn> => {
    const showError = vi.fn(() => Promise.resolve())
    vi.stubGlobal('window', { api: { db: { applyChanges }, dialog: { showError } } })
    useSession.setState({ session } as unknown as Parameters<typeof useSession.setState>[0])
    return showError
  }

  it('changes nothing meanwhile, saves once, and has the rows read again', async () => {
    let finish = (): void => {}
    const apply = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    stub(apply)
    addRow(tab().id)
    const before = useSession.getState().dataChanges
    const saving = saveEdits(tab().id)
    expect(tab().saving).toBe(true)
    addRow(tab().id)
    discardEdits(tab().id)
    expect(tab().added).toHaveLength(1)
    expect(await saveEdits(tab().id)).toBe(false)
    finish()
    expect(await saving).toBe(true)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(hasEdits(tab())).toBe(false)
    expect(tab().saving).toBeUndefined()
    expect(useSession.getState().dataChanges).toBe(before + 1)
  })

  it('keeps the changes when the database refuses them', async () => {
    const showError = stub(() => Promise.reject(new Error('New row 1: no')))
    addRow(tab().id)
    expect(await saveEdits(tab().id)).toBe(false)
    expect(showError).toHaveBeenCalledTimes(1)
    expect(tab().added).toHaveLength(1)
    expect(tab().saving).toBeUndefined()
  })
})
