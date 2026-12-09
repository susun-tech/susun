// A chat provider that speaks OpenAI's chat completions format: OpenAI itself, and the many
// servers that copy it (xAI, OpenRouter, Ollama, ...). Written against the wire format, with no
// SDK, so that any of them works. The conversions and the stream reader are pure.
import type { AgentTool } from '@shared/agent'
import type { AssistantTurn, ChatProvider, ChatToolCall, ChatTurn } from '@shared/chat'

type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: WireToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface WireToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

// The conversation as the request's `messages`.
export function toMessages(system: string, turns: ChatTurn[]): Message[] {
  const messages: Message[] = [{ role: 'system', content: system }]
  for (const turn of turns) {
    if (turn.role === 'user') messages.push({ role: 'user', content: turn.text })
    else if (turn.role === 'tool') {
      for (const r of turn.results) {
        messages.push({ role: 'tool', tool_call_id: r.id, content: r.content })
      }
    } else {
      messages.push({
        role: 'assistant',
        content: turn.text || null,
        ...(turn.toolCalls.length > 0 && {
          tool_calls: turn.toolCalls.map((c) => ({
            id: c.id,
            type: 'function' as const,
            function: { name: c.name, arguments: JSON.stringify(c.args) }
          }))
        })
      })
    }
  }
  return messages
}

export function toTools(tools: AgentTool[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema }
  }))
}

// Puts a streamed answer together from its chunks (each the JSON after `data: `).
export class Answer {
  private text = ''
  private calls: { id: string; name: string; json: string }[] = []
  private finish: string | null = null

  // Takes one chunk and returns the text it added, for showing as it arrives.
  add(chunk: unknown): string {
    const choice = (chunk as { choices?: unknown[] } | null)?.choices?.[0] as
      | {
          delta?: {
            content?: string | null
            tool_calls?: {
              index?: number
              id?: string
              function?: { name?: string; arguments?: string }
            }[]
          }
          finish_reason?: string | null
        }
      | undefined
    if (!choice) return ''
    if (choice.finish_reason) this.finish = choice.finish_reason
    for (const part of choice.delta?.tool_calls ?? []) {
      const at = part.index ?? this.calls.length - (part.id ? 0 : 1)
      const call = (this.calls[at] ??= { id: '', name: '', json: '' })
      if (part.id) call.id = part.id
      if (part.function?.name) call.name += part.function.name
      if (part.function?.arguments) call.json += part.function.arguments
    }
    const added = choice.delta?.content ?? ''
    this.text += added
    return added
  }

  // The finished turn. Arguments that aren't a JSON object mean the answer was cut off or the
  // model wrote nonsense: the call is kept with none, for its tool to refuse.
  turn(provider: ChatProvider): AssistantTurn {
    const toolCalls = this.calls
      .filter((c) => c.name)
      .map((c, i): ChatToolCall => {
        let args: Record<string, unknown> = {}
        try {
          const parsed: unknown = JSON.parse(c.json || '{}')
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>
          }
        } catch {
          // Left empty.
        }
        return { id: c.id || `call_${i}`, name: c.name, args }
      })
    const cut = this.finish === 'length'
    return {
      role: 'assistant',
      text: this.text,
      // A call cut off part-way would run on half its arguments.
      toolCalls: cut ? [] : toolCalls,
      provider,
      ...(cut && { stopped: 'length' as const }),
      ...(this.finish === 'content_filter' && { stopped: 'refusal' as const })
    }
  }
}

// Reads a server-sent event stream's `data:` lines as they arrive, as parsed JSON.
export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true })
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      try {
        yield JSON.parse(data)
      } catch {
        // A line that isn't JSON (a keep-alive comment some servers send) is skipped.
      }
    }
  }
}

// The address requests go to, from what the user typed: with or without a trailing slash.
export function endpoint(baseUrl: string, path: string): string {
  const url = new URL(baseUrl.trim())
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The address must start with https:// or http://')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${path}`
}

// What a failed request says, from the body most of these servers send.
async function failure(response: Response): Promise<Error> {
  const body = await response.text().catch(() => '')
  let message = body.slice(0, 500)
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string }
    const inner = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message
    if (inner) message = inner
  } catch {
    // Not JSON: the text itself.
  }
  const what =
    response.status === 401
      ? 'The provider refused the API key.'
      : response.status === 429
        ? 'The provider says too many requests, or the account is out of credit.'
        : `The provider answered ${response.status}.`
  return new Error(message ? `${what}\n\n${message}` : what)
}

export interface OpenAiRequest {
  provider: ChatProvider
  baseUrl: string
  key: string | null
  model: string
  system: string
  turns: ChatTurn[]
  tools: AgentTool[]
  signal: AbortSignal
  onText: (text: string) => void
  fetch: typeof fetch
}

export async function askOpenAi(request: OpenAiRequest): Promise<AssistantTurn> {
  const response = await request.fetch(endpoint(request.baseUrl, '/chat/completions'), {
    method: 'POST',
    signal: request.signal,
    headers: {
      'Content-Type': 'application/json',
      ...(request.key && { Authorization: `Bearer ${request.key}` })
    },
    body: JSON.stringify({
      model: request.model,
      messages: toMessages(request.system, request.turns),
      tools: toTools(request.tools),
      stream: true
    })
  })
  if (!response.ok || !response.body) throw await failure(response)
  const answer = new Answer()
  for await (const chunk of events(response.body)) {
    const text = answer.add(chunk)
    if (text) request.onText(text)
  }
  return answer.turn(request.provider)
}

// The ids of the models the server offers, for the Settings window's list.
export async function openAiModels(
  baseUrl: string,
  key: string | null,
  fetcher: typeof fetch
): Promise<string[]> {
  const response = await fetcher(endpoint(baseUrl, '/models'), {
    headers: key ? { Authorization: `Bearer ${key}` } : {}
  })
  if (!response.ok) throw await failure(response)
  const { data } = (await response.json()) as { data?: { id?: unknown }[] }
  return (data ?? [])
    .map((m) => m.id)
    .filter((id): id is string => typeof id === 'string')
    .sort()
}
