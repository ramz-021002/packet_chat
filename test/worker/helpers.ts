import { env } from 'cloudflare:workers'
import { buildSampleCapture } from '../../scripts/sampleCapture'
import { buildDigest } from '../../src/lib/buildDigest'
import { computeFlags } from '../../src/lib/flags'
import { parsePcapFileToGraph } from '../../src/lib/pcapGraph'

const graph = parsePcapFileToGraph(buildSampleCapture())
const digest = buildDigest(graph, computeFlags(graph), new Date('2026-01-15T12:00:00Z'))

/** A fresh copy each time, so a test can break it on purpose. */
export const sampleDigest = () => structuredClone(digest)

export function newAgent() {
  const name = crypto.randomUUID()
  return { name, stub: env.PacketAgent.getByName(name) }
}
