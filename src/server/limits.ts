/** Rates for the Llama 3.3 70B model, in Neurons per token. Neurons are how Workers AI meters usage. */
const NEURONS_PER_INPUT_TOKEN = 26_668 / 1_000_000
const NEURONS_PER_OUTPUT_TOKEN = 204_805 / 1_000_000

/** Counted when a question arrives, then corrected once the real token counts are known. */
export const QUESTION_ESTIMATE = 400

export const SESSION_LIMITS = { question: 6, capture: 10 } as const // per minute

/** WebSocket frames per minute in one session. The page sends only a few for each question. */
export const FRAMES_PER_MINUTE = 40

/**
 * Database rows each action writes, measured in the local runtime and rounded up.
 * The Workers free plan allows 100,000 a day for the whole account. Past that, no
 * Durable Object on the account can start until midnight UTC.
 */
export const WRITES = { newSession: 80, question: 60 } as const

/** Storing a digest replaces the old one, and both the delete and the insert count. */
export function captureWrites(rows: number): number {
  return 60 + 3 * rows
}

/** The Neuron limits are in wrangler.jsonc. */
export const DAILY_LIMITS = {
  writes: { visitor: 15_000, everyone: 70_000 },
  visits: { visitor: 300, everyone: 4_000 },
} as const

export const RETENTION_DAYS = 30

export type LimitKind = keyof typeof SESSION_LIMITS

export const LIMIT_MESSAGES = {
  session: 'That is a lot of requests at once. Wait a minute and try again.',
  visitor: "You have reached today's limit for one visitor. It resets at midnight UTC.",
  everyone:
    "The app has reached today's free limit for all visitors. It resets at midnight UTC. The rest of the page still works.",
} as const

export function neuronsFor(usage: { inputTokens?: number; outputTokens?: number }): number {
  return (
    (usage.inputTokens ?? 0) * NEURONS_PER_INPUT_TOKEN + (usage.outputTokens ?? 0) * NEURONS_PER_OUTPUT_TOKEN
  )
}

/**
 * Groups addresses into visitors. One IPv6 customer usually holds a whole /64,
 * so only the first half of the address counts.
 */
export function visitorFrom(headers: Headers): string {
  const ip = headers.get('CF-Connecting-IP')?.trim().toLowerCase()
  if (!ip) return 'unknown'
  if (!ip.includes(':')) return ip
  const [head, tail] = ip.split('::')
  const start = head === '' ? [] : head.split(':')
  const end = tail ? tail.split(':') : []
  const groups =
    tail === undefined ? start : [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end]
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}
