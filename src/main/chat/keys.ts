// The chat providers' API keys, kept encrypted with safeStorage in the secrets table like a saved
// password. Only the main process reads them: a page learns which providers have one.
import { safeStorage } from 'electron'
import { CHAT_PROVIDERS, type ChatKeys, type ChatProvider } from '@shared/chat'
import { store } from '../store'

const name = (provider: ChatProvider): string => `chatKey:${provider}`

export async function chatKey(provider: ChatProvider): Promise<string | null> {
  const row = store().prepare('select value from secrets where key = ?').get(name(provider)) as
    { value: Buffer } | undefined
  if (!row) return null
  try {
    return (await safeStorage.decryptStringAsync(row.value)).result
  } catch {
    // The keychain entry was reset: the key can't be read, so it is as if none was saved.
    return null
  }
}

export async function chatKeys(): Promise<ChatKeys> {
  const keys = { anthropic: false, openai: false, custom: false }
  for (const { id } of CHAT_PROVIDERS) keys[id] = (await chatKey(id)) !== null
  return keys
}

// Saves the provider's key, or with null or nothing but spaces, forgets it.
export async function setChatKey(provider: ChatProvider, key: string | null): Promise<void> {
  const trimmed = key?.trim()
  if (!trimmed) {
    store().prepare('delete from secrets where key = ?').run(name(provider))
    return
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('An API key needs a system keychain to be kept in, and none is available.')
  }
  store()
    .prepare(
      'insert into secrets (key, value) values (?, ?) on conflict (key) do update set value = excluded.value'
    )
    .run(name(provider), await safeStorage.encryptStringAsync(trimmed))
}
