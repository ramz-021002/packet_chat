// Set only for local development, by wrangler.mock.jsonc and vite.config.ts.
interface Env {
  FAKE_MODEL_DELAY_MS?: number
  LOCAL_MODEL?: string
  LOCAL_MODEL_URL?: string
}
