import {
  DIGEST_VERSION,
  LIMITS,
  MAX_DIGEST_BYTES,
  digestSize,
  type Digest,
} from '../../shared/digest'
import { RISKY_PORTS } from '../../shared/flagRules'
import {
  HOST_SWEEP_THRESHOLD,
  PORT_SCAN_THRESHOLD,
  createReplyDetector,
  type FlagResult,
} from './flags'
import { isPrivateOrReservedIp } from './geo'
import type { L4Protocol } from './pcap'
import type { CommunicationGraph, PacketRecord } from './pcapGraph'

type FlagGroup = Digest['flags'][number]
type FlagHost = FlagGroup['hosts'][number]

interface PortTotals {
  port: number
  protocol: L4Protocol
  packets: number
  bytes: number
}

interface PairStats {
  ports: Map<string, PortTotals>
  contacted: Set<number>
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const

/**
 * Reduces a parsed capture to the small summary the agent works from.
 * Runs in the browser. Payload bytes and the file name are never read here.
 */
export function buildDigest(
  graph: CommunicationGraph,
  flags: FlagResult,
  createdAt: Date = new Date(),
): Digest {
  const pairs = new Map<string, PairStats>()
  const ports = new Map<string, PortTotals & { sources: Set<string>; targets: Set<string> }>()
  const sweeps = new Map<string, Set<string>>() // "source port" -> internal targets
  const isReply = createReplyDetector()

  for (const pkt of graph.packets) {
    if (pkt.dstPort == null || isReply(pkt)) continue

    // Replies go to a short-lived client port, which says nothing about the
    // service in use. Only the side that opened the conversation is counted.
    const key = `${pkt.protocol} ${pkt.dstPort}`
    const pair = getOrAdd(pairs, `${pkt.src}>${pkt.dst}`, () => ({ ports: new Map(), contacted: new Set() }))
    const pairPort = getOrAdd(pair.ports, key, () => newPortTotals(pkt))
    pairPort.packets += 1
    pairPort.bytes += pkt.ipLength
    pair.contacted.add(pkt.dstPort)

    const port = getOrAdd(ports, key, () => ({
      ...newPortTotals(pkt),
      sources: new Set<string>(),
      targets: new Set<string>(),
    }))
    port.packets += 1
    port.bytes += pkt.ipLength
    port.sources.add(pkt.src)
    port.targets.add(pkt.dst)

    if (isPrivateOrReservedIp(pkt.dst)) {
      getOrAdd(sweeps, `${pkt.src} ${pkt.dstPort}`, () => new Set<string>()).add(pkt.dst)
    }
  }

  const hostRules = collectHostRules(graph, flags)

  // Hosts: the busiest ones, then every flagged host that did not make the cut.
  const byTraffic = [...graph.nodes].sort((a, b) => b.totalBytes - a.totalBytes)
  const hosts = [
    ...byTraffic.slice(0, LIMITS.topHosts),
    ...byTraffic.slice(LIMITS.topHosts).filter((node) => hostRules.has(node.ip)),
  ]
    .slice(0, LIMITS.hosts)
    .map((node) => ({
      ip: node.ip,
      internal: isPrivateOrReservedIp(node.ip),
      packetsIn: node.incomingPackets,
      packetsOut: node.outgoingPackets,
      bytesIn: node.incomingBytes,
      bytesOut: node.outgoingBytes,
      flags: [...(hostRules.get(node.ip) ?? [])],
    }))

  // Flows: scans move very little data, so rank them ahead of the byte count.
  const contacted = (id: string) => pairs.get(id)?.contacted.size ?? 0
  const looksLikeScan = (id: string) => contacted(id) >= PORT_SCAN_THRESHOLD
  const flows = [...graph.edges]
    .sort((a, b) => Number(looksLikeScan(b.id)) - Number(looksLikeScan(a.id)) || b.bytes - a.bytes)
    .slice(0, LIMITS.flows)
    .map((edge) => ({
      source: edge.source,
      target: edge.target,
      packets: edge.packets,
      bytes: edge.bytes,
      protocols: [...edge.protocols],
      portsContacted: contacted(edge.id),
      topPorts: [...(pairs.get(edge.id)?.ports.values() ?? [])]
        .sort((a, b) => b.packets - a.packets || a.port - b.port)
        .slice(0, LIMITS.portsPerFlow),
    }))

  const keptPorts = [...ports.values()]
    .sort(
      (a, b) =>
        Number(RISKY_PORTS.has(b.port)) - Number(RISKY_PORTS.has(a.port)) ||
        b.packets - a.packets ||
        a.port - b.port,
    )
    .slice(0, LIMITS.ports)
    .map(({ sources, targets, ...totals }) => ({
      ...totals,
      sources: sources.size,
      targets: targets.size,
    }))

  const { firstSeen, lastSeen, timeline } = buildTimeline(graph.packets)

  const digest: Digest = {
    version: DIGEST_VERSION,
    createdAt: createdAt.toISOString(),
    summary: {
      totalPackets: graph.summary.totalPackets,
      parsedPackets: graph.summary.processedPackets,
      skippedPackets: graph.summary.skippedPackets,
      bytes: graph.summary.bytes,
      hosts: graph.nodes.length,
      flows: graph.edges.length,
      firstSeen,
      lastSeen,
    },
    hosts,
    flows,
    ports: keptPorts,
    flags: buildFlagGroups(graph, flags, pairs, sweeps),
    timeline,
    truncated: {
      hosts: graph.nodes.length - hosts.length,
      flows: graph.edges.length - flows.length,
      ports: ports.size - keptPorts.length,
    },
  }

  // The limits above keep a full digest well under the cap. This is a backstop.
  while (digestSize(digest) > MAX_DIGEST_BYTES && digest.flows.length > 0) {
    const dropped = Math.ceil(digest.flows.length / 4)
    digest.flows.splice(-dropped)
    digest.truncated.flows += dropped
  }

  return digest
}

function newPortTotals(pkt: PacketRecord): PortTotals {
  return { port: pkt.dstPort!, protocol: pkt.protocol, packets: 0, bytes: 0 }
}

function getOrAdd<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key)
  if (value === undefined) {
    value = create()
    map.set(key, value)
  }
  return value
}

/** Which rules each host triggered, whether on the host itself or on packets it sent. */
function collectHostRules(graph: CommunicationGraph, flags: FlagResult): Map<string, Set<string>> {
  const rules = new Map<string, Set<string>>()
  for (const [ip, list] of flags.nodeFlags) {
    for (const flag of list) getOrAdd(rules, ip, () => new Set()).add(flag.rule)
  }
  for (const pkt of graph.packets) {
    for (const flag of flags.packetFlags.get(pkt.index) ?? []) {
      getOrAdd(rules, pkt.src, () => new Set()).add(flag.rule)
    }
  }
  return rules
}

function buildFlagGroups(
  graph: CommunicationGraph,
  flags: FlagResult,
  pairs: Map<string, PairStats>,
  sweeps: Map<string, Set<string>>,
): FlagGroup[] {
  const groups = new Map<string, FlagGroup & { ips: Set<string>; evidence: Map<string, FlagHost> }>()
  const groupFor = (rule: string, severity: FlagGroup['severity']) =>
    getOrAdd(groups, `${rule} ${severity}`, () => ({
      rule,
      severity,
      count: 0,
      hostCount: 0,
      hosts: [],
      ips: new Set<string>(),
      evidence: new Map<string, FlagHost>(),
    }))

  // Rules that look at one packet: list who sent the packets, to whom, and how many.
  for (const pkt of graph.packets) {
    for (const flag of flags.packetFlags.get(pkt.index) ?? []) {
      const group = groupFor(flag.rule, flag.severity)
      group.count += 1
      group.ips.add(pkt.src)
      const port = riskyPort(pkt)
      const shownPort = flag.rule === 'Suspicious Port' ? port : null
      const entry = getOrAdd(group.evidence, `${pkt.src} ${pkt.dst} ${shownPort}`, () => ({
        ip: pkt.src,
        peer: pkt.dst,
        port: shownPort,
        amount: 0,
      }))
      entry.amount = (entry.amount ?? 0) + 1
    }
  }

  // Rules that look at a whole host.
  const nodes = new Map(graph.nodes.map((node) => [node.ip, node]))
  for (const [ip, list] of flags.nodeFlags) {
    for (const flag of list) {
      const group = groupFor(flag.rule, flag.severity)
      group.count += 1
      group.ips.add(ip)
      for (const entry of hostEvidence(ip, flag.rule)) {
        group.evidence.set(`${entry.ip} ${entry.peer} ${entry.port}`, entry)
      }
    }
  }

  function hostEvidence(ip: string, rule: string): FlagHost[] {
    if (rule === 'Port Scan') {
      return [...pairs]
        .filter(([id, p]) => id.startsWith(`${ip}>`) && p.contacted.size >= PORT_SCAN_THRESHOLD)
        .map(([id, p]) => ({ ip, peer: id.split('>')[1], port: null, amount: p.contacted.size }))
    }
    if (rule === 'Host Sweep') {
      return [...sweeps]
        .filter(([id, targets]) => id.startsWith(`${ip} `) && targets.size >= HOST_SWEEP_THRESHOLD)
        .map(([id, targets]) => ({ ip, peer: null, port: Number(id.split(' ')[1]), amount: targets.size }))
    }
    if (rule === 'High Outbound Volume') {
      const target = graph.edges
        .filter((edge) => edge.source === ip)
        .reduce((top, edge) => (edge.bytes > top.bytes ? edge : top), { target: '', bytes: -1 })
      return [{ ip, peer: target.target || null, port: null, amount: nodes.get(ip)?.outgoingBytes ?? null }]
    }
    return [{ ip, peer: null, port: null, amount: null }]
  }

  return [...groups.values()]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count)
    .map(({ ips, evidence, ...group }) => ({
      ...group,
      hostCount: ips.size,
      hosts: [...evidence.values()]
        .sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))
        .slice(0, LIMITS.flagHosts),
    }))
}

function riskyPort(pkt: PacketRecord): number | null {
  if (pkt.dstPort != null && RISKY_PORTS.has(pkt.dstPort)) return pkt.dstPort
  if (pkt.srcPort != null && RISKY_PORTS.has(pkt.srcPort)) return pkt.srcPort
  return null
}

function buildTimeline(packets: PacketRecord[]) {
  if (packets.length === 0) {
    return { firstSeen: null, lastSeen: null, timeline: { bucketSeconds: 0, buckets: [] } }
  }

  // Some capture files store nanoseconds in the field that normally holds microseconds.
  const isNano = packets.some((pkt) => pkt.timestampUsec >= 1e6)
  const timeOf = (pkt: PacketRecord) => pkt.timestampSec + pkt.timestampUsec / (isNano ? 1e9 : 1e6)

  let firstSeen = Infinity
  let lastSeen = -Infinity
  for (const pkt of packets) {
    const time = timeOf(pkt)
    if (time < firstSeen) firstSeen = time
    if (time > lastSeen) lastSeen = time
  }

  const span = lastSeen - firstSeen
  const size = span > 0 ? LIMITS.timelineBuckets : 1
  const buckets = Array.from({ length: size }, () => ({ packets: 0, bytes: 0 }))
  for (const pkt of packets) {
    const position = span > 0 ? Math.floor(((timeOf(pkt) - firstSeen) / span) * size) : 0
    const bucket = buckets[Math.min(position, size - 1)]
    bucket.packets += 1
    bucket.bytes += pkt.ipLength
  }

  return { firstSeen, lastSeen, timeline: { bucketSeconds: span / size, buckets } }
}
