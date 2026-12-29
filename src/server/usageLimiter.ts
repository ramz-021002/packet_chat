import { DurableObject } from 'cloudflare:workers'
import { captureWrites, DAILY_LIMITS, QUESTION_ESTIMATE, WRITES } from './limits'

export type LimitScope = 'visitor' | 'everyone'

/** Says which counters a question was charged to, so the charge can be corrected later. */
export interface Ticket {
  day: string
  visitor: string
}

export type Reservation = { ok: true; ticket: Ticket } | { ok: false; scope: LimitScope }

/** What the free plan counts: AI usage, database rows written, and requests. */
type Kind = 'neurons' | 'writes' | 'visits'
type Charges = Partial<Record<Kind, number>>

const EVERYONE = 'everyone'

/**
 * Daily limits shared by every session. There is exactly one instance. A Durable
 * Object runs one call at a time, so two questions cannot both take the last of
 * the allowance.
 */
export class UsageLimiter extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS usage (
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      who TEXT NOT NULL,
      amount REAL NOT NULL,
      PRIMARY KEY (day, kind, who)
    ) WITHOUT ROWID`)
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS sessions (day TEXT NOT NULL, who TEXT NOT NULL, PRIMARY KEY (day, who)) WITHOUT ROWID',
    )
    this.sql.exec('CREATE TABLE IF NOT EXISTS salt (day TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
  }

  /**
   * Called before a request may reach a session. Waking a new session writes its tables,
   * so a session not seen yet today costs more than coming back to one.
   */
  async admit(visitorAddress: string, session: string): Promise<Reservation> {
    const day = this.today()
    const visitor = await this.hash(day, visitorAddress)
    const who = await this.hash(day, session)
    const seen = this.sql.exec('SELECT 1 FROM sessions WHERE day = ? AND who = ?', day, who).toArray().length > 0
    const result = this.charge(day, visitor, seen ? { visits: 1 } : { visits: 1, writes: WRITES.newSession })
    if (result.ok && !seen) this.sql.exec('INSERT INTO sessions (day, who) VALUES (?, ?)', day, who)
    return result
  }

  /** Charges the estimated cost of one question, or says which limit was hit. */
  async reserveQuestion(visitorAddress: string): Promise<Reservation> {
    const day = this.today()
    const visitor = await this.hash(day, visitorAddress)
    return this.charge(day, visitor, { neurons: QUESTION_ESTIMATE, writes: WRITES.question })
  }

  /** Charges for storing a digest with this many hosts, flows, ports and flags. */
  async reserveCapture(visitorAddress: string, rows: number): Promise<Reservation> {
    const day = this.today()
    const visitor = await this.hash(day, visitorAddress)
    return this.charge(day, visitor, { writes: captureWrites(rows) })
  }

  /** Adds the difference between the real cost and the estimate. */
  async adjust(ticket: Ticket, neurons: number): Promise<void> {
    if (!Number.isFinite(neurons)) return
    this.add(ticket.day, 'neurons', ticket.visitor, neurons)
    this.add(ticket.day, 'neurons', EVERYONE, neurons)
  }

  /** All or nothing. It never awaits, so no other call can run between the check and the write. */
  private charge(day: string, visitor: string, charges: Charges): Reservation {
    const limits: Record<Kind, Record<LimitScope, number>> = {
      ...DAILY_LIMITS,
      neurons: { visitor: this.env.VISITOR_DAILY_NEURONS, everyone: this.env.DAILY_NEURONS },
    }
    const entries = Object.entries(charges) as [Kind, number][]
    for (const scope of ['everyone', 'visitor'] as const) {
      const who = scope === 'everyone' ? EVERYONE : visitor
      const over = entries.some(([kind, amount]) => this.used(day, kind, who) + amount > limits[kind][scope])
      if (over) return { ok: false, scope }
    }
    for (const [kind, amount] of entries) {
      this.add(day, kind, visitor, amount)
      this.add(day, kind, EVERYONE, amount)
    }
    return { ok: true, ticket: { day, visitor } }
  }

  private used(day: string, kind: Kind, who: string): number {
    const [row] = this.sql
      .exec<{ amount: number }>('SELECT amount FROM usage WHERE day = ? AND kind = ? AND who = ?', day, kind, who)
      .toArray()
    return row?.amount ?? 0
  }

  private add(day: string, kind: Kind, who: string, amount: number): void {
    this.sql.exec(
      `INSERT INTO usage (day, kind, who, amount) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET amount = MAX(0, amount + excluded.amount)`,
      day,
      kind,
      who,
      amount,
    )
  }

  /** The free plan resets at midnight UTC, and so do these limits. */
  private today(): string {
    return new Date().toISOString().slice(0, 10)
  }

  /**
   * Addresses and session names are stored only as a hash. The salt is random, changes
   * daily, and is deleted with the counters, so yesterday's visitors cannot be looked up.
   */
  private async hash(day: string, value: string): Promise<string> {
    let [salt] = this.sql.exec<{ value: string }>('SELECT value FROM salt WHERE day = ?', day).toArray()
    if (!salt) {
      this.sql.exec('DELETE FROM usage WHERE day < ?', day)
      this.sql.exec('DELETE FROM sessions WHERE day < ?', day)
      this.sql.exec('DELETE FROM salt WHERE day < ?', day)
      salt = { value: crypto.randomUUID() }
      this.sql.exec('INSERT INTO salt (day, value) VALUES (?, ?)', day, salt.value)
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt.value} ${value}`))
    return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
}
