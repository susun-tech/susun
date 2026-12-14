// electron-builder's artifactBuildCompleted hook (electron-builder.yml): notarizes and staples each
// disk image once it is built and signed (`dmg.sign`); electron-builder notarizes only the app
// inside. Uses the credentials the app's notarization does, and skips the image without them.
import { notarize } from '@electron/notarize'

type Event = { file: string }

type Credentials =
  { appleId: string; appleIdPassword: string; teamId: string } | { keychainProfile: string }

function credentials(): Credentials | null {
  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID, APPLE_KEYCHAIN_PROFILE } =
    process.env
  if (APPLE_ID && APPLE_APP_SPECIFIC_PASSWORD && APPLE_TEAM_ID) {
    return {
      appleId: APPLE_ID,
      appleIdPassword: APPLE_APP_SPECIFIC_PASSWORD,
      teamId: APPLE_TEAM_ID
    }
  }
  if (APPLE_KEYCHAIN_PROFILE) return { keychainProfile: APPLE_KEYCHAIN_PROFILE }
  return null
}

export default async function notarizeDmg({ file }: Event): Promise<void> {
  if (!file.endsWith('.dmg')) return
  const given = credentials()
  if (!given) {
    console.log(`  • skipped notarizing ${file}: no Apple credentials`)
    return
  }
  // Notarizes, waits for Apple's answer, then staples the ticket to the image.
  await notarize({ tool: 'notarytool', appPath: file, ...given })
  console.log(`  • notarized and stapled ${file}`)
}
