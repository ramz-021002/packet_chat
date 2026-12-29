import { describe, expect, it } from 'vitest'
import { visitorFrom } from '../../src/server/limits'
import { connect, fetchApp, newAgent, sampleDigest } from './helpers'

const session = () => `/agents/packet-agent/${crypto.randomUUID()}`
const upgrade = (origin?: string): RequestInit => ({
  headers: {
    Upgrade: 'websocket',
    'CF-Connecting-IP': crypto.randomUUID(),
    ...(origin ? { Origin: origin } : {}),
  },
})

describe('Worker access checks', () => {
  it('accepts a WebSocket from the app itself', async () => {
    await expect(connect(crypto.randomUUID())).resolves.toBeDefined()
  })

  it.each([
    ['another site', 'https://evil.test'],
    ['a lookalike host', 'https://app.test.evil.test'],
    ['another scheme', 'http://app.test'],
    ['another port', 'https://app.test:8443'],
    ['an opaque origin', 'null'],
    ['no origin', undefined],
  ])('rejects a WebSocket from %s', async (_name, origin) => {
    expect((await fetchApp(session(), upgrade(origin))).status).toBe(403)
  })

  it('rejects session names that are not random UUIDs', async () => {
    for (const name of ['admin', '1', '00000000-0000-0000-0000-00000000000']) {
      const response = await fetchApp(`/agents/packet-agent/${name}`, upgrade('https://app.test'))
      expect(response.status).toBe(404)
    }
  })

  it('does not expose the usage limiter', async () => {
    for (const name of ['global', crypto.randomUUID()]) {
      const path = `/agents/usage-limiter/${name}`
      expect((await fetchApp(path, upgrade('https://app.test'))).status).toBe(404)
      expect((await fetchApp(`${path}/get-messages`)).status).toBe(404)
    }
  })

  it('serves the transcript only to the app, and tells browsers not to cache it', async () => {
    const path = `${session()}/get-messages`
    const own = await fetchApp(path, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
    expect(own.status).toBe(200)
    expect(own.headers.get('Cache-Control')).toBe('no-store')
    expect((await fetchApp(path, { headers: { Origin: 'https://evil.test' } })).status).toBe(403)
    expect((await fetchApp(path, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
  })

  it('has no other HTTP routes or methods', async () => {
    expect((await fetchApp(session())).status).toBe(404)
    expect((await fetchApp(`${session()}/other`)).status).toBe(404)
    expect((await fetchApp(`${session()}/get-messages`, { method: 'POST' })).status).toBe(404)
  })

  it('does not show one session to another', async () => {
    const first = newAgent()
    const client = await connect(first.name)
    await first.stub.loadCapture(sampleDigest())
    await client.ask('is anything scanning?')
    const read = async (name: string) => (await fetchApp(`/agents/packet-agent/${name}/get-messages`)).json()
    expect(await read(first.name)).toHaveLength(2)
    expect(await read(crypto.randomUUID())).toEqual([])
  })
})

describe('visitor grouping', () => {
  const of = (ip: string) => visitorFrom(new Headers({ 'CF-Connecting-IP': ip }))

  it('keeps IPv4 addresses apart and groups IPv6 by /64', () => {
    expect(of('203.0.113.7')).toBe('203.0.113.7')
    expect(of('2001:db8:1:2:aaaa::1')).toBe(of('2001:0DB8:0001:0002:bbbb:0:0:9'))
    expect(of('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(of('2001:db8:1:2::1')).not.toBe(of('2001:db8:1:3::1'))
  })
})
