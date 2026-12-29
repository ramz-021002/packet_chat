import { jsonSchema, tool, type JSONSchema7, type ToolSet } from 'ai'
import { z } from 'zod'
import { RISKY_PORTS, RULE_DESCRIPTIONS } from '../shared/flagRules'
import { ipSchema, portSchema, protocolSchema, ruleSchema, severitySchema } from '../shared/digest'
import { formatBytes } from '../shared/format'
import type { CaptureStore, FlagGroup, FlowRow, HostRow, PortTotals } from './captureStore'

const DEFAULT_ROWS = 5
const MAX_ROWS = 10
const TIMELINE_ROWS = 12

const NO_CAPTURE = { error: 'No capture is loaded. Ask the user to open a .pcap file.' }

/** An everyday explanation for each rule, so an answer never presents a flag as proof of an attack. */
export const HARMLESS_CAUSES: Record<string, string> = {
  'TCP Null Scan': 'A security audit that someone agreed to.',
  'TCP FIN Scan': 'A security audit, or a stray packet from a connection that had already closed.',
  'TCP Xmas Scan': 'A security audit that someone agreed to.',
  'Invalid TCP Flags': 'A faulty network device or driver, or a security audit.',
  'IP Fragment': 'A large packet that crossed a link with a smaller size limit, such as a VPN.',
  'Oversized ICMP': 'Someone testing the network with large pings.',
  'Oversized DNS': 'A normal large DNS reply, such as one signed with DNSSEC.',
  'Suspicious Port': 'An older service that really uses this port, or a security audit that tried it.',
  'Suspicious Port Usage': 'An older service that really uses this port, or a security audit that tried it.',
  'Port Scan': 'A vulnerability scanner or an audit run by the network team.',
  'Host Sweep': 'A monitoring or inventory tool checking which hosts are up.',
  'High Outbound Volume': 'A backup, a cloud sync or a large file upload.',
}

const limit = z.number().int().min(1).optional().describe(`How many rows to return, up to ${MAX_ROWS}`)

/**
 * Read-only tools over the stored digest. They return few rows because the
 * model has a small context window and every token uses the daily allowance.
 */
export function createCaptureTools(store: CaptureStore) {
  return {
    getCaptureSummary: tool({
      description:
        'Totals for the whole capture: packets, bytes, hosts, duration, flag counts, and what was left out.',
      inputSchema: toolInput(z.object({})),
      execute: async () => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const { summary, truncated } = meta
        return {
          packets: summary.totalPackets,
          skippedPackets: summary.skippedPackets,
          bytes: summary.bytes,
          size: formatBytes(summary.bytes),
          hosts: summary.hosts,
          flows: summary.flows,
          start: isoTime(summary.firstSeen),
          durationSeconds: round((summary.lastSeen ?? 0) - (summary.firstSeen ?? 0)),
          flags: store.flags({}).map(({ rule, severity, count }) => ({ rule, severity, count })),
          leftOut: truncated,
          notAvailable: 'packet payloads, IPv6, and link types other than Ethernet',
        }
      },
    }),

    listTopHosts: tool({
      description: 'The busiest hosts. Use sort bytesOut for who sends the most, bytesIn for who receives the most.',
      inputSchema: toolInput(
        z.object({
          sort: z.enum(['bytesOut', 'bytesIn', 'packets']).optional(),
          scope: z.enum(['internal', 'external']).optional().describe('Leave out for all hosts'),
          limit,
        }),
      ),
      execute: async ({ sort = 'bytesOut', scope, limit }) => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const hosts = store.topHosts(sort, scope ?? null, rows(limit))
        return {
          sortedBy: sort,
          hosts: hosts.map((host) => {
            const [top] = store.flows({ source: host.ip }, 1).rows
            return {
              ...describeHost(host),
              sendsMostTo: top ? { ip: top.target, size: formatBytes(top.bytes) } : null,
            }
          }),
          hostsLeftOut: meta.truncated.hosts,
        }
      },
    }),

    getHost: tool({
      description: 'Everything known about one IP address: traffic, main flows in each direction, and flags.',
      inputSchema: toolInput(z.object({ ip: ipSchema })),
      execute: async ({ ip }) => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const host = store.host(ip)
        if (!host) return { ip, found: false, hostsLeftOut: meta.truncated.hosts }
        const sent = store.flows({ source: ip }, DEFAULT_ROWS)
        const received = store.flows({ target: ip }, DEFAULT_ROWS)
        return {
          found: true,
          ...describeHost(host),
          sendsTo: sent.rows.map(describeFlow),
          receivesFrom: received.rows.map(describeFlow),
          totalPeers: { sendsTo: sent.matches, receivesFrom: received.matches },
          flagEvidence: store
            .flags({})
            .flatMap((flag) => evidence(flag, (entry) => entry.ip === ip || entry.peer === ip))
            .slice(0, MAX_ROWS),
        }
      },
    }),

    listFlows: tool({
      description: 'Traffic from one host to another, largest first. Every filter is optional.',
      inputSchema: toolInput(
        z.object({
          source: ipSchema.optional(),
          target: ipSchema.optional(),
          protocol: protocolSchema.optional(),
          port: portSchema.optional().describe('Destination port'),
          limit,
        }),
      ),
      execute: async ({ limit, ...filter }) => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const { rows: flows, matches } = store.flows(filter, rows(limit))
        return { matches, flows: flows.map(describeFlow), flowsLeftOut: meta.truncated.flows }
      },
    }),

    listFlags: tool({
      description:
        'Suspicious patterns found in the capture, most serious first, with the hosts involved, what each rule means and a harmless cause. Use this for scans, attacks, exfiltration and anything unusual. Leave out both filters to decide what to look at first.',
      inputSchema: toolInput(
        z.object({
          severity: severitySchema.optional().describe('Leave out for all severities'),
          rule: ruleSchema.optional().describe('Leave out for all rules'),
        }),
      ),
      execute: async (filter) => {
        if (!store.meta()) return NO_CAPTURE
        const flags = store.flags(filter)
        const leftOut = store
          .flags({})
          .filter((flag) => !flags.some((shown) => shown.rule === flag.rule && shown.severity === flag.severity))
        return {
          matches: flags.length,
          flags: flags.slice(0, MAX_ROWS).map((flag) => ({
            rule: flag.rule,
            severity: flag.severity,
            count: flag.count,
            hostsInvolved: flag.hostCount,
            evidence: evidence(flag).slice(0, DEFAULT_ROWS),
            meaning: RULE_DESCRIPTIONS[flag.rule],
            harmlessCause: HARMLESS_CAUSES[flag.rule],
          })),
          // The model often filters. This tells it what the filter hid.
          otherFlags: leftOut
            .slice(0, DEFAULT_ROWS)
            .map((flag) => `${flag.rule} (${flag.severity}): ${evidence(flag)[0] ?? 'no hosts listed'}`),
          note: 'These are heuristics, not proof.',
        }
      },
    }),

    getPortActivity: tool({
      description: 'Who used a destination port, and how much.',
      inputSchema: toolInput(z.object({ port: portSchema })),
      execute: async ({ port }) => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const { rows: flows, matches } = store.flows({ port }, DEFAULT_ROWS)
        return {
          port,
          watchList: RISKY_PORTS.get(port)?.desc ?? null,
          totals: store.port(port).map((row) => ({ ...row, size: formatBytes(row.bytes) })),
          matches,
          usedBy: flows.map((flow) => {
            const onPort = parsePorts(flow).filter((entry) => entry.port === port)
            return {
              source: flow.source,
              target: flow.target,
              packets: onPort.reduce((sum, entry) => sum + entry.packets, 0),
              size: formatBytes(onPort.reduce((sum, entry) => sum + entry.bytes, 0)),
            }
          }),
          note: 'Only the 8 busiest ports of each flow are kept, so a port touched once in a scan may be missing.',
          portsLeftOut: meta.truncated.ports,
        }
      },
    }),

    getTimeline: tool({
      description: 'Traffic over time, with the busiest period.',
      inputSchema: toolInput(z.object({})),
      execute: async () => {
        const meta = store.meta()
        if (!meta) return NO_CAPTURE
        const { bucketSeconds, buckets } = meta.timeline
        const size = Math.max(1, Math.ceil(buckets.length / TIMELINE_ROWS))
        const periods = []
        for (let i = 0; i < buckets.length; i += size) {
          const group = buckets.slice(i, i + size)
          const bytes = group.reduce((sum, bucket) => sum + bucket.bytes, 0)
          periods.push({
            fromSecond: round(i * bucketSeconds),
            packets: group.reduce((sum, bucket) => sum + bucket.packets, 0),
            bytes,
            size: formatBytes(bytes),
          })
        }
        return {
          start: isoTime(meta.summary.firstSeen),
          periodSeconds: round(size * bucketSeconds),
          periods,
          busiest: periods.reduce((top, p) => (p.bytes > top.bytes ? p : top), periods[0]) ?? null,
        }
      },
    }),
  } satisfies ToolSet
}

/** Turns stored evidence into a sentence. The wording is fixed; only addresses and numbers vary. */
export function evidence(
  flag: FlagGroup,
  include: (entry: FlagGroup['hosts'][number]) => boolean = () => true,
): string[] {
  return flag.hosts.filter(include).map(({ ip, peer, port, amount }) => {
    switch (flag.rule) {
      case 'Port Scan':
        return `Source ${ip} contacted ${amount} different ports on target ${peer}`
      case 'Host Sweep':
        return `Source ${ip} contacted ${amount} internal hosts on port ${port}`
      case 'High Outbound Volume':
        return `${ip} sent ${formatBytes(amount ?? 0)} in total, the most to ${peer}`
      case 'Suspicious Port':
        return `${ip} sent ${amount} packets to ${peer} using port ${port} (${RISKY_PORTS.get(port ?? -1)?.desc ?? 'watch list'})`
      case 'Suspicious Port Usage':
        return `${ip} used a port on the watch list`
      default:
        return `${ip} sent ${amount} matching packets to ${peer}`
    }
  })
}

function describeHost(host: HostRow) {
  return {
    ip: host.ip,
    scope: host.internal ? 'internal' : 'external',
    packetsOut: host.packetsOut,
    packetsIn: host.packetsIn,
    bytesOut: host.bytesOut,
    sent: formatBytes(host.bytesOut),
    bytesIn: host.bytesIn,
    received: formatBytes(host.bytesIn),
    flags: JSON.parse(host.flags) as string[],
  }
}

function describeFlow(flow: FlowRow) {
  const ports = parsePorts(flow).map((entry) => entry.port)
  return {
    source: flow.source,
    target: flow.target,
    packets: flow.packets,
    bytes: flow.bytes,
    size: formatBytes(flow.bytes),
    protocols: JSON.parse(flow.protocols) as string[],
    differentPortsContacted: flow.portsContacted,
    busiestPorts: ports,
    // Said outright, so an answer does not present a partial list as the whole one.
    portsNotListed: Math.max(0, flow.portsContacted - ports.length),
  }
}

function parsePorts(flow: FlowRow): PortTotals[] {
  return JSON.parse(flow.topPorts) as PortTotals[]
}

function rows(requested: number | undefined): number {
  return Math.min(requested ?? DEFAULT_ROWS, MAX_ROWS)
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

function isoTime(seconds: number | null): string | null {
  return seconds === null ? null : new Date(seconds * 1000).toISOString()
}

/**
 * Llama tends to fill in every optional argument, sending "" or null for the
 * ones it does not need and "443" for numbers. Clean that up, then let zod
 * decide. Anything zod rejects goes back to the model as a tool error.
 */
function toolInput<S extends z.ZodObject>(schema: S) {
  return jsonSchema<z.infer<S>>(z.toJSONSchema(schema, { io: 'input' }) as JSONSchema7, {
    validate: (value) => {
      const result = schema.safeParse(cleanArguments(value))
      return result.success
        ? { success: true, value: result.data }
        : { success: false, error: result.error }
    },
  })
}

function cleanArguments(value: unknown): unknown {
  if (value === null || value === undefined) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null && !(typeof v === 'string' && /^(|null|none|any|all)$/i.test(v.trim())))
      .map(([key, v]) => [key, typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v]),
  )
}
