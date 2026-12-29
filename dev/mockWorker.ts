import type { LanguageModel } from 'ai'
import { PacketAgent as RealPacketAgent } from '../src/server/agent'
import { createFakeModel } from './fakeModel'

export { default, UsageLimiter } from '../src/server/index'

/** The real agent with a scripted model in place of Workers AI. */
export class PacketAgent extends RealPacketAgent {
  protected chatModel(): LanguageModel {
    return createFakeModel(this.env.FAKE_MODEL_DELAY_MS ?? 0)
  }
}
