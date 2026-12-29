import type { LanguageModelMiddleware } from 'ai'

type StreamResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware['wrapStream']>>>
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never

/**
 * Makes sure an answer starts from data. When a step requires a lookup, the reply is held back
 * until it is complete. If the model skipped the lookup, its text is thrown away, because it can
 * contain invented numbers, and `fallbackTool` runs instead. The model then answers from the result.
 *
 * `toolChoice: 'required'` alone is not enough: some model servers ignore it, and the AI SDK
 * then ends the answer with an error.
 */
export function requireLookup(fallbackTool: string): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    wrapStream: async ({ doStream, params }) => {
      const result = await doStream()
      if (params.toolChoice?.type !== 'required') return result

      const held: StreamPart[] = []
      const stream = result.stream.pipeThrough(
        new TransformStream<StreamPart, StreamPart>({
          transform(part, controller) {
            held.push(part)
            if (part.type !== 'finish') return
            for (const next of withLookup(held, fallbackTool)) controller.enqueue(next)
            held.length = 0
          },
          flush(controller) {
            for (const part of held) controller.enqueue(part)
          },
        }),
      )
      return { ...result, stream }
    },
  }
}

function withLookup(parts: StreamPart[], toolName: string): StreamPart[] {
  const finish = parts.at(-1)
  const skipped = !parts.some((part) => part.type === 'tool-call' || part.type === 'error')
  if (!skipped || finish?.type !== 'finish') return parts
  if (finish.finishReason.unified !== 'stop' && finish.finishReason.unified !== 'length') return parts
  return [
    ...parts.filter((part) => part.type === 'stream-start' || part.type === 'response-metadata'),
    { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName, input: '{}' },
    { ...finish, finishReason: { unified: 'tool-calls', raw: undefined } },
  ]
}
