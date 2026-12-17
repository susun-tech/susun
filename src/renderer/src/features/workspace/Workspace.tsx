import { useEffect, useState } from 'react'
import { ChatIcon, PanelRightIcon } from '@renderer/components/icons'
import { MainArea } from '@renderer/components/SidePanel'
import { IconButton } from '@renderer/components/ui'
import { ChatPanel } from '@renderer/features/chat/ChatPanel'
import { ExportStatus } from '@renderer/features/export/ExportStatus'
import { ImportDialog } from '@renderer/features/import/ImportDialog'
import { RowPanel } from '@renderer/features/json-viewer/RowPanel'
import { Palette } from '@renderer/features/palette/Palette'
import { FRAMELESS } from '@renderer/platform'
import { Sidebar } from '@renderer/features/sidebar/Sidebar'
import { UpdateBadge } from '@renderer/features/updates/UpdateBadge'
import { useSession, type Session } from '@renderer/store/session'
import { Panes } from './Panes'
import { useWorkspaceShortcuts } from './shortcuts'

export function Workspace({ session }: { session: Session }): React.JSX.Element {
  const [showRow, setShowRow] = useState(true)
  const [showChat, setShowChat] = useState(false)
  useWorkspaceShortcuts()

  useEffect(
    () =>
      window.api.app.onConnectionChanged(({ connectionId, lost }) => {
        useSession.getState().connectionChanged(connectionId, lost)
      }),
    []
  )

  return (
    // The connection's database type sets the accent colour for the whole workspace.
    <div data-db={session.type} className="flex h-full flex-col">
      {/* The window's top band; on macOS it is the title bar, holding the traffic lights and the
          app's name centred in the window, as a title is (frameless). Elsewhere the system's title
          bar shows the name. The connection's name and menu are in the sidebar's connection bar. */}
      <header className="relative flex h-10 shrink-0 items-center border-b border-line bg-sunken pr-2 pl-3 select-none frameless:app-drag frameless:pl-20">
        {FRAMELESS && (
          <h1 className="pointer-events-none absolute inset-x-0 text-center font-semibold">
            Susun
          </h1>
        )}
        <div className="relative ml-auto flex shrink-0 items-center gap-2 app-no-drag">
          <ExportStatus />
          <UpdateBadge offer />
          <IconButton
            label="AI chat"
            aria-pressed={showChat}
            onClick={() => setShowChat((v) => !v)}
          >
            <ChatIcon />
          </IconButton>
          <IconButton
            label="Row panel"
            aria-pressed={showRow}
            onClick={() => setShowRow((v) => !v)}
          >
            <PanelRightIcon />
          </IconButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <Sidebar session={session} />
        <MainArea className="flex">
          <Panes connectionId={session.connectionId} dbType={session.type} />
        </MainArea>
        {showRow && <RowPanel />}
        {showChat && <ChatPanel />}
      </div>
      <ImportDialog connectionId={session.connectionId} />
      <Palette session={session} />
    </div>
  )
}
