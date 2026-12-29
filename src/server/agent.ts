import { AIChatAgent, type OnChatMessageOptions } from '@cloudflare/ai-chat'
import { callable, type AgentContext, type Connection, type WSMessage } from 'agents'
import { createAI } from 'agents/models/ai-sdk'
import { convertToModelMessages, isStepCount, pruneMessages, streamText, type LanguageModel } from 'ai'
import type { CaptureStatus } from '../shared/digest'
import { CaptureStore, parseDigest } from './captureStore'
import { systemPrompt } from './prompt'
import { createCaptureTools } from './tools'

export const MODEL_ID = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'

const MAX_STEPS = 5
const MAX_OUTPUT_TOKENS = 500
const MESSAGES_FOR_MODEL = 10

/**
 * One instance per browser session. A Durable Object is a single-threaded
 * object with its own private SQLite database, so each session's digest and
 * chat history live in one place that no other session can reach.
 */
export class PacketAgent extends AIChatAgent<Env> {
  maxPersistedMessages = 100

  protected readonly captures = new CaptureStore((strings, ...values) => this.sql(strings, ...values))

  /** The SDK's own handler for chat frames. */
  private readonly sdkOnMessage: (connection: Connection, message: WSMessage) => void | Promise<void>

  constructor(ctx: AgentContext, env: Env) {
    super(ctx, env)
    this.captures.createTables()
    this.sdkOnMessage = this.onMessage.bind(this)
  }

  /** Overridden in tests and in the offline demo, so neither one calls Workers AI. */
  protected chatModel(): LanguageModel {
    return createAI({ binding: this.env.AI })(MODEL_ID)
  }

  @callable()
  async loadCapture(input: unknown): Promise<CaptureStatus> {
    const digest = parseDigest(input)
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

  /**
   * Replays the frame the SDK's own clear button sends. It stops any running answer, deletes
   * the messages and stream buffers, and tells every open tab.
   */
  private async clearMessages(): Promise<void> {
    await this.sdkOnMessage({ id: '' } as Connection, JSON.stringify({ type: 'cf_agent_chat_clear' }))
  }

  /** The app has no shared state, so clients may not write any. */
  validateStateChange(_nextState: unknown, source: Connection | 'server'): void {
    if (source !== 'server') throw new Error('State is read-only.')
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions): Promise<Response> {
    const recent = this.messages.slice(-MESSAGES_FOR_MODEL)
    const result = streamText({
      model: this.chatModel(),
      system: systemPrompt(this.captures),
      messages: pruneMessages({
        messages: await convertToModelMessages(recent),
        toolCalls: 'before-last-message',
        emptyMessages: 'remove',
      }),
      tools: createCaptureTools(this.captures),
      stopWhen: isStepCount(MAX_STEPS),
      // On the last step the model has to answer with what it already has.
      prepareStep: ({ stepNumber }) => (stepNumber === MAX_STEPS - 1 ? { toolChoice: 'none' } : undefined),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      temperature: 0.1,
      abortSignal: options?.abortSignal,
    })
    return result.toUIMessageStreamResponse()
  }
}
