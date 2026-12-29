/**
 * Builds a small synthetic classic .pcap. Nothing here comes from a real network.
 *
 * It contains normal web and DNS traffic, a port scan, and one large upload.
 * Only the packet headers are written, while the IP length field keeps the full
 * size. That is how a real capture with a short snap length looks, and it keeps
 * a 6 MB transfer down to a few hundred kilobytes on disk.
 */

export const SAMPLE = {
  scanner: '10.0.0.66',
  scanTarget: '10.0.0.20',
  scanPorts: [
    21, 22, 23, 25, 53, 80, 110, 111, 135, 139, 143, 161, 389, 443, 445, 465, 514, 587, 636, 993,
    995, 1433, 1521, 2049, 3000, 3306, 3389, 5000, 5432, 5900, 5985, 6379, 8000, 8080, 8443, 8888,
    9000, 9200, 11211, 27017,
  ],
  uploader: '10.0.0.42',
  uploadTarget: '203.0.113.50',
  uploadPackets: 4000,
  resolver: '10.0.0.1',
  clients: ['10.0.0.10', '10.0.0.11', '10.0.0.12'],
  // Addresses from the ranges reserved for documentation (RFC 5737).
  webServers: ['198.51.100.10', '198.51.100.23', '192.0.2.80'],
} as const

const START_SEC = Date.UTC(2026, 0, 15, 10, 0, 0) / 1000
const DURATION_SEC = 600
const SNAP_LENGTH = 54 // Ethernet (14) + IPv4 (20) + TCP (20)

const FIN = 0x01
const SYN = 0x02
const RST = 0x04
const PSH = 0x08
const ACK = 0x10

interface Endpoints {
  src: string
  dst: string
  srcPort: number
  dstPort: number
}

interface Packet extends Endpoints {
  time: number
  ipLength: number
  tcpFlags?: number // absent means UDP
}

/** Small seeded generator, so the file is identical on every run. */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildPackets(): Packet[] {
  const random = seededRandom(20260115)
  const packets: Packet[] = []

  // Normal browsing: a DNS lookup, then a short web session with a download.
  for (let i = 0; i < 60; i++) {
    const client = SAMPLE.clients[i % SAMPLE.clients.length]
    const server = SAMPLE.webServers[Math.floor(random() * SAMPLE.webServers.length)]
    const port = 49152 + Math.floor(random() * 12000)
    let time = random() * (DURATION_SEC - 20)

    const dns = { src: client, dst: SAMPLE.resolver, srcPort: port, dstPort: 53 }
    packets.push({ ...dns, time, ipLength: 60 + Math.floor(random() * 20) })
    time += 0.02
    packets.push({ time, src: dns.dst, dst: dns.src, srcPort: 53, dstPort: port, ipLength: 120 })

    const up = { src: client, dst: server, srcPort: port, dstPort: random() < 0.85 ? 443 : 80 }
    const down = { src: server, dst: client, srcPort: up.dstPort, dstPort: port }
    const send = (direction: Endpoints, tcpFlags: number, ipLength: number) => {
      time += 0.01 + random() * 0.05
      packets.push({ ...direction, time, tcpFlags, ipLength })
    }
    send(up, SYN, 60)
    send(down, SYN | ACK, 60)
    send(up, ACK, 52)
    send(up, PSH | ACK, 300 + Math.floor(random() * 500))
    const segments = 4 + Math.floor(random() * 12)
    for (let s = 0; s < segments; s++) {
      send(down, s === segments - 1 ? PSH | ACK : ACK, 1500)
      if (s % 2 === 1) send(up, ACK, 52)
    }
    send(up, FIN | ACK, 52)
    send(down, FIN | ACK, 52)
  }

  // Port scan: one SYN to each port. Open ports answer, closed ones reset.
  const open = new Set([22, 80, 443])
  SAMPLE.scanPorts.forEach((dstPort, i) => {
    const time = 180 + i * 0.05
    const srcPort = 41000 + i
    const { scanner, scanTarget } = SAMPLE
    packets.push({ time, src: scanner, dst: scanTarget, srcPort, dstPort, tcpFlags: SYN, ipLength: 44 })
    packets.push({
      time: time + 0.001,
      src: scanTarget,
      dst: scanner,
      srcPort: dstPort,
      dstPort: srcPort,
      tcpFlags: open.has(dstPort) ? SYN | ACK : RST | ACK,
      ipLength: open.has(dstPort) ? 44 : 40,
    })
  })

  // Large upload: about 6 MB out, with only small acknowledgements coming back.
  for (let i = 0; i < SAMPLE.uploadPackets; i++) {
    const time = 320 + i * 0.03
    const out = { src: SAMPLE.uploader, dst: SAMPLE.uploadTarget, srcPort: 50555, dstPort: 443 }
    packets.push({ ...out, time, tcpFlags: PSH | ACK, ipLength: 1500 })
    if (i % 2 === 1) {
      packets.push({
        time: time + 0.01,
        src: out.dst,
        dst: out.src,
        srcPort: out.dstPort,
        dstPort: out.srcPort,
        tcpFlags: ACK,
        ipLength: 52,
      })
    }
  }

  return packets.sort((a, b) => a.time - b.time)
}

function writeIp(view: DataView, offset: number, ip: string) {
  ip.split('.').forEach((octet, i) => view.setUint8(offset + i, Number(octet)))
}

function ipChecksum(view: DataView, offset: number): number {
  let sum = 0
  for (let i = 0; i < 20; i += 2) sum += view.getUint16(offset + i, false)
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16)
  return ~sum & 0xffff
}

export function buildSampleCapture(): ArrayBuffer {
  const packets = buildPackets()
  const captured = packets.map((p) => (p.tcpFlags === undefined ? 42 : SNAP_LENGTH))
  const buffer = new ArrayBuffer(24 + captured.reduce((sum, length) => sum + 16 + length, 0))
  const view = new DataView(buffer)

  // Global header: little endian, version 2.4, Ethernet.
  view.setUint32(0, 0xa1b2c3d4, true)
  view.setUint16(4, 2, true)
  view.setUint16(6, 4, true)
  view.setUint32(16, SNAP_LENGTH, true)
  view.setUint32(20, 1, true)

  let offset = 24
  packets.forEach((p, i) => {
    const micros = Math.round(p.time * 1e6)
    view.setUint32(offset, START_SEC + Math.floor(micros / 1e6), true)
    view.setUint32(offset + 4, micros % 1e6, true)
    view.setUint32(offset + 8, captured[i], true)
    view.setUint32(offset + 12, 14 + p.ipLength, true)

    const eth = offset + 16
    view.setUint8(eth, 0x02) // locally administered MAC addresses
    view.setUint8(eth + 6, 0x02)
    view.setUint16(eth + 12, 0x0800, false)

    const ip = eth + 14
    const isTcp = p.tcpFlags !== undefined
    view.setUint8(ip, 0x45)
    view.setUint16(ip + 2, p.ipLength, false)
    view.setUint16(ip + 4, i & 0xffff, false)
    view.setUint8(ip + 8, 64)
    view.setUint8(ip + 9, isTcp ? 6 : 17)
    writeIp(view, ip + 12, p.src)
    writeIp(view, ip + 16, p.dst)
    view.setUint16(ip + 10, ipChecksum(view, ip), false)

    const l4 = ip + 20
    view.setUint16(l4, p.srcPort, false)
    view.setUint16(l4 + 2, p.dstPort, false)
    if (isTcp) {
      view.setUint8(l4 + 12, 0x50)
      view.setUint8(l4 + 13, p.tcpFlags!)
      view.setUint16(l4 + 14, 64240, false)
    } else {
      view.setUint16(l4 + 4, p.ipLength - 20, false)
    }
    offset += 16 + captured[i]
  })

  return buffer
}
