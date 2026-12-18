import { useEffect, useMemo, useState } from 'react'
import type { QueryFileEntry, TableInfo } from '@shared/types'
import {
  ChevronRightIcon,
  OpenTabIcon,
  QueryFileIcon,
  SearchIcon,
  TableIcon,
  ViewIcon
} from '@renderer/components/icons'
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList
} from '@renderer/components/ui-sdk/command'
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui-sdk/dialog'
import { IS_MAC } from '@renderer/platform'
import { panesOf } from '@renderer/store/panes'
import type { Session } from '@renderer/store/session'
import { focusedTab, useTabs } from '@renderer/store/tabs'
import { carryOut } from './actions'
import {
  allEntries,
  openingGroups,
  type PaletteEntry,
  type PaletteState,
  type PaletteTab
} from './entries'
import { pieces, search } from './match'
import { focusBack, usePalette } from './store'

const NO_TABLES: TableInfo[] = []
const NO_FILES: QueryFileEntry[] = []
const NO_RANGES: [number, number][] = []
// How many of a search's matches are drawn: the best, of what may be thousands of tables.
const MOST = 50

// The command palette (Cmd+P, or View > Command Palette…): one search field over the
// connection's tables and saved queries, the open tabs and the commands that apply now. Rendered
// once, in the workspace. It opens and closes with no animation, as the menus do.
export function Palette({ session }: { session: Session }): React.JSX.Element {
  const shown = usePalette((s) => s.shown)
  const close = usePalette((s) => s.close)
  // Closed with the workspace, so the next connection doesn't open on it.
  useEffect(() => close, [close])
  return (
    <Dialog open={shown} onOpenChange={(open) => !open && close()}>
      {shown && <PaletteContent session={session} onClose={close} />}
    </Dialog>
  )
}

function icon(entry: PaletteEntry): React.JSX.Element {
  const { target } = entry
  if (target.kind === 'table') return target.table.type === 'view' ? <ViewIcon /> : <TableIcon />
  if (target.kind === 'tab') return <OpenTabIcon />
  if (target.kind === 'file') return <QueryFileIcon />
  return <ChevronRightIcon />
}

function PaletteContent({
  session,
  onClose
}: {
  session: Session
  onClose: () => void
}): React.JSX.Element {
  // What is open as the palette opens: it closes before anything it lists can change.
  const [tabs] = useState(() => useTabs.getState())
  // Read each time it opens, since either may have changed since; the commands and tabs show
  // meanwhile.
  const [tables, setTables] = useState(NO_TABLES)
  const [files, setFiles] = useState(NO_FILES)
  useEffect(() => {
    let current = true
    const { connectionId } = session
    window.api.db.listTables(connectionId).then(
      (listed) => current && setTables(listed),
      () => undefined
    )
    window.api.files.list(connectionId).then(
      (listed) => current && setFiles(listed),
      () => undefined
    )
    return () => {
      current = false
    }
  }, [session])

  const { all, groups } = useMemo(() => {
    const state: PaletteState = {
      dbType: session.type,
      mac: IS_MAC,
      tabs: tabs.tabs.map((tab): PaletteTab => ({
        id: tab.id,
        title: tab.title,
        type: tab.type,
        ...(tab.type === 'query' && tab.ai && { ai: true }),
        ...(tab.type === 'table' && !tab.creating && { table: tab.table })
      })),
      focusedTabId: focusedTab(tabs)?.id,
      paneCount: panesOf(tabs.root).length,
      maximized: tabs.maximizedPaneId !== null,
      tables,
      files
    }
    return { all: allEntries(state), groups: openingGroups(state) }
  }, [session.type, tabs, tables, files])

  const [query, setQuery] = useState('')
  const found = useMemo(() => search(all, query), [all, query])
  const shown = found.slice(0, MOST)
  const searching = query.trim() !== ''
  // The highlighted entry, which Enter runs: the first shown, until an arrow key or the pointer
  // picks another. Kept here because the best match changes with every letter.
  const first = searching ? shown[0]?.entry.value : groups[0]?.entries[0]?.value
  const [picked, setPicked] = useState<string | null>(null)
  const listed = searching ? shown.map((f) => f.entry) : groups.flatMap((g) => g.entries)
  const value = listed.some((entry) => entry.value === picked) ? picked : (first ?? null)

  const choose = (chosen: string): void => {
    const entry = all.find((e) => e.value === chosen)
    onClose()
    if (entry) carryOut(entry.target).catch((err) => console.error(`${chosen} failed:`, err))
  }

  return (
    <DialogContent
      finalFocus={focusBack}
      className="top-[12vh] w-[min(560px,calc(100vw-48px))] translate-y-0 overflow-hidden"
    >
      <DialogTitle className="sr-only">Command palette</DialogTitle>
      {/* The matching is Susun's own (match.ts), so the list only draws what it is given. */}
      <Command
        filter={false}
        query={query}
        onQueryChange={(text) => {
          setQuery(text)
          setPicked(null)
        }}
        value={value}
        onValueChange={setPicked}
        onAction={choose}
      >
        <div
          className="flex h-11 items-center gap-2 border-b border-line px-3 text-muted"
          // Escape closes at once, text or none: the list's own Escape would first clear it.
          onKeyDownCapture={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }}
        >
          <SearchIcon />
          <CommandInput
            autoFocus
            aria-label="Go to a table, saved query or command"
            placeholder="Go to a table, saved query or command…"
          />
        </div>
        {searching && found.length === 0 && (
          <div role="status" className="px-3 py-6 text-center text-muted">
            Nothing matches.
          </div>
        )}
        <CommandList>
          {searching
            ? shown.map(({ entry, ranges }) => (
                <Row key={entry.value} entry={entry} ranges={ranges} />
              ))
            : groups.map((group) => (
                <CommandGroup key={group.label}>
                  <CommandGroupLabel>{group.label}</CommandGroupLabel>
                  {group.entries.map((entry) => (
                    <Row key={entry.value} entry={entry} ranges={NO_RANGES} />
                  ))}
                </CommandGroup>
              ))}
        </CommandList>
        {found.length > MOST && (
          <div className="border-t border-line px-3 py-1.5 text-[12px] text-muted">
            The best {MOST} of {found.length.toLocaleString()}. Type more to narrow them.
          </div>
        )}
      </Command>
    </DialogContent>
  )
}

function Row({
  entry,
  ranges
}: {
  entry: PaletteEntry
  ranges: [number, number][]
}): React.JSX.Element {
  return (
    <CommandItem value={entry.value} label={entry.label}>
      <span className="text-muted">{icon(entry)}</span>
      <span className="min-w-0 truncate">
        {pieces(entry.label, ranges).map((piece, i) =>
          piece.hit ? (
            <strong key={i} className="font-semibold">
              {piece.text}
            </strong>
          ) : (
            piece.text
          )
        )}
      </span>
      <span className="ml-auto shrink-0 pl-4 text-[12px] text-muted">
        {entry.shortcut ?? entry.hint}
      </span>
    </CommandItem>
  )
}
