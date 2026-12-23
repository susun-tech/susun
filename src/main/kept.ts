// The tabs left open on each connection (src/shared/keptTabs.ts), in susun.db (store.ts), filed as
// its history is (connectionKey in library.ts). Each window's tabs are a set of their own, so two
// windows on one connection don't write over each other's; a set belongs to the window's open
// connection (`keptId` in ipc.ts) until that closes.
import { randomUUID } from 'crypto'
import { mergeKept, parseKept, type KeptLayout } from '@shared/keptTabs'
import { onSettingsChanged } from './settings'
import { store } from './store'

// Takes over the sets no window has now (`held` are those one has), as one: the newest as it was,
// with the others' SQL. Returns its id, new if there was none, and its tabs. A saved connection
// also takes those left at its `address` before it was saved.
export function takeTabs(
  key: string,
  address: string,
  held: ReadonlySet<string>
): { id: string; layout: KeptLayout | null } {
  const db = store()
  return db.transaction(() => {
    const free = (
      db
        .prepare('select id, tabs from kept_tabs where connection in (?, ?) order by saved_at desc')
        .all(key, address) as { id: string; tabs: string }[]
    ).filter((row) => !held.has(row.id))
    const id = free[0]?.id ?? randomUUID()
    const layout = mergeKept(free.map((row) => parseKept(row.tabs)).filter((l) => l !== null))
    if (free.length > 1) {
      keepTabs(key, id, layout)
      const drop = db.prepare('delete from kept_tabs where id = ?')
      for (const row of free.slice(1)) drop.run(row.id)
    }
    return { id, layout }
  })()
}

// Keeps a window's tabs as they are now, in place of what its set had; none forgets the set.
export function keepTabs(key: string, id: string, layout: KeptLayout | null): void {
  const db = store()
  if (!layout) {
    db.prepare('delete from kept_tabs where id = ?').run(id)
    return
  }
  // Pages send their tabs after any change to them, most of which (a run, a row selected) change
  // nothing that is kept: those write nothing.
  db.prepare(
    `insert into kept_tabs (id, connection, tabs, saved_at) values (?, ?, ?, ?)
     on conflict (id) do update set
       connection = excluded.connection, tabs = excluded.tabs, saved_at = excluded.saved_at
     where tabs <> excluded.tabs or connection <> excluded.connection`
  ).run(id, key, JSON.stringify(layout), Date.now())
}

// Turning the setting off forgets every set.
export function followKeepTabs(): void {
  onSettingsChanged((settings) => {
    if (!settings.keepTabs) store().prepare('delete from kept_tabs').run()
  })
}
