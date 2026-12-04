import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { alemProxy, anthropicProxy, plannerApi } from './server/vite-plugins.js'

export default defineConfig({
  plugins: [react(), tailwindcss(), anthropicProxy(), alemProxy(), plannerApi()],
  build: { chunkSizeWarningLimit: 3000 },
  // Saved AI City Planner projects are written while the server runs; they are data, not source.
  server: { watch: { ignored: ['**/data/planner/**'] } },
})
