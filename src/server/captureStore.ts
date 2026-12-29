import {
  digestSchema,
  digestSize,
  MAX_DIGEST_BYTES,
  type CaptureStatus,
  type Digest,
} from '../shared/digest'

/** The Agents SDK tagged template. Every ${value} is sent as a bound parameter. */
export type SqlTag = <T = Record<string, string | number | boolean | null>>(
  strings: TemplateStringsArray,
  ...values: (string | number | boolean | null)[]
) => T[]

export type HostSort = 'bytesOut' | 'bytesIn' | 'packets'
export type Scope = 'internal' | 'external'

export interface HostRow {
  ip: string
  internal: number
  packetsIn: number
  packetsOut: number
  bytesIn: number
  bytesOut: number
  flags: string
}

export interface FlowRow {
  source: string
  target: string
  packets: number
  bytes: number
  protocols: string
  portsContacted: number
  topPorts: string
}

export interface FlowFilter {
  source?: string
  target?: string
  protocol?: string
  port?: number
}

type Meta = Pick<Digest, 'createdAt' | 'summary' | 'timeline' | 'truncated'>
export type FlagGroup = Digest['flags'][number]
export type PortRow = Digest['ports'][number]
export type PortTotals = Digest['flows'][number]['topPorts'][number]

/**
 * Keeps one capture digest in the Durable Object's SQLite database.
 * All SQL lives here, and all of it is parameterized.
 */
export class CaptureStore {
  private readonly sql: SqlTag

  /** Kept in memory, so asking for the status again reads no rows. */
  private cachedStatus: CaptureStatus | null = null

  constructor(sql: SqlTag) {
    this.sql = sql
  }

  createTables(): void {
    void this.sql`CREATE TABLE IF NOT EXISTS capture_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT NOT NULL
    )`
    void this.sql`CREATE TABLE IF NOT EXISTS capture_hosts (
      ip TEXT PRIMARY KEY,
      internal INTEGER NOT NULL,
      packets_in INTEGER NOT NULL,
      packets_out INTEGER NOT NULL,
      bytes_in INTEGER NOT NULL,
      bytes_out INTEGER NOT NULL,
      flags TEXT NOT NULL
    ) WITHOUT ROWID`
    void this.sql`CREATE TABLE IF NOT EXISTS capture_flows (
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      packets INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      protocols TEXT NOT NULL,
      ports_contacted INTEGER NOT NULL,
      top_ports TEXT NOT NULL,
      PRIMARY KEY (source, target)
    ) WITHOUT ROWID`
    void this.sql`CREATE TABLE IF NOT EXISTS capture_ports (
      port INTEGER NOT NULL,
      protocol TEXT NOT NULL,
      packets INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      sources INTEGER NOT NULL,
      targets INTEGER NOT NULL,
      PRIMARY KEY (port, protocol)
    ) WITHOUT ROWID`
    void this.sql`CREATE TABLE IF NOT EXISTS capture_flags (
      rule TEXT NOT NULL,
      severity TEXT NOT NULL,
      count INTEGER NOT NULL,
      host_count INTEGER NOT NULL,
      hosts TEXT NOT NULL,
      PRIMARY KEY (rule, severity)
    ) WITHOUT ROWID`
  }

  clear(): void {
    this.cachedStatus = null
    void this.sql`DELETE FROM capture_meta`
    void this.sql`DELETE FROM capture_hosts`
    void this.sql`DELETE FROM capture_flows`
    void this.sql`DELETE FROM capture_ports`
    void this.sql`DELETE FROM capture_flags`
  }

  /** Replaces the stored capture. Call inside a transaction with a parsed digest. */
  save(digest: Digest): void {
    this.clear()
    const { createdAt, summary, timeline, truncated } = digest
    const meta: Meta = { createdAt, summary, timeline, truncated }
    void this.sql`INSERT INTO capture_meta (id, data) VALUES (1, ${JSON.stringify(meta)})`

    // Each list goes in as one JSON parameter and SQLite unpacks it with json_each.
    void this.sql`INSERT OR REPLACE INTO capture_hosts
      SELECT value->>'ip', value->>'internal', value->>'packetsIn', value->>'packetsOut',
             value->>'bytesIn', value->>'bytesOut', value->'flags'
      FROM json_each(${JSON.stringify(digest.hosts)})`
    void this.sql`INSERT OR REPLACE INTO capture_flows
      SELECT value->>'source', value->>'target', value->>'packets', value->>'bytes',
             value->'protocols', value->>'portsContacted', value->'topPorts'
      FROM json_each(${JSON.stringify(digest.flows)})`
    void this.sql`INSERT OR REPLACE INTO capture_ports
      SELECT value->>'port', value->>'protocol', value->>'packets', value->>'bytes',
             value->>'sources', value->>'targets'
      FROM json_each(${JSON.stringify(digest.ports)})`
    void this.sql`INSERT OR REPLACE INTO capture_flags
      SELECT value->>'rule', value->>'severity', value->>'count', value->>'hostCount', value->'hosts'
      FROM json_each(${JSON.stringify(digest.flags)})`
  }

  meta(): Meta | null {
    const [row] = this.sql<{ data: string }>`SELECT data FROM capture_meta WHERE id = 1`
    return row ? (JSON.parse(row.data) as Meta) : null
  }

  /** True when a capture is stored and the new one is not the same file opened again. */
  isDifferentFrom(digest: Digest): boolean {
    const meta = this.meta()
    if (!meta) return false
    const stored = [meta.summary, meta.timeline, meta.truncated]
    return JSON.stringify(stored) !== JSON.stringify([digest.summary, digest.timeline, digest.truncated])
  }

  status(): CaptureStatus {
    this.cachedStatus ??= this.readStatus()
    return this.cachedStatus
  }

  private readStatus(): CaptureStatus {
    const meta = this.meta()
    const flagCounts = { high: 0, medium: 0, low: 0 }
    for (const flag of this.flags({})) flagCounts[flag.severity] += flag.count
    return {
      loaded: meta !== null,
      createdAt: meta?.createdAt ?? null,
      summary: meta?.summary ?? null,
      truncated: meta?.truncated ?? null,
      flagCounts,
      hostIps: this.sql<{ ip: string }>`SELECT ip FROM capture_hosts`.map((row) => row.ip),
    }
  }

  topHosts(sort: HostSort, scope: Scope | null, limit: number): HostRow[] {
    const internal = scope === null ? null : Number(scope === 'internal')
    return this.sql<HostRow>`
      SELECT ip, internal, packets_in AS packetsIn, packets_out AS packetsOut,
             bytes_in AS bytesIn, bytes_out AS bytesOut, flags
      FROM capture_hosts
      WHERE (${internal} IS NULL OR internal = ${internal})
      ORDER BY CASE ${sort}
        WHEN 'bytesIn' THEN bytes_in
        WHEN 'packets' THEN packets_in + packets_out
        ELSE bytes_out
      END DESC, ip
      LIMIT ${limit}`
  }

  host(ip: string): HostRow | null {
    const [row] = this.sql<HostRow>`
      SELECT ip, internal, packets_in AS packetsIn, packets_out AS packetsOut,
             bytes_in AS bytesIn, bytes_out AS bytesOut, flags
      FROM capture_hosts WHERE ip = ${ip}`
    return row ?? null
  }

  flows(filter: FlowFilter, limit: number): { rows: FlowRow[]; matches: number } {
    const source = filter.source ?? null
    const target = filter.target ?? null
    const protocol = filter.protocol ?? null
    const port = filter.port ?? null
    const rows = this.sql<FlowRow & { matches: number }>`
      SELECT source, target, packets, bytes, protocols, ports_contacted AS portsContacted,
             top_ports AS topPorts, COUNT(*) OVER () AS matches
      FROM capture_flows
      WHERE (${source} IS NULL OR source = ${source})
        AND (${target} IS NULL OR target = ${target})
        AND (${protocol} IS NULL OR EXISTS (
          SELECT 1 FROM json_each(protocols) AS p WHERE p.value = ${protocol}))
        AND (${port} IS NULL OR EXISTS (
          SELECT 1 FROM json_each(top_ports) AS p WHERE p.value->>'port' = ${port}))
      ORDER BY bytes DESC, source, target
      LIMIT ${limit}`
    return { rows, matches: rows[0]?.matches ?? 0 }
  }

  flags(filter: { severity?: string; rule?: string }): FlagGroup[] {
    const severity = filter.severity ?? null
    const rule = filter.rule ?? null
    return this.sql<{ rule: string; severity: string; count: number; hostCount: number; hosts: string }>`
      SELECT rule, severity, count, host_count AS hostCount, hosts
      FROM capture_flags
      WHERE (${severity} IS NULL OR severity = ${severity})
        AND (${rule} IS NULL OR rule = ${rule})
      ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, count DESC, rule`.map(
      (row) => ({ ...row, hosts: JSON.parse(row.hosts) }) as FlagGroup,
    )
  }

  port(port: number): PortRow[] {
    return this.sql<PortRow>`
      SELECT port, protocol, packets, bytes, sources, targets
      FROM capture_ports WHERE port = ${port} ORDER BY packets DESC`
  }
}

/** Checks an untrusted value and returns a digest, or throws with a message that is safe to show. */
export function parseDigest(input: unknown): Digest {
  if (typeof input !== 'object' || input === null) {
    throw new Error('The capture summary was not in the expected format.')
  }
  if (digestSize(input) > MAX_DIGEST_BYTES) {
    throw new Error(`The capture summary is larger than ${MAX_DIGEST_BYTES / 1024} KB.`)
  }
  const result = digestSchema.safeParse(input)
  if (!result.success) {
    throw new Error('The capture summary was not in the expected format.')
  }
  return result.data
}
