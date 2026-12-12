// Anonymous usage reports, apart from Electron so it can be tested: while the user has them on, one
// event each time the app starts, saying that a copy of this version on this kind of system was
// opened. That is all there is: nothing here knows about connections, queries or data, so nothing
// about them can be sent. usageReports.ts gives it PostHog's client, the setting and where the id
// is kept.

// PostHog's EU cloud (Frankfurt), the user's choice.
export const USAGE_HOST = 'https://eu.i.posthog.com'
// The PostHog project's token. It only lets events be written, and PostHog means it to be public.
// Were it empty, reports would be unavailable and nothing would ask about them.
export const USAGE_TOKEN = 'phc_C6oif7HTNLMDHZB6M5ofCrvB46zBWgyPehEGkNdUuhna'

export const OPENED = 'app opened'

// What is sent. PostHog's library adds its own name and version, and PostHog the country it
// works out from the address the request came from.
export interface UsageEvent {
  // This copy's random id.
  distinctId: string
  event: typeof OPENED
  properties: {
    app_version: string
    // Like `darwin-arm64`.
    platform: string
  }
  // No profile of a person is kept for the id.
  options: { process_person_profile: false }
  // PostHog's server library leaves the country out unless told not to.
  disableGeoip: false
}

// The part of PostHog's client this uses.
export interface UsageClient {
  capture(event: UsageEvent): void
  // Sends what is waiting. Never rejects here: a report that can't be sent is dropped.
  flush(): Promise<unknown>
  shutdown(): Promise<unknown>
}

export interface Usage {
  // Follows the setting. Turning reports on sends the event for this start; turning them off
  // forgets this copy's id, so turning them on again counts as another copy.
  set(on: boolean): void
}

export function createUsage(options: {
  // Called only once reports are on, so nothing of PostHog's runs before then.
  connect: () => UsageClient
  id: { get(): string | null; set(id: string): void; clear(): void }
  newId: () => string
  version: string
  platform: string
}): Usage {
  let client: UsageClient | null = null

  return {
    set(on) {
      if (on === (client !== null)) return
      if (!on) {
        void client?.shutdown().catch(() => undefined)
        client = null
        options.id.clear()
        return
      }
      let id = options.id.get()
      if (!id) {
        id = options.newId()
        options.id.set(id)
      }
      client = options.connect()
      client.capture({
        distinctId: id,
        event: OPENED,
        properties: {
          app_version: options.version,
          platform: options.platform
        },
        options: { process_person_profile: false },
        disableGeoip: false
      })
      void client.flush().catch(() => undefined)
    }
  }
}
