import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { WEB_SECURITY_HEADERS } from './security-headers.js';

// The browser only ever talks to one origin. /api goes to the API, so the
// __Host- cookies stay first party (ADR-018).
const proxy = { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { conditions: ['source', 'module', 'browser', 'development|production'] },
  server: { host: 'localhost', port: 5173, strictPort: true, proxy },
  preview: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy,
    headers: { ...WEB_SECURITY_HEADERS },
  },
  build: {
    sourcemap: false,
    // Inlined assets would need data: in more CSP directives.
    assetsInlineLimit: 0,
  },
});
