// The chat panel's model requests. A page sends the conversation so far and gets the model's next
// turn back, its text also arriving piece by piece as it is written (`app:chatDelta`). The page
// carries out the tools the turn asks for and sends the conversation again. The provider and
// model are settings; the key never leaves this process.
import { app, BrowserWindow, net, type WebContents } from 'electron'
import { AGENT_TOOLS } from '@shared/agent'
import type { AppEvents } from '@shared/api'
import {
  systemPrompt,
  type AssistantTurn,
  type ChatContext,
  type ChatDelta,
  type ChatKeys,
  type ChatProvider,
  type ChatTurn
} from '@shared/chat'
import { getSettings } from '../settings'
import { anthropicModels, askAnthropic } from './anthropic'
import { chatKey, chatKeys, setChatKey } from './keys'
import { askOpenAi, openAiModels } from './openai'

const OPENAI = 'https://api.openai.com/v1'
// A build that isn't packaged can send Claude's requests elsewhere: the tests' stand-in.
const ANTHROPIC_URL = (!app.isPackaged && process.env['SUSUN_ANTHROPIC_URL']) || undefined

const fetcher: typeof fetch = (input, init) => net.fetch(input as string, init)

// The requests under way, by the id their page gave them.
const running = new Map<string, AbortController>()

function model(provider: ChatProvider): string {
  const settings = getSettings()
  const model =
    provider === 'anthropic'
      ? settings.chatModelAnthropic
      : provider === 'openai'
        ? settings.chatModelOpenai
        : settings.chatModelCustom
  if (!model.trim()) throw new Error('No model is chosen. Choose one in Settings, under AI chat.')
  return model.trim()
}

function customUrl(): string {
  const url = getSettings().chatBaseUrl.trim()
  if (!url) throw new Error('The custom provider has no address. Add it in Settings.')
  return url
}

async function needKey(provider: ChatProvider): Promise<string> {
  const key = await chatKey(provider)
  if (!key) throw new Error('No API key is saved for this provider. Add one in Settings.')
  return key
}

export async function sendChat(
  sender: WebContents,
  id: string,
  turns: ChatTurn[],
  context: ChatContext
): Promise<AssistantTurn> {
  const provider = getSettings().chatProvider
  const abort = new AbortController()
  running.set(id, abort)
  const channel: keyof AppEvents = 'app:chatDelta'
  const onText = (text: string): void => {
    if (!sender.isDestroyed()) sender.send(channel, { id, text } satisfies ChatDelta)
  }
  const common = {
    model: model(provider),
    system: systemPrompt(context),
    turns,
    tools: AGENT_TOOLS,
    signal: abort.signal,
    onText
  }
  try {
    if (provider === 'anthropic') {
      return await askAnthropic({
        ...common,
        key: await needKey(provider),
        baseUrl: ANTHROPIC_URL
      })
    }
    return await askOpenAi({
      ...common,
      provider,
      baseUrl: provider === 'openai' ? OPENAI : customUrl(),
      // A custom server (one on this computer, say) may need no key.
      key: provider === 'openai' ? await needKey(provider) : await chatKey(provider),
      fetch: fetcher
    })
  } catch (err) {
    if (abort.signal.aborted) throw new Error('Stopped.')
    throw err
  } finally {
    running.delete(id)
  }
}

export function cancelChat(id: string): void {
  running.get(id)?.abort()
}

export async function chatModels(provider: ChatProvider): Promise<string[]> {
  if (provider === 'anthropic') return anthropicModels(await needKey(provider), ANTHROPIC_URL)
  if (provider === 'openai') {
    const ids = await openAiModels(OPENAI, await needKey(provider), fetcher)
    // OpenAI lists everything it serves; these aren't for chat.
    const other = /embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcribe|sora/
    return ids.filter((id) => !other.test(id))
  }
  return openAiModels(customUrl(), await chatKey(provider), fetcher)
}

export { chatKeys }

// Saves or forgets a provider's key, and tells every window which providers have one now.
export async function saveChatKey(provider: ChatProvider, key: string | null): Promise<ChatKeys> {
  await setChatKey(provider, key)
  const keys = await chatKeys()
  const channel: keyof AppEvents = 'app:chatKeysChanged'
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, keys)
  return keys
}
