import { computeFlags } from '../../src/client/capture/flags'
import type { L4Protocol, PacketRecord } from '../../src/client/capture/pcap'
import { parsePcapFileToGraph, type CommunicationGraph } from '../../src/client/capture/pcapGraph'
import { buildDigest } from '../../src/client/capture/buildDigest'
import { buildSampleCapture } from '../../scripts/sampleCapture'

export function digestSample() {
  const graph = parsePcapFileToGraph(buildSampleCapture())
  const flags = computeFlags(graph)
  return { graph, flags, digest: buildDigest(graph, flags) }
}

type PacketInput = Partial<PacketRecord> & Pick<PacketRecord, 'src' | 'dst'>

/** Builds a graph from a list of packets, for cases the sample does not cover. */
export function graphFrom(inputs: PacketInput[]): CommunicationGraph {
  const packets: PacketRecord[] = inputs.map((input, i) => ({
    index: i + 1,
    timestampSec: 1000 + i,
    timestampUsec: 0,
    srcPort: 40000,
    dstPort: 443,
    protocol: 'TCP' as L4Protocol,
    ipLength: 100,
    tcpFlags: 0x10,
    isFragment: false,
    payload: new Uint8Array(),
    ...input,
  }))
  const nodes = new Map<string, CommunicationGraph['nodes'][number]>()
  const edges = new Map<string, CommunicationGraph['edges'][number]>()
  const node = (ip: string) => {
    if (!nodes.has(ip)) {
      nodes.set(ip, {
        id: ip, ip, incomingPackets: 0, outgoingPackets: 0, incomingBytes: 0, outgoingBytes: 0,
        totalPackets: 0, totalBytes: 0,
      })
    }
    return nodes.get(ip)!
  }
  let bytes = 0
  for (const p of packets) {
    bytes += p.ipLength
    const from = node(p.src)
    from.outgoingPackets += 1
    from.outgoingBytes += p.ipLength
    const to = node(p.dst)
    to.incomingPackets += 1
    to.incomingBytes += p.ipLength
    for (const n of [from, to]) {
      n.totalPackets += 1
      n.totalBytes += p.ipLength
    }
    const id = `${p.src}>${p.dst}`
    const edge = edges.get(id) ?? { id, source: p.src, target: p.dst, packets: 0, bytes: 0, protocols: [p.protocol] }
    edge.packets += 1
    edge.bytes += p.ipLength
    edges.set(id, edge)
  }
  return {
    summary: {
      totalPackets: packets.length, ipv4Packets: packets.length, processedPackets: packets.length,
      skippedPackets: 0, bytes, nodeCount: nodes.size, edgeCount: edges.size,
    },
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    packets,
  }
}
