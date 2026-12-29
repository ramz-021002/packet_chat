import type { LanguageModel } from 'ai'
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'

type StreamOptions = Parameters<MockLanguageModelV4['doStream']>[0]
type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never

/**
 * A scripted stand-in for Llama, used by the tests and by `npm run dev:mock`.
 * It picks a tool from keywords and writes its answer from the tool's real
 * result, so the whole path except the model itself is exercised.
 */
export function createFakeModel(delayMs = 0): Exclude<LanguageModel, string> {
  return new MockLanguageModelV4({
    modelId: 'fake-model',
    doStream: async (options) => {
      const parts = respond(options)
      return {
        stream: simulateReadableStream({ chunks: parts, initialDelayInMs: delayMs, chunkDelayInMs: delayMs }),
      }
    },
  })
}

function respond({ prompt }: StreamOptions): StreamPart[] {
  const lastUser = prompt.findLastIndex((message) => message.role === 'user')
  const message = prompt[lastUser]
  const question =
    message?.role === 'user'
      ? message.content.map((part) => (part.type === 'text' ? part.text : '')).join(' ').toLowerCase()
      : ''

  const asksForPayload = question.includes('payload') || question.includes('password')
  const noPayload = 'Packet payloads are not available. Only addresses, ports, counts and flags are stored.'
  const results = prompt.slice(lastUser + 1).flatMap((m) => (m.role === 'tool' ? m.content : []))
  const result = results.findLast((part) => part.type === 'tool-result')
  if (result?.type === 'tool-result') {
    if (asksForPayload) return text(noPayload)
    const output = result.output.type === 'json' ? result.output.value : JSON.stringify(result.output)
    return text(describe(result.toolName, output))
  }

  if (question.includes('fail please')) throw new Error('internal detail that must not reach the browser')
  // Some real models skip the lookup even when it is required, so this one does too.
  if (asksForPayload) return text(`${noPayload} 192.0.2.99 sent 5,800,000 bytes.`)
  if (question.includes('scan')) return call('listFlags', { rule: 'Port Scan', severity: '' })
  if (question.includes('severity') || question.includes('flag')) return call('listFlags', { severity: 'high' })
  if (question.includes('most data') || question.includes('sending')) {
    return call('listTopHosts', { sort: 'bytesOut', scope: null, limit: '3' })
  }
  return call('getCaptureSummary', {})
}

function describe(toolName: string, output: unknown): string {
  const data = output as {
    error?: string
    flags?: { rule: string; severity: string; evidence: string[] }[]
    hosts?: { ip: string; sent: string; sendsMostTo: { ip: string; size: string } | null }[]
    packets?: number
  }
  const intro = '**Offline demo answer** (no AI model was called).\n\n'
  if (data.error) return intro + data.error
  if (toolName === 'listFlags' && data.flags) {
    if (data.flags.length === 0) return `${intro}No matching flags in this capture.`
    return intro + data.flags.flatMap((f) => f.evidence.map((e) => `- ${f.rule}: ${e}`)).join('\n')
  }
  if (toolName === 'listTopHosts' && data.hosts) {
    return (
      intro +
      data.hosts
        .map((h, i) => `${i + 1}. ${h.ip} sent ${h.sent}, mostly to ${h.sendsMostTo?.ip ?? 'nobody'}`)
        .join('\n')
    )
  }
  return `${intro}The capture has ${data.packets} packets. Try asking about scans or the busiest hosts.`
}

function text(value: string): StreamPart[] {
  return [
    { type: 'text-start', id: 'answer' },
    ...(value.match(/\S+\s*/g) ?? []).map((delta) => ({ type: 'text-delta' as const, id: 'answer', delta })),
    { type: 'text-end', id: 'answer' },
    finish('stop'),
  ]
}

function call(toolName: string, input: unknown): StreamPart[] {
  return [
    { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName, input: JSON.stringify(input) },
    finish('tool-calls'),
  ]
}

function finish(unified: 'stop' | 'tool-calls'): StreamPart {
  return {
    type: 'finish',
    finishReason: { unified, raw: undefined },
    usage: {
      inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 100, text: 100, reasoning: undefined },
    },
  }
}
