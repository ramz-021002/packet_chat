import { createAI } from 'agents/models/ai-sdk'

export const MODEL_ID = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'

/**
 * This library sends Workers AI requests through the account's default AI Gateway, which
 * stores every prompt and answer unless each request asks it not to.
 */
export function createModel(binding: Ai) {
  return createAI({ binding, collectLog: false })(MODEL_ID)
}
