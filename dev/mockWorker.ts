import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { PacketAgent as RealPacketAgent } from '../src/server/agent'
import { createFakeModel } from './fakeModel'

export { default, UsageLimiter } from '../src/server/index'

/** The real agent with a model on this computer, or a scripted one, in place of Workers AI. */
export class PacketAgent extends RealPacketAgent {
  protected chatModel(): Exclude<LanguageModel, string> {
    const { LOCAL_MODEL, LOCAL_MODEL_URL } = this.env
    if (LOCAL_MODEL && LOCAL_MODEL_URL) {
      return createOpenAICompatible({
        name: 'local',
        baseURL: LOCAL_MODEL_URL,
        includeUsage: true,
        // Llama 3.3 does not reason first, and hidden reasoning would use up the answer's token limit.
        transformRequestBody: (body) => ({ ...body, reasoning_effort: 'none' }),
      })(LOCAL_MODEL)
    }
    return createFakeModel(this.env.FAKE_MODEL_DELAY_MS ?? 0)
  }
}
