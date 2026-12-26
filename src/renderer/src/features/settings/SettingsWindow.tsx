import { useEffect, useMemo, useState } from 'react'
import type { AgentStatus } from '@shared/agent'
import { isSettingsSection, type Settings, type UpdateState } from '@shared/types'
import { Button, SwapLabel, TextInput } from '@renderer/components/ui'
import { Switch } from '@renderer/components/ui-sdk/switch'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@renderer/components/ui-sdk/tabs'
import { FRAMELESS, IS_MAC } from '@renderer/platform'
import { ChatSettings } from './ChatSettings'
import { TITLES, search, sectionsWith, type ItemId, type SectionId } from './search'
import { USAGE_DETAIL } from '@renderer/features/usage/detail'
import { useUpdates } from '@renderer/store/updates'

// The section the window was opened on (#settings/aiChat), else the first.
function sectionInUrl(): SectionId {
  const asked = location.hash.slice('#settings/'.length)
  return isSettingsSection(asked) ? asked : 'queries'
}

// The Settings window's page (the window's URL ends in #settings). A change applies at once; there
// is no Save button. It follows changes made elsewhere, such as the save prompt's "Don't ask again".
// Its sections are tabs down the left, under a search field that narrows the sections and the
// settings in them (search.ts).
export function SettingsWindow(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const updates = useUpdates((s) => s.state)
  const [agent, setAgent] = useState<AgentStatus | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [usageAvailable, setUsageAvailable] = useState<boolean | null>(null)
  const [query, setQuery] = useState('')
  const [section, setSection] = useState<SectionId>(sectionInUrl)
  const found = useMemo(() => search(query), [query])
  const sections = sectionsWith(found)
  // The section chosen, or while a search leaves it out, the first that matches.
  const active = sections.includes(section) ? section : (sections[0] ?? null)
  const shows = (id: ItemId): boolean => found.has(id)

  useEffect(() => {
    let current = true
    window.api.settings.get().then(
      (loaded) => current && setSettings(loaded),
      (err: Error) => current && setError(err.message)
    )
    const stop = window.api.app.onSettingsChanged(setSettings)
    // Asked for a section while open (the chat panel's Open Settings): show it, as found.
    const stopSection = window.api.app.onSettingsSection((asked) => {
      setQuery('')
      setSection(asked)
    })
    void window.api.usage.available().then((can) => current && setUsageAvailable(can))
    const stopAgent = window.api.app.onAgentChanged(setAgent)
    void window.api.agent.status().then((status) => current && setAgent((now) => now ?? status))
    // Cmd+W closes this window; it has no tabs.
    const stopCommands = window.api.app.onCommand((command) => {
      if (command === 'close-tab') void window.api.app.closeWindow()
    })
    return () => {
      current = false
      stop()
      stopSection()
      stopAgent()
      stopCommands()
    }
  }, [])

  const change = (changes: Partial<Settings>): void => {
    setError(null)
    window.api.settings.set(changes).catch((err: Error) => setError(err.message))
  }

  const copy = (what: string, text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(what)
      setTimeout(() => setCopied((now) => (now === what ? null : now)), 1500)
    })
  }

  return (
    <div className="flex h-full flex-col bg-surface select-none">
      {/* On macOS the title shares the window's top band with the traffic lights. */}
      {FRAMELESS && (
        <h1 className="flex h-10 shrink-0 items-center justify-center font-semibold app-drag">
          Settings
        </h1>
      )}
      <Tabs
        orientation="vertical"
        value={active}
        onValueChange={(value) => value && setSection(value)}
        className="flex min-h-0 flex-1"
      >
        <nav className="flex w-48 shrink-0 flex-col gap-2 border-r border-line px-2 pt-1 pb-3">
          <TextInput
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                setQuery('')
              }
            }}
          />
          <TabsList aria-label="Sections">
            {sections.map((id) => (
              <TabsTab key={id} value={id}>
                {TITLES[id]}
              </TabsTab>
            ))}
          </TabsList>
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto px-6 pt-1 pb-6">
          <TabsPanel value="queries" className="flex flex-col gap-3">
            <h2 className="font-semibold">{TITLES['queries']}</h2>
            {shows('keepTabs') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Bring tabs back when you connect again
                    <span className="mt-0.5 block text-[12px] text-muted">
                      Susun keeps each connection’s open tabs on this computer, with any SQL you
                      haven’t saved, but no results or rows. Turning this off forgets the tabs it
                      has kept.
                    </span>
                  </span>
                  <Switch
                    checked={settings?.keepTabs ?? false}
                    disabled={!settings}
                    onCheckedChange={(checked) => change({ keepTabs: checked })}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
            {shows('askToSave') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Ask to save a query tab’s SQL before closing it
                    <span className="mt-0.5 block text-[12px] text-muted">
                      {settings?.keepTabs === false
                        ? 'Also when disconnecting, closing the window or quitting. When this is off, SQL that isn’t saved to a file is discarded without asking. Changes to a table are always asked about.'
                        : 'Disconnecting, closing the window or quitting doesn’t ask, since the tabs come back. When this is off, closing a tab discards SQL that isn’t saved to a file. Changes to a table are always asked about.'}
                    </span>
                  </span>
                  <Switch
                    checked={settings?.askToSaveQueries ?? false}
                    disabled={!settings}
                    onCheckedChange={(checked) => change({ askToSaveQueries: checked })}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
            {shows('capitals') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Complete keywords in capitals
                    <span className="mt-0.5 block text-[12px] text-muted">
                      Choosing a suggestion writes SELECT rather than select. What you type yourself
                      stays as you typed it.
                    </span>
                  </span>
                  <Switch
                    checked={settings?.capitalizeKeywords ?? false}
                    disabled={!settings}
                    onCheckedChange={(checked) => change({ capitalizeKeywords: checked })}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
          </TabsPanel>
          <TabsPanel value="updates" className="flex flex-col gap-3">
            <h2 className="font-semibold">{TITLES['updates']}</h2>
            {shows('autoUpdate') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Check for updates automatically
                    <span className="mt-0.5 block text-[12px] text-muted">
                      When Susun opens and every few hours, it asks GitHub for the latest version
                      and tells you when there is a new one. Nothing about your connections is sent.
                    </span>
                  </span>
                  <Switch
                    checked={settings?.checkForUpdates === true}
                    disabled={!settings || !updates?.supported}
                    onCheckedChange={(checked) => change({ checkForUpdates: checked })}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
            {shows('autoDownload') && (
              <label className="flex items-start justify-between gap-6">
                <span>
                  Download updates automatically
                  <span className="mt-0.5 block text-[12px] text-muted">
                    When a check finds a new version, Susun downloads it and tells you when it is
                    ready. Off, it asks you first.
                  </span>
                </span>
                <Switch
                  checked={settings?.downloadUpdates === true}
                  disabled={!settings || !updates?.supported}
                  onCheckedChange={(checked) => change({ downloadUpdates: checked })}
                  className="mt-0.5"
                />
              </label>
            )}
            {shows('autoInstall') && (
              <label className="flex items-start justify-between gap-6">
                <span>
                  Install updates automatically
                  <span className="mt-0.5 block text-[12px] text-muted">
                    A downloaded update installs when you quit Susun. Off, it installs only when you
                    choose Update now. Susun never restarts by itself.
                  </span>
                </span>
                <Switch
                  checked={settings?.installUpdates === true}
                  disabled={!settings || !updates?.supported}
                  onCheckedChange={(checked) => change({ installUpdates: checked })}
                  className="mt-0.5"
                />
              </label>
            )}
            {shows('version') && (
              <>
                <div className="flex items-start justify-between gap-6">
                  <span>
                    Susun {updates?.current}
                    <span
                      role="status"
                      className={`mt-0.5 block text-[12px] select-text ${
                        updates?.status === 'error' ? 'text-danger' : 'text-muted'
                      }`}
                    >
                      {updates && describeUpdates(updates, settings)}
                    </span>
                  </span>
                  {updates?.status === 'available' ? (
                    <Button
                      onClick={() => {
                        setError(null)
                        window.api.updates.download().catch((err: Error) => setError(err.message))
                      }}
                    >
                      Download
                    </Button>
                  ) : updates?.status === 'ready' ? (
                    <Button
                      onClick={() => {
                        setError(null)
                        window.api.updates.install().catch((err: Error) => setError(err.message))
                      }}
                    >
                      Update now
                    </Button>
                  ) : (
                    <Button
                      disabled={
                        !updates?.supported ||
                        updates.status === 'checking' ||
                        updates.status === 'preparing'
                      }
                      onClick={() => {
                        setError(null)
                        window.api.updates.check().catch((err: Error) => setError(err.message))
                      }}
                    >
                      Check now
                    </Button>
                  )}
                </div>
              </>
            )}
          </TabsPanel>
          <TabsPanel value="usage" className="flex flex-col gap-3">
            <h2 className="font-semibold">{TITLES['usage']}</h2>
            {shows('usage') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Share anonymous usage reports
                    <span className="mt-0.5 block text-[12px] text-muted">
                      {usageAvailable === false
                        ? 'This copy of Susun sends none: only an installed copy can.'
                        : `${USAGE_DETAIL} Turning this off forgets the id.`}
                    </span>
                  </span>
                  <Switch
                    checked={settings?.usageReports === true}
                    disabled={!settings || !usageAvailable}
                    onCheckedChange={(checked) => change({ usageReports: checked })}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
          </TabsPanel>
          <TabsPanel value="aiAccess" className="flex flex-col gap-3">
            <h2 className="font-semibold">{TITLES['aiAccess']}</h2>
            {shows('aiAccess') && (
              <>
                <label className="flex items-start justify-between gap-6">
                  <span>
                    Let AI apps on this computer use Susun
                    <span className="mt-0.5 block text-[12px] text-muted">
                      An AI app that speaks MCP can then read the database you’re connected to and
                      open tabs, while you watch. Its queries run read-only. It can’t change
                      anything unless you let it ask on a connection, and then only what you run
                      yourself in the window that asks. What it reads goes to that app and its AI
                      provider.
                    </span>
                  </span>
                  <Switch
                    checked={settings?.aiAccess ?? false}
                    disabled={!settings}
                    onCheckedChange={(checked) => change({ aiAccess: checked })}
                    className="mt-0.5"
                  />
                </label>
                {settings?.aiAccess && agent && (
                  <div className="flex flex-col gap-2">
                    <p
                      role="status"
                      className={`text-[12px] select-text ${agent.error ? 'text-danger' : 'text-muted'}`}
                    >
                      {agent.error ??
                        (agent.listening
                          ? `Listening at ${agent.url}, on this computer only. An AI app also needs the token, sent as “Authorization: Bearer” followed by it.`
                          : 'Starting…')}
                    </p>
                    {agent.listening && agent.token && (
                      <div className="flex flex-wrap gap-2">
                        <Button onClick={() => copy('address', agent.url)}>
                          <SwapLabel
                            swapped={copied === 'address'}
                            label="Copy address"
                            other="Copied"
                          />
                        </Button>
                        <Button onClick={() => copy('token', agent.token ?? '')}>
                          <SwapLabel
                            swapped={copied === 'token'}
                            label="Copy token"
                            other="Copied"
                          />
                        </Button>
                        <Button
                          tooltip="A command that adds Susun to Claude Code. Run it in a terminal."
                          onClick={() =>
                            copy(
                              'claude',
                              `claude mcp add --transport http susun ${agent.url} --header "Authorization: Bearer ${agent.token}"`
                            )
                          }
                        >
                          <SwapLabel
                            swapped={copied === 'claude'}
                            label="Copy Claude Code command"
                            other="Copied"
                          />
                        </Button>
                        <Button
                          tooltip="Replaces the token. AI apps set up with the old one can no longer connect."
                          onClick={() => {
                            setError(null)
                            window.api.agent.newToken().catch((err: Error) => setError(err.message))
                          }}
                        >
                          New token
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </TabsPanel>
          <TabsPanel value="aiChat" className="flex flex-col gap-3">
            <h2 className="font-semibold">{TITLES.aiChat}</h2>
            {settings && <ChatSettings settings={settings} change={change} />}
          </TabsPanel>
          {sections.length === 0 && (
            <p role="status" className="pt-1 text-muted">
              No settings match “{query.trim()}”.
            </p>
          )}
          {error && <p className="mt-3 text-[12px] text-danger select-text">{error}</p>}
        </main>
      </Tabs>
    </div>
  )
}

// Where the updater is, in a line under the version.
function describeUpdates(updates: UpdateState, settings: Settings | null): string {
  if (!updates.supported) return 'This copy can’t update itself: it isn’t an installed one.'
  switch (updates.status) {
    case 'checking':
      return 'Checking…'
    case 'available':
      return `${updates.version} is available.`
    case 'downloading':
      return `Downloading ${updates.version}… ${updates.percent}%`
    case 'ready':
      if (!updates.installsOnQuit) return `${updates.version} is ready to install.`
      // macOS already has it, and installs it whatever is chosen since.
      if (IS_MAC && settings?.installUpdates === false) {
        return `${updates.version} still installs when you quit Susun: macOS already has it. Later ones will wait for you.`
      }
      return `${updates.version} is ready, and installs when you quit Susun.`
    case 'preparing':
      return `Preparing ${updates.version}. Susun restarts when it is ready.`
    case 'error':
      return updates.version
        ? `Couldn’t update to ${updates.version}: ${updates.error}`
        : `Couldn’t check for updates: ${updates.error}`
    case 'idle': {
      if (updates.checkedAt === null) return 'Not checked yet.'
      const when = new Date(updates.checkedAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
      return `Up to date. Last checked ${when}.`
    }
  }
}
