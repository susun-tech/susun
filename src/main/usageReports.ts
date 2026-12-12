// Anonymous usage reports (usage.ts) with PostHog's client, the `usageReports` setting and the id
// kept in susun.db. Off until the user says yes to the first launch's question, or turns them on
// in Settings; PostHog's client isn't even made before then.
import { randomUUID } from 'node:crypto'
import { app, net } from 'electron'
import { PostHog } from 'posthog-node'
import { getSettings, onSettingsChanged } from './settings'
import { store } from './store'
import { createUsage, USAGE_HOST, USAGE_TOKEN } from './usage'

// SUSUN_USAGE_URL sends the reports to a stand-in server, in a build that isn't packaged (the
// end-to-end test uses it). A packaged build ignores it, and a build from source reports nowhere
// else, so developing Susun isn't counted as using it.
const TEST_HOST = app.isPackaged ? undefined : process.env['SUSUN_USAGE_URL']
const HOST = TEST_HOST ?? USAGE_HOST
const TOKEN = TEST_HOST ? 'test' : app.isPackaged ? USAGE_TOKEN : ''

// The settings table's row for this copy's id. It isn't a setting, so no page ever reads it.
const ID_KEY = 'usageId'

// Whether this copy can report at all. When it can't, nothing asks and Settings says so.
export function usageAvailable(): boolean {
  return TOKEN !== ''
}

export function startUsage(): void {
  if (!usageAvailable()) return
  const usage = createUsage({
    connect: () =>
      new PostHog(TOKEN, {
        host: HOST,
        // A desktop app, not a server.
        isServer: false,
        // Chromium's network stack, so the system's proxy settings apply.
        fetch: (url, options) => net.fetch(url, options),
        // One event a start: send it at once, and don't keep a timer going.
        flushAt: 1,
        flushInterval: 0
      }),
    id: {
      get: () => {
        const row = store().prepare('select value from settings where key = ?').get(ID_KEY) as
          { value: string } | undefined
        const id: unknown = row ? JSON.parse(row.value) : null
        return typeof id === 'string' ? id : null
      },
      set: (id) => {
        store()
          .prepare(
            'insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value'
          )
          .run(ID_KEY, JSON.stringify(id))
      },
      clear: () => void store().prepare('delete from settings where key = ?').run(ID_KEY)
    },
    newId: randomUUID,
    version: app.getVersion(),
    platform: `${process.platform}-${process.arch}`
  })
  usage.set(getSettings().usageReports === true)
  onSettingsChanged((settings) => usage.set(settings.usageReports === true))
}
