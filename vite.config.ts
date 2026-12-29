import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// agents() adds the decorator transform that @callable() needs.
// cloudflare() runs the Worker in workerd during dev and builds it next to the React app.
// The mock and local modes replace Workers AI, so they run without a Cloudflare account.

// The dev server calls the real model but keeps its own usage count, so it gets a small budget.
const DEV_LIMITS = { DAILY_NEURONS: 2000, VISITOR_DAILY_NEURONS: 2000 }

// `npm run dev:local` uses any server with an OpenAI-style API. The defaults are for Ollama.
const LOCAL_MODEL = {
  LOCAL_MODEL: process.env.LOCAL_MODEL ?? 'gemma4:12b',
  LOCAL_MODEL_URL: process.env.LOCAL_MODEL_URL ?? 'http://localhost:11434/v1',
  // Nothing here uses the Cloudflare allowance.
  DAILY_NEURONS: 100_000,
  VISITOR_DAILY_NEURONS: 100_000,
}

export default defineConfig(({ mode, command, isPreview }) => {
  const offline = mode === 'mock' || mode === 'local-model'
  const workersAiDev = command === 'serve' && !isPreview && !offline
  return {
    plugins: [
      agents(),
      react(),
      cloudflare({
        configPath: offline ? './dev/wrangler.mock.jsonc' : './wrangler.jsonc',
        config: workersAiDev ? { vars: DEV_LIMITS } : mode === 'local-model' ? { vars: LOCAL_MODEL } : {},
      }),
    ],
    build: { outDir: offline ? 'dist-mock' : 'dist' },
  }
})
