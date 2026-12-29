import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { newAgent, sampleDigest } from './helpers'

describe('PacketAgent session data', () => {
  it('starts empty, then reports the capture it was given', async () => {
    const { stub } = newAgent()
    expect(await stub.getStatus()).toMatchObject({ loaded: false, summary: null, hostIps: [] })
    await stub.loadCapture(sampleDigest())
    const status = await stub.getStatus()
    expect(status.loaded).toBe(true)
    expect(status.summary).toEqual(sampleDigest().summary)
    expect(status.flagCounts.high).toBeGreaterThan(0)
  })

  it('replaces the previous capture instead of mixing the two', async () => {
    const { stub } = newAgent()
    await stub.loadCapture(sampleDigest())
    const smaller = sampleDigest()
    smaller.hosts = smaller.hosts.slice(0, 2)
    smaller.flags = []
    const status = await stub.loadCapture(smaller)
    expect(status.hostIps).toHaveLength(2)
    expect(status.flagCounts).toEqual({ high: 0, medium: 0, low: 0 })
  })

  it('keeps the conversation for the same capture and clears it for a different one', async () => {
    const { stub } = newAgent()
    await stub.loadCapture(sampleDigest())
    const count = () => runInDurableObject(stub, (agent) => agent.messages.length)
    await runInDurableObject(stub, (agent) =>
      agent.persistMessages([{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]),
    )
    await stub.loadCapture({ ...sampleDigest(), createdAt: new Date().toISOString() })
    expect(await count()).toBe(1)
    const other = sampleDigest()
    other.summary.totalPackets += 1
    await stub.loadCapture(other)
    expect(await count()).toBe(0)
  })

  it('keeps sessions apart', async () => {
    const first = newAgent()
    const second = newAgent()
    await first.stub.loadCapture(sampleDigest())
    expect((await second.stub.getStatus()).loaded).toBe(false)
  })

  it('deletes the digest and the messages', async () => {
    const { stub } = newAgent()
    await stub.loadCapture(sampleDigest())
    await runInDurableObject(stub, (agent) =>
      agent.persistMessages([{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]),
    )
    expect(await runInDurableObject(stub, (agent) => agent.messages.length)).toBe(1)
    expect((await stub.clearSession()).loaded).toBe(false)
    expect(await runInDurableObject(stub, (agent) => agent.messages.length)).toBe(0)
  })
})
