import { z } from 'zod'
import { MAX_MESSAGE_LENGTH } from '../shared/chat'

/** Larger than any real frame. The browser sends the visible transcript with each question. */
const MAX_FRAME_LENGTH = 2_000_000

/** Everything else a client may send: method calls, and control of an answer in progress. */
const ALLOWED_FRAMES = new Set([
  'rpc', // The SDK only runs methods marked @callable(), and each one validates its input.
  'cf_agent_chat_clear',
  'cf_agent_chat_request_cancel',
  'cf_agent_stream_resume_request',
  'cf_agent_stream_resume_ack',
])

const id = z.string().regex(/^[\w-]{1,64}$/)

const questionFrame = z.object({ id, init: z.object({ body: z.string() }) })

const questionBody = z.object({
  trigger: z.literal('submit-message').optional(),
  messages: z.array(z.unknown()).min(1),
})

const userMessage = z.object({
  id,
  role: z.literal('user'),
  parts: z.tuple([z.object({ type: z.literal('text'), text: z.string().trim().min(1) })]),
})

export type Verdict =
  | { action: 'pass' }
  | { action: 'ask'; requestId: string; frame: string }
  | { action: 'reject'; requestId: string | null; reason: string }

/**
 * Decides what to do with a WebSocket frame before the SDK sees it.
 *
 * The SDK accepts the whole transcript from the browser, including assistant
 * messages and tool results. This keeps only the newest question and rebuilds the
 * request around it, so the stored history is always the server's own and nobody
 * can hand the model a tool result that no tool produced.
 */
export function checkFrame(raw: unknown, isKnownMessage: (id: string) => boolean): Verdict {
  const refuse = (reason: string, requestId: string | null = null): Verdict => ({
    action: 'reject',
    requestId,
    reason,
  })

  if (typeof raw !== 'string' || raw.length > MAX_FRAME_LENGTH) return refuse('Message not accepted.')
  const frame = parseJson(raw)
  const type = typeof frame === 'object' && frame !== null && 'type' in frame ? frame.type : null
  if (typeof type !== 'string') return refuse('Message not accepted.')
  if (ALLOWED_FRAMES.has(type)) return { action: 'pass' }
  if (type !== 'cf_agent_use_chat_request') return refuse('Message not accepted.')

  const question = questionFrame.safeParse(frame)
  if (!question.success) return refuse('Message not accepted.')
  const requestId = question.data.id
  const body = questionBody.safeParse(parseJson(question.data.init.body))
  const message = userMessage.safeParse(body.data?.messages.at(-1))
  if (!message.success) return refuse('Send a question as plain text.', requestId)

  const text = message.data.parts[0].text
  if (text.length > MAX_MESSAGE_LENGTH) {
    return refuse(`Questions can be up to ${MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters.`, requestId)
  }
  if (isKnownMessage(message.data.id)) return refuse('That question was already sent.', requestId)

  return {
    action: 'ask',
    requestId,
    frame: JSON.stringify({
      type,
      id: requestId,
      init: {
        method: 'POST',
        body: JSON.stringify({
          trigger: 'submit-message',
          messages: [{ id: message.data.id, role: 'user', parts: [{ type: 'text', text }] }],
        }),
      },
    }),
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
