import { describe, expect, it } from 'vitest'
import { FEEDBACK_URL, feedbackBody, sendFeedback, type Fetch } from './feedback'

const DETAILS = { version: '0.1.0', platform: 'darwin-arm64' }

// A stand-in for fetch: answers with `status` and `body`, and keeps what was posted.
function fake(
  status: number,
  body: unknown = { ok: status === 200 }
): {
  fetch: Fetch
  posts: { url: string; body: unknown }[]
} {
  const posts: { url: string; body: unknown }[] = []
  return {
    posts,
    fetch: async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body) })
      return { status, json: async () => body }
    }
  }
}

describe('feedbackBody', () => {
  it('says which product and client it is from', () => {
    expect(feedbackBody({ message: '  The grid is great.  ', email: '' }, DETAILS)).toEqual({
      product: 'susun',
      client: 'desktop',
      version: '0.1.0',
      platform: 'darwin-arm64',
      message: 'The grid is great.'
    })
  })

  it('sends an email address only when one was given', () => {
    const body = feedbackBody({ message: 'The grid is great.', email: ' me@example.com ' }, DETAILS)
    expect(body.email).toBe('me@example.com')
  })

  it('refuses what the endpoint would refuse', () => {
    expect(() => feedbackBody({ message: 'Too short', email: '' }, DETAILS)).toThrow(/more/)
    expect(() => feedbackBody({ message: 'x'.repeat(5001), email: '' }, DETAILS)).toThrow(/5000/)
    expect(() => feedbackBody({ message: 'The grid is great.', email: 'me' }, DETAILS)).toThrow(
      /email/
    )
  })
})

describe('sendFeedback', () => {
  it('posts the body to the endpoint', async () => {
    const { fetch, posts } = fake(200)
    await sendFeedback(fetch, { message: 'The grid is great.', email: '' }, DETAILS)
    expect(posts).toEqual([
      { url: FEEDBACK_URL, body: expect.objectContaining({ message: 'The grid is great.' }) }
    ])
  })

  it('posts nothing that is invalid', async () => {
    const { fetch, posts } = fake(200)
    await expect(sendFeedback(fetch, { message: 'Hi', email: '' }, DETAILS)).rejects.toThrow()
    expect(posts).toEqual([])
  })

  it('says why the endpoint refused', async () => {
    const input = { message: 'The grid is great.', email: '' }
    await expect(sendFeedback(fake(429).fetch, input, DETAILS)).rejects.toThrow(/later/)
    await expect(sendFeedback(fake(503).fetch, input, DETAILS)).rejects.toThrow(/switched off/)
    await expect(
      sendFeedback(fake(400, { ok: false, error: 'message is too long' }).fetch, input, DETAILS)
    ).rejects.toThrow('message is too long')
    await expect(sendFeedback(fake(500, 'oops').fetch, input, DETAILS)).rejects.toThrow(/500/)
  })

  it('says so when the site can’t be reached', async () => {
    const fetch: Fetch = async () => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED')
    }
    await expect(
      sendFeedback(fetch, { message: 'The grid is great.', email: '' }, DETAILS)
    ).rejects.toThrow(/Couldn’t reach susun.tech/)
  })
})
