import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const DEV_PORT = 5173
const API_PORT = Number(process.env.WORK_DASH_PORT ?? 4200)
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`
const DEV_ORIGINS = [`http://localhost:${DEV_PORT}`, `http://127.0.0.1:${DEV_PORT}`]

export default defineConfig({
  root: resolve(import.meta.dirname, 'web'),
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'web/src'),
      '@shared': resolve(import.meta.dirname, 'shared'),
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
  },
  server: {
    port: DEV_PORT,
    strictPort: true,
    proxy: {
      '/api': {
        target: API_ORIGIN,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (DEV_ORIGINS.includes(req.headers.origin ?? '')) proxyReq.setHeader('origin', API_ORIGIN)
          })
        },
      },
    },
  },
})
