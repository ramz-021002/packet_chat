import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// agents() adds the decorator transform that @callable() needs.
// cloudflare() runs the Worker in workerd during dev and builds it next to the React app.
// Mock mode swaps Workers AI for a scripted model, so it runs without a Cloudflare account.
export default defineConfig(({ mode }) => ({
  plugins: [
    agents(),
    react(),
    cloudflare({ configPath: mode === 'mock' ? './wrangler.mock.jsonc' : './wrangler.jsonc' }),
  ],
  build: { outDir: mode === 'mock' ? 'dist-mock' : 'dist' },
}))
