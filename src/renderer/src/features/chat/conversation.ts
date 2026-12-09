import { AGENT_TOOLS, type AgentCall, type AgentResult } from '@shared/agent'
import {
  invalidArgs,
  type AssistantTurn,
  type ChatToolCall,
  type ChatToolResult,
  type ChatTurn
} from '@shared/chat'

// The chat's loop: send the conversation, carry out the tools the model asks for, send their
// results, until it answers without asking for any. Pure but for what it is given, so it is
// unit-tested with a stand-in model.

// A model that keeps asking for tools is stopped after this many requests for one message.
export const MAX_STEPS = 25

export interface Loop {
  // The model's next turn for the conversation so far.
  send: (turns: ChatTurn[]) => Promise<AssistantTurn>
  // Carries out one tool call where the user sees it.
  carryOut: (call: AgentCall) => Promise<AgentResult>
  // Each turn as it is added: the model's, and its tools' results.
  push: (turn: ChatTurn) => void
  stopped: () => boolean
}

// One call's result as the model reads it. Arguments are checked here: the model's provider
// doesn't check what it streams.
export async function runTool(
  call: ChatToolCall,
  carryOut: Loop['carryOut']
): Promise<ChatToolResult> {
  const fail = (content: string): ChatToolResult => ({
    id: call.id,
    name: call.name,
    content,
    isError: true
  })
  const tool = AGENT_TOOLS.find((t) => t.name === call.name)
  if (!tool) return fail(`There is no tool named ${call.name}.`)
  const wrong = invalidArgs(tool, call.args)
  if (wrong) return fail(wrong)
  const result = await carryOut({ id: call.id, tool: call.name, args: call.args })
  if (!result.ok) return fail(result.error)
  return { id: call.id, name: call.name, content: JSON.stringify(result.value), isError: false }
}

// Runs the loop from a conversation that ends in the user's message. Returns why it ended when
// that wasn't the model finishing.
export async function converse(
  turns: ChatTurn[],
  loop: Loop
): Promise<'done' | 'stopped' | 'steps'> {
  const all = [...turns]
  const add = (turn: ChatTurn): void => {
    all.push(turn)
    loop.push(turn)
  }
  for (let step = 0; step < MAX_STEPS; step++) {
    if (loop.stopped()) return 'stopped'
    const turn = await loop.send(all)
    add(turn)
    if (turn.toolCalls.length === 0) return 'done'
    const results: ChatToolResult[] = []
    for (const call of turn.toolCalls) {
      // Every call gets an answer, or the provider refuses the conversation from then on.
      results.push(
        loop.stopped()
          ? { id: call.id, name: call.name, content: 'The user stopped this.', isError: true }
          : await runTool(call, loop.carryOut)
      )
    }
    add({ role: 'tool', results })
  }
  return 'steps'
}
