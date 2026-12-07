// Help > Send Feedback…: posts what the user typed to the website's endpoint, with which product
// and client it is from. Nothing is sent until the user presses Send, and nothing about their
// connections or queries goes with it. No Electron here, so it can be unit-tested.
import type { FeedbackDetails, FeedbackInput } from '@shared/types'

export const FEEDBACK_URL = 'https://susun.tech/api/feedback'
// The endpoint's own limits.
export const MIN_MESSAGE = 10
export const MAX_MESSAGE = 5000
const MAX_EMAIL = 254
const TIMEOUT_MS = 15_000

// What is posted. The endpoint refuses a field it doesn't know.
export interface FeedbackBody {
  product: 'susun'
  client: 'desktop'
  version: string
  platform: string
  message: string
  email?: string
}

// The part of `fetch` this uses.
export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<{ status: number; json: () => Promise<unknown> }>

// The body for what the user typed. Throws, saying what to change, if the endpoint would refuse it.
export function feedbackBody(input: FeedbackInput, details: FeedbackDetails): FeedbackBody {
  const message = input.message.trim()
  const email = input.email.trim()
  if (message.length < MIN_MESSAGE) throw new Error('Write a little more first.')
  if (message.length > MAX_MESSAGE) {
    throw new Error(`That is ${message.length} characters: the most is ${MAX_MESSAGE}.`)
  }
  if (email && (email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('That email address doesn’t look right.')
  }
  return {
    product: 'susun',
    client: 'desktop',
    version: details.version,
    platform: details.platform,
    message,
    ...(email && { email })
  }
}

// Why the endpoint refused, in its own words when it gave any.
async function refusal(response: {
  status: number
  json: () => Promise<unknown>
}): Promise<string> {
  if (response.status === 429) return 'Too much feedback has been sent lately. Try again later.'
  if (response.status === 503) return 'Feedback is switched off for now. Try again later.'
  const body = await response.json().catch(() => null)
  const error =
    body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : null
  return error ?? `susun.tech answered ${response.status}.`
}

// Sends it. Rejects with a message for the user if it wasn't accepted.
export async function sendFeedback(
  fetch: Fetch,
  input: FeedbackInput,
  details: FeedbackDetails
): Promise<void> {
  const body = feedbackBody(input, details)
  let response: Awaited<ReturnType<Fetch>>
  try {
    response = await fetch(FEEDBACK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch {
    throw new Error('Couldn’t reach susun.tech. Check your connection and try again.')
  }
  if (response.status !== 200) throw new Error(await refusal(response))
}
