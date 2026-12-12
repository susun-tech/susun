import { useEffect, useRef, useState } from 'react'
import {
  KINDS_OF,
  KIND_LABELS,
  dropObjectSql,
  objectLabel,
  objectTemplate,
  type DbObject,
  type ObjectKind
} from '@shared/objects'
import { PlusIcon, RefreshIcon } from '@renderer/components/icons'
import { moveFocus } from '@renderer/components/roving'
import { IconButton, TextInput } from '@renderer/components/ui'
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem,
  MenuSeparator
} from '@renderer/components/ui-sdk/menu'
import { useSession } from '@renderer/store/session'
import { useTabs } from '@renderer/store/tabs'

type Loaded = { objects: DbObject[] } | { error: string }

const ITEM = 'button[data-object]'

// One word for an object, as menus and dialogs name it.
const KIND_WORDS: Record<ObjectKind, string> = {
  view: 'view',
  'materialized view': 'materialized view',
  function: 'function',
  procedure: 'procedure',
  trigger: 'trigger',
  event: 'event'
}

function fullName(object: DbObject): string {
  return object.schema ? `${object.schema}.${objectLabel(object)}` : objectLabel(object)
}

async function openObject(connectionId: string, object: DbObject): Promise<void> {
  try {
    useTabs.getState().openQuery(undefined, await window.api.db.objectSql(connectionId, object))
  } catch (err) {
    await window.api.dialog.showError(`Couldn’t open “${fullName(object)}”`, (err as Error).message)
  }
}

async function dropObject(
  connectionId: string,
  type: Parameters<typeof dropObjectSql>[0],
  object: DbObject,
  dropped: () => void
): Promise<void> {
  const word = KIND_WORDS[object.kind]
  const confirmed = await window.api.dialog.confirm(
    `Drop the ${word} “${fullName(object)}”?`,
    'This can’t be undone.',
    `Drop ${word}`
  )
  if (!confirmed) return
  try {
    await window.api.db.query(connectionId, dropObjectSql(type, object))
    dropped()
  } catch (err) {
    await window.api.dialog.showError(`Couldn’t drop “${fullName(object)}”`, (err as Error).message)
  }
}

// The sidebar's Views and routines view: the database's views, functions, procedures, triggers
// and events, by kind (those it has). Clicking one opens a query tab with the script that edits
// it: run, it replaces the object. A kind's + opens a template for a new one.
export function ObjectList({ connectionId }: { connectionId: string }): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [reloads, setReloads] = useState(0)
  const [filter, setFilter] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const type = useSession((s) => s.session?.type ?? 'postgres')
  const reconnects = useSession((s) => s.reconnects)
  const schemaChanges = useSession((s) => s.schemaChanges)

  useEffect(() => {
    let current = true
    window.api.db.listObjects(connectionId).then(
      (objects) => current && setLoaded({ objects }),
      (err: Error) => current && setLoaded({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, reloads, reconnects, schemaChanges])

  const objects = loaded && 'objects' in loaded ? loaded.objects : []
  const needle = filter.trim().toLowerCase()
  const shown = needle ? objects.filter((o) => fullName(o).toLowerCase().includes(needle)) : objects
  const firstItem = shown[0]
  const reload = (): void => setReloads((n) => n + 1)

  return (
    <section aria-label="Views and routines" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 gap-1 px-2 pt-2 pb-1">
        <TextInput
          aria-label="Filter views and routines"
          placeholder="Filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown') return
            e.preventDefault()
            list.current?.querySelector<HTMLElement>(`${ITEM}[tabindex="0"]`)?.focus()
          }}
        />
        <IconButton label="Reload views and routines" onClick={reload}>
          <RefreshIcon />
        </IconButton>
      </div>
      <div
        ref={list}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLElement && e.target.matches(ITEM)) {
            moveFocus(e, e.currentTarget, ITEM, 'vertical')
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto pb-2"
      >
        {loaded === null && <p className="px-3 text-[12px] text-muted">Loading…</p>}
        {loaded && 'error' in loaded && (
          <p className="px-3 text-[12px] text-danger select-text">{loaded.error}</p>
        )}
        {KINDS_OF[type].map((kind) => {
          const ofKind = shown.filter((o) => o.kind === kind)
          if (needle && ofKind.length === 0) return null
          return (
            <div key={kind} className="mb-1">
              <div className="flex h-7 items-center gap-1.5 pr-1 pl-3">
                <h2 className="text-[11px] font-semibold tracking-wide text-muted uppercase">
                  {KIND_LABELS[kind]}
                </h2>
                {loaded && 'objects' in loaded && (
                  <span className="rounded-full bg-ink/10 px-1.5 text-[11px] text-muted tabular-nums">
                    {ofKind.length}
                  </span>
                )}
                <IconButton
                  label={`New ${KIND_WORDS[kind]}`}
                  className="ml-auto"
                  onClick={() =>
                    useTabs.getState().openQuery(undefined, objectTemplate(type, kind))
                  }
                >
                  <PlusIcon />
                </IconButton>
              </div>
              <ul aria-label={KIND_LABELS[kind]}>
                {ofKind.map((object) => (
                  <li key={`${object.schema ?? ''}.${objectLabel(object)}.${object.table ?? ''}`}>
                    <Menu>
                      <MenuContextTrigger
                        render={<button type="button" />}
                        data-object
                        tabIndex={object === firstItem ? 0 : -1}
                        title={
                          object.table ? `${fullName(object)} on ${object.table}` : fullName(object)
                        }
                        onClick={() => void openObject(connectionId, object)}
                        className="focus-ring flex h-6 w-full items-center gap-1.5 pr-3 pl-3 text-left hover:bg-surface/70 data-open:bg-surface/70"
                      >
                        <span className="truncate">
                          {object.schema && <span className="text-muted">{object.schema}.</span>}
                          {objectLabel(object)}
                        </span>
                        {object.table && (
                          <span className="ml-auto shrink-0 truncate text-[11px] text-muted">
                            {object.table}
                          </span>
                        )}
                      </MenuContextTrigger>
                      <MenuContent aria-label={`${objectLabel(object)} ${KIND_WORDS[kind]}`}>
                        <MenuItem onSelect={() => void openObject(connectionId, object)}>
                          Open SQL
                        </MenuItem>
                        <MenuItem
                          onSelect={() =>
                            void navigator.clipboard.writeText(object.name).catch(() => {})
                          }
                        >
                          Copy name
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem
                          destructive
                          onSelect={() => void dropObject(connectionId, type, object, reload)}
                        >
                          Drop {KIND_WORDS[kind]}…
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </section>
  )
}
