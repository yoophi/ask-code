import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: 1426,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/private/**', '**/Private/**'] },
  },
  build: { target: 'es2022' },
})
