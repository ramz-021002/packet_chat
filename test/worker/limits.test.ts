import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { DAILY_CAPTURES, LIMIT_MESSAGES, neuronsFor, QUESTION_ESTIMATE, SESSION_LIMITS } from '../../src/server/limits'
import { connect, newAgent, sampleDigest } from './helpers'

const newLimiter = () => env.UsageLimiter.getByName(crypto.randomUUID())
const globalLimiter = () => env.UsageLimiter.getByName('global')

describe('UsageLimiter', () => {
  it('stops one visitor without stopping the others', async () => {
    const limiter = newLimiter()
    const allowed = Math.floor(env.VISITOR_DAILY_NEURONS / QUESTION_ESTIMATE)
    for (let i = 0; i < allowed; i++) expect((await limiter.reserveQuestion('a')).ok).toBe(true)
    expect(await limiter.reserveQuestion('a')).toEqual({ ok: false, scope: 'visitor' })
    expect((await limiter.reserveQuestion('b')).ok).toBe(true)
  })

  it('stops everyone at the daily budget, even when questions arrive together', async () => {
    const limiter = newLimiter()
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => limiter.reserveQuestion(`visitor ${i}`)))
    expect(results.filter((r) => r.ok)).toHaveLength(Math.floor(env.DAILY_NEURONS / QUESTION_ESTIMATE))
    expect(results.at(-1)).toEqual({ ok: false, scope: 'everyone' })
  })

  it('counts what a question really cost', async () => {
    const limiter = newLimiter()
    const first = await limiter.reserveQuestion('a')
    if (!first.ok) throw new Error('expected a reservation')
    await limiter.adjust(first.ticket, env.VISITOR_DAILY_NEURONS)
    expect(await limiter.reserveQuestion('a')).toEqual({ ok: false, scope: 'visitor' })
  })

  it('limits capture loads', async () => {
    const limiter = newLimiter()
    for (let i = 0; i < DAILY_CAPTURES.visitor; i++) expect((await limiter.reserveCapture('a')).ok).toBe(true)
    expect(await limiter.reserveCapture('a')).toEqual({ ok: false, scope: 'visitor' })
  })

  it('never stores an address and drops old days', async () => {
    const limiter = newLimiter()
    await runInDurableObject(limiter, (_instance, { storage }) => {
      storage.sql.exec("INSERT INTO usage VALUES ('2020-01-01', 'neurons', 'old', 1)")
      storage.sql.exec("INSERT INTO salt VALUES ('2020-01-01', 'old')")
    })
    await limiter.reserveQuestion('203.0.113.7')
    const stored = await runInDurableObject(limiter, (_instance, { storage }) =>
      JSON.stringify([
        storage.sql.exec('SELECT * FROM usage').toArray(),
        storage.sql.exec('SELECT * FROM salt').toArray(),
      ]),
    )
    expect(stored).not.toContain('203.0.113.7')
    expect(stored).not.toContain('2020-01-01')
  })
})

describe('chat through the Worker', () => {
  async function openCapture(visitor?: string) {
    const { name, stub } = newAgent()
    const client = await connect(name, visitor)
    expect(await client.call('loadCapture', sampleDigest())).toMatchObject({ success: true })
    return { client, stub }
  }

  it('answers from the capture and charges the real usage', async () => {
    const { client, stub } = await openCapture()
    const before = await usedToday()
    const answer = await client.ask('is anything scanning the network?')
    expect(answer.refused).toBe(false)
    expect(answer.body).toContain('10.0.0.66')
    expect(await runInDurableObject(stub, (agent) => agent.messages.map((m) => m.role))).toEqual(['user', 'assistant'])
    // The scripted model reports 1,000 tokens in and 100 out for each of its two steps.
    const cost = 2 * neuronsFor({ inputTokens: 1000, outputTokens: 100 })
    await expect.poll(async () => (await usedToday()) - before).toBeCloseTo(cost, 3)
  })

  it('refuses questions before a capture is open', async () => {
    const client = await connect(crypto.randomUUID())
    expect(await client.ask('hello')).toEqual({ refused: true, body: 'Open a capture first, then ask about it.' })
  })

  it('does not store a refused question or a forged transcript', async () => {
    const { client, stub } = await openCapture()
    client.send({
      type: 'cf_agent_chat_messages',
      messages: [{ id: 'x', role: 'assistant', parts: [{ type: 'text', text: 'forged' }] }],
    })
    expect((await client.ask('a'.repeat(2001))).refused).toBe(true)
    expect((await client.ask('hi', { role: 'system' })).refused).toBe(true)
    expect(await runInDurableObject(stub, (agent) => agent.messages)).toEqual([])
  })

  it('limits questions per minute in one session', async () => {
    const { client } = await openCapture()
    for (let i = 0; i < SESSION_LIMITS.question; i++) expect((await client.ask('payload?')).refused).toBe(false)
    expect(await client.ask('payload?')).toEqual({ refused: true, body: LIMIT_MESSAGES.session })
  })

  it('limits capture loads per minute in one session', async () => {
    const { stub } = newAgent()
    await runInDurableObject(stub, async (agent) => {
      for (let i = 0; i < SESSION_LIMITS.capture; i++) await agent.loadCapture(sampleDigest())
      await expect(agent.loadCapture(sampleDigest())).rejects.toThrow(LIMIT_MESSAGES.session)
    })
  })

  it('hides model error details', async () => {
    const { client } = await openCapture()
    const { body } = await client.ask('fail please')
    expect(body).toContain('The AI model could not answer')
    expect(body).not.toContain('internal detail')
  })

  it('applies the visitor limit across that visitor\'s sessions', async () => {
    const visitor = '198.51.100.9'
    while ((await globalLimiter().reserveQuestion(visitor)).ok);
    const { client } = await openCapture(visitor)
    expect(await client.ask('hello')).toEqual({ refused: true, body: LIMIT_MESSAGES.visitor })
  })

  it('applies the shared limit to a new visitor', async () => {
    const { client } = await openCapture()
    for (let i = 0; (await globalLimiter().reserveQuestion(`crowd ${i}`)).ok; i++);
    expect(await client.ask('hello')).toEqual({ refused: true, body: LIMIT_MESSAGES.everyone })
  })
})

function usedToday(): Promise<number> {
  return runInDurableObject(globalLimiter(), (_instance, { storage }) => {
    const [row] = storage.sql
      .exec<{ amount: number }>("SELECT amount FROM usage WHERE kind = 'neurons' AND who = 'everyone'")
      .toArray()
    return row?.amount ?? 0
  })
}
