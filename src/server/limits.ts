/** Rates for the Llama 3.3 70B model, in Neurons per token. Neurons are how Workers AI meters usage. */
const NEURONS_PER_INPUT_TOKEN = 26_668 / 1_000_000
const NEURONS_PER_OUTPUT_TOKEN = 204_805 / 1_000_000

/** Counted when a question arrives, then corrected once the real token counts are known. */
export const QUESTION_ESTIMATE = 400

export const SESSION_LIMITS = { question: 6, capture: 10 } as const // per minute
export const DAILY_CAPTURES = { visitor: 40, everyone: 300 } as const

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
