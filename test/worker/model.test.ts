import { generateText, streamText } from 'ai'
import { describe, expect, it } from 'vitest'
import { createModel, MODEL_ID } from '../../src/server/model'

/** Stands in for Workers AI. It records how it was called, then fails, so nothing is sent. */
function recordingBinding() {
  const calls: unknown[][] = []
  const run = async (...args: unknown[]) => {
    calls.push(args)
    throw new Error('not a real model')
  }
  return { calls, binding: { run } as unknown as Ai }
}

describe('Workers AI requests', () => {
  it('tell AI Gateway not to store the prompt or the answer', async () => {
    const { calls, binding } = recordingBinding()
    const model = createModel(binding)

    await streamText({ model, prompt: 'hi', maxRetries: 0, onError: () => {} }).consumeStream()
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {})

    expect(calls).toHaveLength(2)
    for (const [modelId, , options] of calls) {
      expect(modelId).toBe(MODEL_ID)
      expect(options).toMatchObject({ gateway: { collectLog: false } })
    }
  })
})
