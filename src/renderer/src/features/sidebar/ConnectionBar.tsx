import { useState } from 'react'
import type { SavedAccount, SavedConnection } from '@shared/types'
import {
  AccountIcon,
  DisconnectedIcon,
  LinkIcon,
  PencilIcon,
  PowerIcon,
  ServerIcon,
  RefreshIcon,
  SwitchIcon
} from '@renderer/components/icons'
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger
} from '@renderer/components/ui-sdk/menu'
import { DbMark } from '@renderer/components/ui'
import { DB_LABELS } from '@renderer/features/connect/draft'
import {
  disconnect,
  editConnection,
  reconnect,
  showAllConnections,
  switchAccount,
  switchConnection
} from '@renderer/features/workspace/connection'
import { useSession, type Session } from '@renderer/store/session'
import { useTabs } from '@renderer/store/tabs'

// How many saved connections Switch connection lists.
const RECENT = 6

// The other saved connections, most recently used first (then by name, for those never used).
function recentConnections(saved: SavedConnection[], currentId?: string): SavedConnection[] {
  return saved
    .filter((c) => c.id !== currentId)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))
    .slice(0, RECENT)
}

// The bottom of the sidebar: the connection's name and type (or, for one with several accounts, the
// account's user name), or that it has been lost. Clicking it opens a menu above it (UI SDK's
// Menu) to disconnect, edit the connection, switch to another of its accounts or another
// saved connection or, once lost, reconnect. A lost connection isn't an alarm, since a server may
// close idle ones as a matter of course, and it reconnects when next used.
export function ConnectionBar({ session }: { session: Session }): React.JSX.Element {
  // The other saved connections, read each time the menu opens.
  const [others, setOthers] = useState<SavedConnection[] | null>(null)
  // This saved connection, for its accounts, read along with the others.
  const [current, setCurrent] = useState<SavedConnection | null>(null)
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const lost = useSession((s) => s.lost)

  const onReconnect = (): void => {
    setReconnecting(true)
    void reconnect().finally(() => setReconnecting(false))
  }

  const onSwitchAccount = (account: SavedAccount): void => {
    setSwitchingTo(`${session.name} as ${account.user || 'another account'}`)
    void switchAccount(account).finally(() => setSwitchingTo(null))
  }

  const onSwitchConnection = (target: SavedConnection): void => {
    setSwitchingTo(target.name)
    void switchConnection(target).finally(() => setSwitchingTo(null))
  }

  const loadOthers = (): void => {
    window.api.connections.list().then(
      (saved) => {
        setOthers(recentConnections(saved, session.savedId))
        setCurrent(saved.find((c) => c.id === session.savedId) ?? null)
      },
      (err: Error) => {
        console.error('listing saved connections failed:', err.message)
        setOthers([])
      }
    )
  }

  // With several accounts, which one it is matters more than the type, which its colour shows.
  const accountUser =
    session.config.type !== 'sqlite' && (session.accountCount ?? 0) > 1 ? session.config.user : ''
  const accounts = current && current.accounts.length > 1 ? current.accounts : null

  return (
    <Menu onOpenChange={(open) => open && loadOthers()}>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={`Connection: ${session.name}, ${lost ? 'disconnected' : DB_LABELS[session.type]}`}
            title={
              lost
                ? `The connection to ${session.detail} was lost. It reconnects when next used.`
                : session.detail
            }
            className="focus-ring flex h-9 w-full shrink-0 items-center gap-2 border-t border-line px-3 text-left hover:bg-ink/5 data-open:bg-ink/5"
          >
            <span className={lost ? 'text-muted' : 'text-accent'}>
              {lost ? <DisconnectedIcon /> : <LinkIcon />}
            </span>
            <span className="min-w-0 flex-1 truncate font-semibold">
              {switchingTo ? `Connecting to ${switchingTo}…` : session.name}
            </span>
            <span className="max-w-[45%] shrink-0 truncate text-[12px] text-muted">
              {reconnecting
                ? 'Reconnecting…'
                : lost
                  ? 'Disconnected'
                  : accountUser || DB_LABELS[session.type]}
            </span>
          </button>
        }
      />
      <MenuContent
        side="top"
        align="start"
        sideOffset={4}
        aria-label="Connection"
        className="w-(--anchor-width)"
      >
        {lost && (
          <MenuItem disabled={reconnecting} onSelect={onReconnect}>
            <RefreshIcon />
            Reconnect
          </MenuItem>
        )}
        <MenuItem onSelect={() => void disconnect()}>
          <PowerIcon />
          Disconnect
        </MenuItem>
        <MenuItem onSelect={() => void editConnection()}>
          <PencilIcon />
          Edit connection
        </MenuItem>
        <MenuItem onSelect={() => useTabs.getState().openServer()}>
          <ServerIcon />
          Server tools
        </MenuItem>
        {accounts && (
          <MenuSub>
            <MenuSubTrigger>
              <AccountIcon />
              Switch account
            </MenuSubTrigger>
            <MenuSubContent aria-label="Switch account">
              <MenuRadioGroup
                value={session.accountId ?? null}
                onValueChange={(id) => {
                  const account = accounts.find((a) => a.id === id)
                  if (account && id !== session.accountId) onSwitchAccount(account)
                }}
              >
                {accounts.map((a) => (
                  <MenuRadioItem
                    key={a.id}
                    value={a.id}
                    closeOnSelect
                    disabled={switchingTo !== null}
                  >
                    <span className="truncate">{a.user || 'No user name'}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
        )}
        <MenuSub>
          <MenuSubTrigger>
            <SwitchIcon />
            Switch connection
          </MenuSubTrigger>
          <MenuSubContent aria-label="Switch connection">
            <MenuGroup>
              <MenuGroupLabel>Recent connections</MenuGroupLabel>
              {others?.map((c) => (
                <MenuItem
                  key={c.id}
                  disabled={switchingTo !== null}
                  onSelect={() => onSwitchConnection(c)}
                >
                  <DbMark type={c.config.type} className="mx-1" />
                  <span className="truncate">{c.name}</span>
                </MenuItem>
              ))}
              {others?.length === 0 && <MenuItem disabled>No other saved connections</MenuItem>}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem onSelect={() => void showAllConnections()}>All connections…</MenuItem>
          </MenuSubContent>
        </MenuSub>
      </MenuContent>
    </Menu>
  )
}
