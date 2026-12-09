// Claude, through Anthropic's SDK. The conversions between Susun's turns and the API's messages
// are pure. A turn Claude wrote goes back to it exactly as it came (`raw`): its content holds
// thinking blocks only it can read, and must not be rebuilt.
import Anthropic from '@anthropic-ai/sdk'
import type { AgentTool } from '@shared/agent'
import type { AssistantTurn, ChatTurn } from '@shared/chat'

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam
type ContentParam = Anthropic.Beta.Messages.BetaContentBlockParam

const API = 'https://api.anthropic.com'

// Models that may decline a request on policy grounds and can then hand it to another model in
// the same call (the server-side fallback beta). Others don't take the parameter.
const WITH_FALLBACK = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5'
])
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

// Room for a long answer; a model with a lower limit gets its own.
const MAX_TOKENS = 64_000
const MAX_TOKENS_UNKNOWN = 16_000
const limits = new Map<string, number>()

// The client, always with the key the user saved for Susun and Anthropic's own address: never
// credentials or an address from this machine's environment, which the SDK would otherwise use.
function client(key: string, baseUrl: string | undefined): Anthropic {
  return new Anthropic({ apiKey: key, authToken: null, baseURL: baseUrl ?? API })
}

// The conversation as the request's `messages`.
export function toMessages(turns: ChatTurn[]): MessageParam[] {
  return turns.map((turn): MessageParam => {
    if (turn.role === 'user') return { role: 'user', content: turn.text }
    if (turn.role === 'tool') {
      return {
        role: 'user',
        content: turn.results.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.id,
          content: r.content,
          is_error: r.isError
        }))
      }
    }
    if (turn.provider === 'anthropic' && Array.isArray(turn.raw)) {
      return { role: 'assistant', content: turn.raw as ContentParam[] }
    }
    // Another provider's turn, from before the user switched.
    const content: ContentParam[] = []
    if (turn.text) content.push({ type: 'text', text: turn.text })
    for (const call of turn.toolCalls) {
      content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args })
    }
    return { role: 'assistant', content }
  })
}

export function toTools(tools: AgentTool[]): Anthropic.Beta.Messages.BetaTool[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    // Inputs arrive as they are written. The page checks them against the schema (`invalidArgs`).
    eager_input_streaming: true
  }))
}

// The API's finished message as Susun's turn.
export function toTurn(message: Anthropic.Beta.Messages.BetaMessage): AssistantTurn {
  const text = message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
  // A refusal or the token limit can cut a tool call off part-way: never run that turn's tools.
  const stopped =
    message.stop_reason === 'refusal'
      ? ('refusal' as const)
      : message.stop_reason === 'max_tokens'
        ? ('length' as const)
        : undefined
  const toolCalls = stopped
    ? []
    : message.content
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({
          id: b.id,
          name: b.name,
          args:
            b.input && typeof b.input === 'object' && !Array.isArray(b.input)
              ? (b.input as Record<string, unknown>)
              : {}
        }))
  return {
    role: 'assistant',
    text,
    toolCalls,
    provider: 'anthropic',
    raw: message.content,
    ...(stopped && { stopped })
  }
}

// What went wrong, in words for the chat panel.
function failure(err: unknown): Error {
  if (err instanceof Anthropic.APIUserAbortError) return new Error('Stopped.')
  if (err instanceof Anthropic.AuthenticationError) {
    return new Error('Anthropic refused the API key. Check it in Settings.')
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new Error(`This API key may not use that model.\n\n${err.message}`)
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new Error(`Anthropic has no such model. Choose another in Settings.\n\n${err.message}`)
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new Error(`Anthropic says too many requests. Try again in a moment.\n\n${err.message}`)
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new Error('Couldn’t reach Anthropic. Check the internet connection.')
  }
  if (err instanceof Anthropic.APIError) {
    return new Error(`Anthropic answered ${err.status ?? 'with an error'}.\n\n${err.message}`)
  }
  return err instanceof Error ? err : new Error(String(err))
}

// The most output the model allows, asked once per model.
async function maxTokens(api: Anthropic, model: string): Promise<number> {
  const known = limits.get(model)
  if (known) return known
  let limit = MAX_TOKENS_UNKNOWN
  try {
    limit = Math.min(MAX_TOKENS, (await api.models.retrieve(model)).max_tokens ?? limit)
    limits.set(model, limit)
  } catch {
    // Left at the cautious default; the request itself will say what is wrong.
  }
  return limit
}

export interface AnthropicRequest {
  key: string
  model: string
  system: string
  turns: ChatTurn[]
  tools: AgentTool[]
  signal: AbortSignal
  onText: (text: string) => void
  // Another address, for the tests' stand-in.
  baseUrl?: string
}

export async function askAnthropic(request: AnthropicRequest): Promise<AssistantTurn> {
  const api = client(request.key, request.baseUrl)
  try {
    const fallback = WITH_FALLBACK.has(request.model)
    const stream = api.beta.messages.stream(
      {
        model: request.model,
        max_tokens: await maxTokens(api, request.model),
        system: request.system,
        // The tools and the conversation so far are the same from one request to the next.
        cache_control: { type: 'ephemeral' },
        tools: toTools(request.tools),
        messages: toMessages(request.turns),
        ...(fallback && { betas: [FALLBACK_BETA], fallbacks: 'default' as const })
      },
      { signal: request.signal }
    )
    stream.on('text', request.onText)
    return toTurn(await stream.finalMessage())
  } catch (err) {
    throw failure(err)
  }
}

export async function anthropicModels(key: string, baseUrl?: string): Promise<string[]> {
  try {
    const ids: string[] = []
    for await (const model of client(key, baseUrl).models.list()) {
      ids.push(model.id)
      if (model.max_tokens) limits.set(model.id, Math.min(MAX_TOKENS, model.max_tokens))
    }
    return ids
  } catch (err) {
    throw failure(err)
  }
}
