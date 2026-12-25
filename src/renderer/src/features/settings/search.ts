// The Settings window's sections and what its search looks through. Each item is a setting (or a
// group of them, like the chat's) with words people might search for that its title doesn't have.

import { SETTINGS_SECTIONS, type SettingsSection } from '@shared/types'

export type SectionId = SettingsSection

export const TITLES: Record<SectionId, string> = {
  queries: 'Query tabs',
  updates: 'Updates',
  usage: 'Usage reports',
  aiAccess: 'AI access',
  aiChat: 'AI chat'
}

export type ItemId =
  | 'keepTabs'
  | 'askToSave'
  | 'capitals'
  | 'autoUpdate'
  | 'autoDownload'
  | 'autoInstall'
  | 'version'
  | 'usage'
  | 'aiAccess'
  | 'chat'

interface Item {
  id: ItemId
  section: SectionId
  title: string
  words: string
}

export const ITEMS: readonly Item[] = [
  {
    id: 'keepTabs',
    section: 'queries',
    title: 'Bring tabs back when you connect again',
    words: 'restore reopen keep remember session restart quit relaunch unsaved panes'
  },
  {
    id: 'askToSave',
    section: 'queries',
    title: 'Ask to save a query tab’s SQL before closing it',
    words: 'unsaved prompt file discard quit disconnect window'
  },
  {
    id: 'capitals',
    section: 'queries',
    title: 'Complete keywords in capitals',
    words: 'autocomplete completion suggestions uppercase upper case caps editor select'
  },
  {
    id: 'autoUpdate',
    section: 'updates',
    title: 'Check for updates automatically',
    words: 'github release new version'
  },
  {
    id: 'autoDownload',
    section: 'updates',
    title: 'Download updates automatically',
    words: 'new version release background'
  },
  {
    id: 'autoInstall',
    section: 'updates',
    title: 'Install updates automatically',
    words: 'new version release quit restart update now'
  },
  {
    id: 'version',
    section: 'updates',
    title: 'Version',
    words: 'check now current latest about download install'
  },
  {
    id: 'usage',
    section: 'usage',
    title: 'Share anonymous usage reports',
    words: 'telemetry analytics statistics privacy tracking posthog'
  },
  {
    id: 'aiAccess',
    section: 'aiAccess',
    title: 'Let AI apps on this computer use Susun',
    words: 'mcp model context protocol claude code agent token address server'
  },
  {
    id: 'chat',
    section: 'aiChat',
    title: 'AI chat',
    words:
      'provider api key model anthropic claude openai chatgpt custom ollama address llm assistant'
  }
]

// Lower case, without accents, with curly apostrophes made straight.
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’]/g, "'").toLowerCase()
}

// The items where every word of the query starts a word of their section's title, their own title
// or their words: "telem" finds telemetry, but "api" doesn't find capitals. All of them for an empty
// query.
export function search(query: string): Set<ItemId> {
  const words = plain(query).split(/\s+/).filter(Boolean)
  return new Set(
    ITEMS.filter((item) => {
      const text = plain(`${TITLES[item.section]} ${item.title} ${item.words}`)
      const own = text.split(/[^\p{L}\p{N}']+/u)
      return words.every((word) => own.some((w) => w.startsWith(word)))
    }).map((item) => item.id)
  )
}

// The sections that have one of `found`, in their order.
export function sectionsWith(found: Set<ItemId>): SectionId[] {
  return SETTINGS_SECTIONS.filter((id) => ITEMS.some((i) => i.section === id && found.has(i.id)))
}
