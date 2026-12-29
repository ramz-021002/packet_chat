import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// agents() adds the decorator transform that @callable() needs.
// cloudflare() runs the Worker in workerd during dev and builds it next to the React app.
export default defineConfig({
  plugins: [agents(), react(), cloudflare()],
})
