import { AIChatAgent, type OnChatMessageOptions } from '@cloudflare/ai-chat'
import {
  callable,
  getCurrentAgent,
  type AgentContext,
  type Connection,
  type ConnectionContext,
  type WSMessage,
} from 'agents'
import { createAI } from 'agents/models/ai-sdk'
import { convertToModelMessages, isStepCount, pruneMessages, streamText, wrapLanguageModel, type LanguageModel } from 'ai'
import type { CaptureStatus } from '../shared/digest'
import { CaptureStore, parseDigest } from './captureStore'
import { checkFrame } from './chatGuard'
import {
  FRAMES_PER_MINUTE,
  LIMIT_MESSAGES,
  neuronsFor,
  QUESTION_ESTIMATE,
  RETENTION_DAYS,
  SESSION_LIMITS,
  visitorFrom,
  type LimitKind,
} from './limits'
import { systemPrompt } from './prompt'
import { requireLookup } from './requireLookup'
import { createCaptureTools } from './tools'
import type { Ticket } from './usageLimiter'

export const MODEL_ID = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'

const MAX_STEPS = 5
const MAX_OUTPUT_TOKENS = 500
const MESSAGES_FOR_MODEL = 10
const INTERRUPTED = 'The answer was interrupted. Ask again.'
const EXPIRY_KEY = 'expiry'
const DAY_MS = 24 * 60 * 60 * 1000

interface ConnectionState {
  visitor: string
}

/**
 * One instance per browser session. A Durable Object is a single-threaded
 * object with its own private SQLite database, so each session's digest and
 * chat history live in one place that no other session can reach.
 */
export class PacketAgent extends AIChatAgent<Env> {
  maxPersistedMessages = 100

  /**
   * By default the SDK restarts an interrupted answer up to five times. That would call
   * the model again without passing the limits below, so the user asks again instead.
   */
  chatRecovery = { maxInterruptedAttempts: 1, terminalMessage: INTERRUPTED }

  private readonly captures = new CaptureStore((strings, ...values) => this.sql(strings, ...values))

  /** Usage charges for questions being answered now, by request id. */
  private readonly tickets = new Map<string, Ticket>()

  /** Frames received in the current minute. Memory is enough, because a busy session stays awake. */
  private frames = { minute: 0, count: 0 }

  /** The SDK's own handler for every frame: chat, method calls and state. */
  private readonly sdkOnMessage: (connection: Connection, message: WSMessage) => void | Promise<void>

  constructor(ctx: AgentContext, env: Env) {
    super(ctx, env)
    this.captures.createTables()
    void this.sql`CREATE TABLE IF NOT EXISTS recent_requests (kind TEXT NOT NULL, at INTEGER NOT NULL)`

    // The SDK installs its handlers in its constructor. Wrap them so every frame is checked first.
    this.sdkOnMessage = this.onMessage.bind(this)
    this.onMessage = (connection, message) => this.guardMessage(connection, message)
  }

  /** Overridden in tests and in the offline demo, so neither one calls Workers AI. */
  protected chatModel(): Exclude<LanguageModel, string> {
    return createAI({ binding: this.env.AI })(MODEL_ID)
  }

  async onConnect(connection: Connection, ctx: ConnectionContext): Promise<void> {
    connection.setState({ visitor: visitorFrom(ctx.request.headers) } satisfies ConnectionState)
    await this.renewExpiry()
  }

  @callable()
  async loadCapture(input: unknown): Promise<CaptureStatus> {
    const digest = parseDigest(input)
    if (!this.allowInSession('capture')) throw new Error(LIMIT_MESSAGES.session)
    const rows = digest.hosts.length + digest.flows.length + digest.ports.length + digest.flags.length
    const reservation = await this.limiter().reserveCapture(visitorOf(getCurrentAgent().connection), rows)
    if (!reservation.ok) throw new Error(LIMIT_MESSAGES[reservation.scope])

    // Reopening the same file keeps the conversation. A different one starts fresh,
    // so answers about the old capture cannot be mistaken for answers about the new one.
    if (this.captures.isDifferentFrom(digest)) await this.clearMessages()
    this.ctx.storage.transactionSync(() => this.captures.save(digest))
    return this.captures.status()
  }

  @callable()
  async getStatus(): Promise<CaptureStatus> {
    return this.captures.status()
  }

  /** Deletes the digest and the whole conversation. */
  @callable()
  async clearSession(): Promise<CaptureStatus> {
    this.ctx.storage.transactionSync(() => this.captures.clear())
    await this.clearMessages()
    return this.captures.status()
  }

  /** Runs on a schedule when a session has not been opened for a while. Clients cannot call it. */
  async expireSession(): Promise<void> {
    await this.destroy()
  }

  /** The app has no shared state, so clients may not write any. */
  validateStateChange(_nextState: unknown, source: Connection | 'server'): void {
    if (source !== 'server') throw new Error('State is read-only.')
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions): Promise<Response> {
    // Every model call must have been charged first, whichever way the SDK got here.
    const settle = this.settlement(options?.requestId)
    if (!settle) return new Response(INTERRUPTED)

    const recent = this.messages.slice(-MESSAGES_FOR_MODEL)
    const result = streamText({
      model: wrapLanguageModel({ model: this.chatModel(), middleware: requireLookup('getCaptureSummary') }),
      system: systemPrompt(this.captures),
      messages: pruneMessages({
        messages: await convertToModelMessages(recent),
        toolCalls: 'before-last-message',
        emptyMessages: 'remove',
      }),
      tools: createCaptureTools(this.captures),
      stopWhen: isStepCount(MAX_STEPS),
      prepareStep: ({ stepNumber }) => {
        // Asking for a lookup in the prompt is not enough. A model that skips it can invent numbers.
        if (stepNumber === 0) return { toolChoice: 'required' }
        // On the last step the model has to answer with what it already has.
        return stepNumber === MAX_STEPS - 1 ? { toolChoice: 'none' } : undefined
      },
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      maxRetries: 1,
      temperature: 0.1,
      abortSignal: options?.abortSignal,
      onStepEnd: ({ usage }) => settle(neuronsFor(usage)),
      // The default handler logs the whole error, which includes the prompt.
      onError: ({ error }) => console.error('Model call failed:', error instanceof Error ? error.name : 'unknown'),
    })
    return result.toUIMessageStreamResponse({ onError: describeModelError })
  }

  private async guardMessage(connection: Connection, message: WSMessage): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000)
    if (this.frames.minute !== minute) this.frames = { minute, count: 0 }
    if (++this.frames.count > FRAMES_PER_MINUTE) return connection.close(1008, LIMIT_MESSAGES.session)

    const verdict = checkFrame(message, (id) => this.messages.some((stored) => stored.id === id))
    if (verdict.action === 'pass') return this.sdkOnMessage(connection, message)
    if (verdict.action === 'reject') return refuseQuestion(connection, verdict.requestId, verdict.reason)

    const { requestId, frame } = verdict
    if (!this.captures.meta()) {
      return refuseQuestion(connection, requestId, 'Open a capture first, then ask about it.')
    }
    if (!this.allowInSession('question')) return refuseQuestion(connection, requestId, LIMIT_MESSAGES.session)
    const reservation = await this.limiter().reserveQuestion(visitorOf(connection))
    if (!reservation.ok) return refuseQuestion(connection, requestId, LIMIT_MESSAGES[reservation.scope])

    this.tickets.set(requestId, reservation.ticket)
    await this.sdkOnMessage(connection, frame)
  }

  /** Allows a fixed number of requests per minute in this session. */
  private allowInSession(kind: LimitKind): boolean {
    const now = Date.now()
    void this.sql`DELETE FROM recent_requests WHERE at <= ${now - 60_000}`
    const [{ total }] = this.sql<{ total: number }>`
      SELECT COUNT(*) AS total FROM recent_requests WHERE kind = ${kind}`
    if (total >= SESSION_LIMITS[kind]) return false
    void this.sql`INSERT INTO recent_requests (kind, at) VALUES (${kind}, ${now})`
    return true
  }

  /** Replaces the estimate charged for a question with what each model call really used. */
  private settlement(requestId = ''): ((neurons: number) => Promise<void>) | null {
    const ticket = this.tickets.get(requestId)
    if (!ticket) return null
    this.tickets.delete(requestId)
    let credit = QUESTION_ESTIMATE
    return async (neurons) => {
      await this.limiter().adjust(ticket, neurons - credit)
      credit = 0
    }
  }

  private limiter() {
    return this.env.UsageLimiter.getByName('global')
  }

  /** Moves the deletion date back, at most once a day to save database writes. */
  private async renewExpiry(): Promise<void> {
    const previous = this.ctx.storage.kv.get<{ id: string; at: number }>(EXPIRY_KEY)
    if (previous && Date.now() - previous.at < DAY_MS) return
    if (previous) await this.cancelSchedule(previous.id)
    const { id } = await this.schedule((RETENTION_DAYS * DAY_MS) / 1000, 'expireSession')
    this.ctx.storage.kv.put(EXPIRY_KEY, { id, at: Date.now() })
  }

  /**
   * Replays the frame the SDK's own clear button sends. It stops any running answer, deletes
   * the messages and stream buffers, and tells every open tab.
   */
  private async clearMessages(): Promise<void> {
    await this.sdkOnMessage({ id: '' } as Connection, JSON.stringify({ type: 'cf_agent_chat_clear' }))
  }
}

function visitorOf(connection: Connection | undefined): string {
  return (connection?.state as ConnectionState | null | undefined)?.visitor ?? 'unknown'
}

/** Ends the browser's request with an error it can show. Nothing is stored. */
function refuseQuestion(connection: Connection, requestId: string | null, reason: string): void {
  if (requestId === null) return
  connection.send(
    JSON.stringify({ type: 'cf_agent_use_chat_response', id: requestId, body: reason, done: true, error: true }),
  )
}

/** Turns a model error into something safe to show. Details stay on the server. */
function describeModelError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/4006|daily free allocation|neurons/i.test(text)) return LIMIT_MESSAGES.everyone
  return 'The AI model could not answer. Try again in a moment.'
}
