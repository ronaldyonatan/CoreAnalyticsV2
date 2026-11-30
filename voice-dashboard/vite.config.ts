import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const appPackage = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appPackage.version) },
  plugins: [
    react(),
    tailwindcss(),
  ],
  base: './', // <-- Tambahkan ini agar path asset menjadi relative
  resolve: {
    dedupe: ['react', 'react-dom'],
  },

  server: {
    proxy: {
      '/voice-api': {
        //target: 'http://127.0.0.1:5001',
        target: process.env.CORE_DEV_API_TARGET || 'http://127.0.0.1:5001',
        // Preserve the browser Host (including port) so same-origin CSRF
        // validation sees the same origin through the development proxy.
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/voice-api/, ''),
      },
    },
  },
})
