import { DurableObject } from 'cloudflare:workers'
import { DAILY_CAPTURES, QUESTION_ESTIMATE } from './limits'

export type LimitScope = 'visitor' | 'everyone'

/** Says which counters a question was charged to, so the charge can be corrected later. */
export interface Ticket {
  day: string
  visitor: string
}

export type Reservation = { ok: true; ticket: Ticket } | { ok: false; scope: LimitScope }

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
    this.sql.exec('CREATE TABLE IF NOT EXISTS salt (day TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
  }

  /** Charges the estimated cost of one question, or says which limit was hit. */
  async reserveQuestion(visitorAddress: string): Promise<Reservation> {
    return this.charge('neurons', visitorAddress, QUESTION_ESTIMATE, {
      visitor: this.env.VISITOR_DAILY_NEURONS,
      everyone: this.env.DAILY_NEURONS,
    })
  }

  async reserveCapture(visitorAddress: string): Promise<Reservation> {
    return this.charge('captures', visitorAddress, 1, DAILY_CAPTURES)
  }

  /** Adds the difference between the real cost and the estimate. */
  async adjust(ticket: Ticket, neurons: number): Promise<void> {
    if (!Number.isFinite(neurons)) return
    this.add(ticket.day, 'neurons', ticket.visitor, neurons)
    this.add(ticket.day, 'neurons', EVERYONE, neurons)
  }

  private async charge(
    kind: string,
    visitorAddress: string,
    amount: number,
    limits: Record<LimitScope, number>,
  ): Promise<Reservation> {
    const day = new Date().toISOString().slice(0, 10)
    const visitor = await this.hash(day, visitorAddress)
    // Nothing below awaits, so no other call can run between the check and the write.
    if (this.used(day, kind, EVERYONE) + amount > limits.everyone) return { ok: false, scope: 'everyone' }
    if (this.used(day, kind, visitor) + amount > limits.visitor) return { ok: false, scope: 'visitor' }
    this.add(day, kind, visitor, amount)
    this.add(day, kind, EVERYONE, amount)
    return { ok: true, ticket: { day, visitor } }
  }

  private used(day: string, kind: string, who: string): number {
    const [row] = this.sql
      .exec<{ amount: number }>('SELECT amount FROM usage WHERE day = ? AND kind = ? AND who = ?', day, kind, who)
      .toArray()
    return row?.amount ?? 0
  }

  private add(day: string, kind: string, who: string, amount: number): void {
    this.sql.exec(
      `INSERT INTO usage (day, kind, who, amount) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET amount = MAX(0, amount + excluded.amount)`,
      day,
      kind,
      who,
      amount,
    )
  }

  /**
   * Addresses are stored only as a hash. The salt is random, changes daily, and is
   * deleted with the counters, so yesterday's visitors cannot be looked up.
   */
  private async hash(day: string, address: string): Promise<string> {
    this.sql.exec('DELETE FROM usage WHERE day < ?', day)
    this.sql.exec('DELETE FROM salt WHERE day < ?', day)
    this.sql.exec('INSERT OR IGNORE INTO salt (day, value) VALUES (?, ?)', day, crypto.randomUUID())
    const { value } = this.sql.exec<{ value: string }>('SELECT value FROM salt WHERE day = ?', day).one()
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${value} ${address}`))
    return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
}
