import { describe, expect, it } from 'vitest'
import { SAMPLE } from '../../scripts/sampleCapture'
import { computeFlags } from '../../src/client/capture/flags'
import { digestSample, graphFrom } from './capture'

const hostsWith = (rule: string, flags: ReturnType<typeof computeFlags>) =>
  [...flags.nodeFlags].filter(([, list]) => list.some((f) => f.rule === rule)).map(([ip]) => ip)

describe('computeFlags on the sample capture', () => {
  const { flags } = digestSample()

  it('blames only the scanner for the port scan, not the hosts that answered', () => {
    expect(hostsWith('Port Scan', flags)).toEqual([SAMPLE.scanner])
  })

  it('flags the internal host behind the large upload', () => {
    expect(hostsWith('High Outbound Volume', flags)).toEqual([SAMPLE.uploader])
  })
})

describe('computeFlags', () => {
  it('does not treat a busy DNS server as a port scanner', () => {
    const graph = graphFrom(
      Array.from({ length: 30 }, (_, i) => [
        { src: '10.0.0.5', dst: '10.0.0.1', srcPort: 50000 + i, dstPort: 53, protocol: 'UDP' as const, tcpFlags: null },
        { src: '10.0.0.1', dst: '10.0.0.5', srcPort: 53, dstPort: 50000 + i, protocol: 'UDP' as const, tcpFlags: null },
      ]).flat(),
    )
    expect(hostsWith('Port Scan', computeFlags(graph))).toEqual([])
  })

  it('does not flag an external server for sending a large download', () => {
    const graph = graphFrom([
      { src: '10.0.0.5', dst: '203.0.113.9', ipLength: 60 },
      ...Array.from({ length: 100 }, () => ({
        src: '203.0.113.9', dst: '10.0.0.5', srcPort: 443, dstPort: 40000, ipLength: 60_000,
      })),
    ])
    expect(hostsWith('High Outbound Volume', computeFlags(graph))).toEqual([])
  })
})
