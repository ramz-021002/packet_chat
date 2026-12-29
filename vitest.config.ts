import { cloudflareTest } from '@cloudflare/vitest-plugin'
import agents from 'agents/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        // Plain functions that run in the browser.
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'], environment: 'node' },
      },
      {
        // The Worker and Durable Objects, run in workerd with the scripted model.
        plugins: [
          agents(),
          cloudflareTest({
            wrangler: { configPath: './dev/wrangler.mock.jsonc' },
            miniflare: { bindings: { FAKE_MODEL_DELAY_MS: 0 } },
            remoteBindings: false,
          }),
        ],
        test: { name: 'worker', include: ['test/worker/**/*.test.ts'] },
      },
    ],
  },
})
