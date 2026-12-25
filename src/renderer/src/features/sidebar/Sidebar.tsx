import { useState } from 'react'
import {
  AiIcon,
  HistoryIcon,
  ObjectsIcon,
  SavedQueriesIcon,
  SettingsBarIcon,
  TablesIcon
} from '@renderer/components/icons'
import { moveFocus } from '@renderer/components/roving'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui-sdk/tooltip'
import { SidePanel } from '@renderer/components/SidePanel'
import { AgentActivity } from '@renderer/features/agent/AgentActivity'
import { useAgent } from '@renderer/store/agent'
import { useLayout, type SidebarView } from '@renderer/store/layout'
import type { Session } from '@renderer/store/session'
import { ConnectionBar } from './ConnectionBar'
import { History } from './History'
import { ObjectList } from './ObjectList'
import { SavedQueries } from './SavedQueries'
import { TableList } from './TableList'

const VIEWS: { id: SidebarView; label: string; icon: React.JSX.Element }[] = [
  { id: 'tables', label: 'Tables', icon: <TablesIcon /> },
  { id: 'objects', label: 'Views and routines', icon: <ObjectsIcon /> },
  { id: 'saved', label: 'Saved queries', icon: <SavedQueriesIcon /> },
  { id: 'history', label: 'Recent queries', icon: <HistoryIcon /> },
  { id: 'ai', label: 'AI activity', icon: <AiIcon /> }
]

// The workspace's left side: the activity bar, which picks a view (tables, views and routines,
// saved queries, recent queries, AI activity) and has Settings at its foot, the view, and the
// connection bar beneath both. The AI activity button shows a dot when an AI app has done something
// since that view was last open. The views stay mounted while hidden, so each keeps its filter and
// scroll, and the tables aren't fetched again.
export function Sidebar({ session }: { session: Session }): React.JSX.Element {
  const view = useLayout((s) => s.sidebarView)
  const setView = useLayout((s) => s.setSidebarView)
  const aiCount = useAgent((s) => s.count)
  const [aiSeen, setAiSeen] = useState(aiCount)
  if (view === 'ai' && aiSeen !== aiCount) setAiSeen(aiCount)
  const aiNew = aiCount > aiSeen

  return (
    <SidePanel id="sidebar" side="left" resizeLabel="Resize the sidebar" className="select-none">
      <div className="flex min-h-0 flex-1">
        <div className="flex w-11 shrink-0 flex-col border-r border-line pt-1">
          <div
            role="tablist"
            aria-label="Sidebar"
            aria-orientation="vertical"
            onKeyDown={(e) =>
              moveFocus(e, e.currentTarget, '[role=tab]', 'vertical', true)?.click()
            }
            className="flex flex-1 flex-col"
          >
            {VIEWS.map((v) => {
              const selected = v.id === view
              return (
                <Tooltip key={v.id}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        aria-label={v.id === 'ai' && aiNew ? `${v.label} (new)` : v.label}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => setView(v.id)}
                        className={`focus-ring relative flex h-10 w-full items-center justify-center ${
                          selected ? 'text-ink' : 'text-muted hover:text-ink'
                        }`}
                      >
                        {selected && (
                          <span className="absolute inset-y-2 left-0 w-0.5 rounded-r bg-accent" />
                        )}
                        {v.icon}
                        {v.id === 'ai' && aiNew && (
                          <span className="absolute top-2 right-2.5 size-1.5 rounded-full bg-accent" />
                        )}
                      </button>
                    }
                  />
                  <TooltipContent side="right">{v.label}</TooltipContent>
                </Tooltip>
              )
            })}
          </div>
          {/* Off macOS the menu bar, which has Settings too, is hidden until Alt is pressed. */}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label="Settings"
                  onClick={() => void window.api.app.openSettings()}
                  className="focus-ring flex h-10 w-full shrink-0 items-center justify-center text-muted hover:text-ink"
                >
                  <SettingsBarIcon />
                </button>
              }
            />
            <TooltipContent side="right">Settings</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className={view === 'tables' ? 'contents' : 'hidden'}>
            <TableList connectionId={session.connectionId} />
          </div>
          <div className={view === 'objects' ? 'contents' : 'hidden'}>
            <ObjectList connectionId={session.connectionId} />
          </div>
          <div className={view === 'saved' ? 'contents' : 'hidden'}>
            <SavedQueries connectionId={session.connectionId} />
          </div>
          <div className={view === 'history' ? 'contents' : 'hidden'}>
            <History connectionId={session.connectionId} />
          </div>
          <div className={view === 'ai' ? 'contents' : 'hidden'}>
            <AgentActivity />
          </div>
        </div>
      </div>
      <ConnectionBar session={session} />
    </SidePanel>
  )
}
