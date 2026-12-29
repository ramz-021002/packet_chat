import { runInDurableObject } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import { SAMPLE } from '../../scripts/sampleCapture'
import { CaptureStore, type SqlTag } from '../../src/server/captureStore'
import { createCaptureTools, HARMLESS_CAUSES } from '../../src/server/tools'
import { LIMITS, RULES } from '../../src/shared/digest'
import { newAgent, sampleDigest } from './helpers'

type Tools = ReturnType<typeof createCaptureTools>

/** Runs one tool the way the AI SDK does: validate the arguments, then execute. */
async function run(name: keyof Tools, args: unknown, options: { loaded?: boolean } = {}) {
  const { stub } = newAgent()
  if (options.loaded !== false) await stub.loadCapture(sampleDigest())
  return runInDurableObject(stub, async (agent) => {
    const sql: SqlTag = (strings, ...values) => agent.sql(strings, ...values)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tool = createCaptureTools(new CaptureStore(sql))[name] as any
    const checked = await tool.inputSchema.validate(args)
    if (!checked.success) return { rejected: true as const }
    // Round trip through JSON, as the model would see it.
    return JSON.parse(JSON.stringify(await tool.execute(checked.value, { toolCallId: 't', messages: [] })))
  })
}

describe('capture tools', () => {
  const digest = sampleDigest()

  it('getCaptureSummary returns the totals', async () => {
    const result = await run('getCaptureSummary', {})
    expect(result).toMatchObject({
      packets: digest.summary.totalPackets,
      bytes: digest.summary.bytes,
      hosts: digest.summary.hosts,
      leftOut: { hosts: 0, flows: 0, ports: 0 },
    })
    expect(result.flags).toContainEqual({ rule: 'Port Scan', severity: 'high', count: 1 })
  })

  it('listTopHosts names the biggest sender and where the data went', async () => {
    const { hosts } = await run('listTopHosts', { sort: 'bytesOut', limit: 1 })
    expect(hosts).toHaveLength(1)
    expect(hosts[0]).toMatchObject({
      ip: SAMPLE.uploader,
      bytesOut: SAMPLE.uploadPackets * 1500,
      sent: '5.72 MB',
      scope: 'internal',
      sendsMostTo: { ip: SAMPLE.uploadTarget },
    })
  })

  it('listTopHosts filters by scope and sorts by the requested column', async () => {
    const { hosts } = await run('listTopHosts', { sort: 'bytesIn', scope: 'external', limit: 10 })
    expect(hosts[0].ip).toBe(SAMPLE.uploadTarget)
    expect(hosts.every((h: { scope: string }) => h.scope === 'external')).toBe(true)
    const received = hosts.map((h: { bytesIn: number }) => h.bytesIn)
    expect(received).toEqual([...received].sort((a, b) => b - a))
  })

  it('listFlags gives the source, target and port count of the scan', async () => {
    const result = await run('listFlags', { rule: 'Port Scan' })
    expect(result.flags).toHaveLength(1)
    expect(result.flags[0].evidence).toEqual([
      `Source ${SAMPLE.scanner} contacted ${SAMPLE.scanPorts.length} different ports on target ${SAMPLE.scanTarget}`,
    ])
  })

  it('listFlags says which flags a filter left out, most serious first', async () => {
    const high = await run('listFlags', { severity: 'high' })
    expect(high.otherFlags[0]).toContain('High Outbound Volume (medium)')
    expect(high.otherFlags[0]).toContain(SAMPLE.uploader)
    expect(high.otherFlags.join()).not.toContain('Port Scan')
    expect((await run('listFlags', {})).otherFlags).toEqual([])
  })

  it('has a harmless cause for every rule', () => {
    expect(Object.keys(HARMLESS_CAUSES).sort()).toEqual([...RULES].sort())
  })

  it('getHost joins traffic, flows and flags, including for the scan target', async () => {
    const scanner = await run('getHost', { ip: SAMPLE.scanner })
    expect(scanner).toMatchObject({ found: true, flags: expect.arrayContaining(['Port Scan']) })
    expect(scanner.sendsTo[0]).toMatchObject({
      target: SAMPLE.scanTarget,
      differentPortsContacted: SAMPLE.scanPorts.length,
    })
    // Only some ports are stored, and the result has to say how many are missing.
    const { busiestPorts, portsNotListed } = scanner.sendsTo[0]
    expect(busiestPorts).toHaveLength(LIMITS.portsPerFlow)
    expect(portsNotListed).toBe(SAMPLE.scanPorts.length - LIMITS.portsPerFlow)
    const target = await run('getHost', { ip: SAMPLE.scanTarget })
    expect(target.flagEvidence.join()).toContain(`Source ${SAMPLE.scanner}`)
    expect(await run('getHost', { ip: '8.8.8.8' })).toMatchObject({ found: false })
  })

  it('listFlows applies every filter and reports how many matched', async () => {
    const dns = await run('listFlows', { port: 53, protocol: 'UDP', target: SAMPLE.resolver, limit: 2 })
    expect(dns.matches).toBe(SAMPLE.clients.length)
    expect(dns.flows).toHaveLength(2)
    expect(dns.flows.every((f: { target: string }) => f.target === SAMPLE.resolver)).toBe(true)
    expect(await run('listFlows', { source: '8.8.8.8' })).toMatchObject({ matches: 0, flows: [] })
  })

  it('getPortActivity lists who used a port', async () => {
    const result = await run('getPortActivity', { port: 53 })
    // The three clients that resolve names, plus the scanner, which also tried port 53.
    expect(result.usedBy.map((u: { source: string }) => u.source).sort()).toEqual([
      ...SAMPLE.clients,
      SAMPLE.scanner,
    ])
    expect((await run('getPortActivity', { port: 23 })).watchList).toContain('Telnet')
  })

  it('getTimeline covers the whole capture', async () => {
    const { periods, busiest } = await run('getTimeline', {})
    expect(periods.length).toBeLessThanOrEqual(12)
    const total = periods.reduce((sum: number, p: { packets: number }) => sum + p.packets, 0)
    expect(total).toBe(digest.summary.totalPackets)
    expect(busiest.bytes).toBe(Math.max(...periods.map((p: { bytes: number }) => p.bytes)))
  })

  it('caps the number of rows no matter what the model asks for', async () => {
    const { hosts } = await run('listTopHosts', { limit: 5000 })
    expect(hosts).toHaveLength(10)
  })

  it('says so when no capture is loaded', async () => {
    for (const name of ['getCaptureSummary', 'listFlags', 'getTimeline'] as const) {
      expect(await run(name, {}, { loaded: false })).toHaveProperty('error')
    }
  })
})

describe('tool arguments', () => {
  it('accepts the empty values and quoted numbers that Llama tends to send', async () => {
    const result = await run('listFlows', { source: '', target: null, protocol: 'null', port: '53', limit: '1' })
    expect(result.flows).toHaveLength(1)
  })

  it('rejects values that are not addresses, ports or known labels', async () => {
    const rejected = { rejected: true }
    expect(await run('getHost', { ip: "10.0.0.1' OR 1=1 --" })).toEqual(rejected)
    expect(await run('getHost', {})).toEqual(rejected)
    expect(await run('getPortActivity', { port: 70000 })).toEqual(rejected)
    expect(await run('listFlags', { rule: 'x"; DROP TABLE capture_hosts; --' })).toEqual(rejected)
    expect(await run('listTopHosts', { sort: 'ip; DROP TABLE capture_hosts' })).toEqual(rejected)
  })
})

describe('SQL values', () => {
  let survivors = 0
  beforeAll(async () => {
    const { stub } = newAgent()
    await stub.loadCapture(sampleDigest())
    survivors = await runInDurableObject(stub, (agent) => {
      const store = new CaptureStore((strings, ...values) => agent.sql(strings, ...values))
      // Skip the argument checks and hand hostile text straight to the queries.
      const hostile = "' OR 1=1; DROP TABLE capture_hosts; --"
      expect(store.host(hostile)).toBeNull()
      expect(store.flows({ source: hostile }, 5).rows).toEqual([])
      expect(store.flags({ rule: hostile })).toEqual([])
      return store.status().hostIps.length
    })
  })

  it('are bound as parameters, never run as SQL', () => {
    expect(survivors).toBe(sampleDigest().hosts.length)
  })
})
