import { z } from 'zod'
import { RULE_DESCRIPTIONS } from '../lib/flags'

/**
 * The digest is the only thing about a capture that leaves the browser.
 *
 * It holds addresses, numbers and fixed labels. There is deliberately no field
 * for free text: no payload bytes, no file name, no strings read from packets.
 * That keeps private data out, and it means a crafted capture cannot carry
 * instructions to the model.
 */

export const DIGEST_VERSION = 1
export const MAX_DIGEST_BYTES = 256 * 1024

export const LIMITS = {
  topHosts: 100,
  hosts: 300, // the top 100 plus any flagged hosts outside it
  flows: 200,
  portsPerFlow: 8,
  ports: 50,
  flagHosts: 20,
  timelineBuckets: 60,
} as const

export const RULES = Object.keys(RULE_DESCRIPTIONS) as [string, ...string[]]
export const SEVERITIES = ['high', 'medium', 'low'] as const
export const PROTOCOLS = ['TCP', 'UDP', 'ICMP', 'OTHER'] as const

export const ipSchema = z.ipv4()
export const portSchema = z.number().int().min(0).max(65535)
export const ruleSchema = z.enum(RULES)
export const severitySchema = z.enum(SEVERITIES)
export const protocolSchema = z.enum(PROTOCOLS)

const count = z.number().int().nonnegative()
// Seconds since 1970, with a fraction. A pcap header stores seconds in 32 bits.
const timestamp = z.number().nonnegative().max(2 ** 32 + 1)

export const digestSchema = z.strictObject({
  version: z.literal(DIGEST_VERSION),
  createdAt: z.iso.datetime(),
  summary: z.strictObject({
    totalPackets: count,
    parsedPackets: count,
    skippedPackets: count,
    bytes: count,
    hosts: count,
    flows: count,
    firstSeen: timestamp.nullable(),
    lastSeen: timestamp.nullable(),
  }),
  hosts: z
    .array(
      z.strictObject({
        ip: ipSchema,
        internal: z.boolean(),
        packetsIn: count,
        packetsOut: count,
        bytesIn: count,
        bytesOut: count,
        flags: z.array(ruleSchema).max(RULES.length),
      }),
    )
    .max(LIMITS.hosts),
  flows: z
    .array(
      z.strictObject({
        source: ipSchema,
        target: ipSchema,
        packets: count,
        bytes: count,
        protocols: z.array(protocolSchema).max(PROTOCOLS.length),
        // How many different ports the source opened on the target. Replies do not count.
        portsContacted: count,
        topPorts: z
          .array(
            z.strictObject({ port: portSchema, protocol: protocolSchema, packets: count, bytes: count }),
          )
          .max(LIMITS.portsPerFlow),
      }),
    )
    .max(LIMITS.flows),
  ports: z
    .array(
      z.strictObject({
        port: portSchema,
        protocol: protocolSchema,
        packets: count,
        bytes: count,
        sources: count,
        targets: count,
      }),
    )
    .max(LIMITS.ports),
  flags: z
    .array(
      z.strictObject({
        rule: ruleSchema,
        severity: severitySchema,
        count,
        hostCount: count,
        hosts: z
          .array(
            z.strictObject({
              ip: ipSchema,
              // What the rule saw. Which of these are set depends on the rule.
              peer: ipSchema.nullable(),
              port: portSchema.nullable(),
              amount: count.nullable(),
            }),
          )
          .max(LIMITS.flagHosts),
      }),
    )
    .max(RULES.length * SEVERITIES.length),
  timeline: z.strictObject({
    bucketSeconds: z.number().nonnegative(),
    buckets: z.array(z.strictObject({ packets: count, bytes: count })).max(LIMITS.timelineBuckets),
  }),
  truncated: z.strictObject({ hosts: count, flows: count, ports: count }),
})

export type Digest = z.infer<typeof digestSchema>

export function digestSize(digest: unknown): number {
  return new TextEncoder().encode(JSON.stringify(digest)).byteLength
}

/** What the agent reports about the stored capture. */
export interface CaptureStatus {
  loaded: boolean
  createdAt: string | null
  summary: Digest['summary'] | null
  truncated: Digest['truncated'] | null
  flagCounts: Record<(typeof SEVERITIES)[number], number>
  /** Every address in the stored digest, so the UI can check the ones in an answer. */
  hostIps: string[]
}
