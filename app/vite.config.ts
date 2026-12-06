import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: true, global: true, process: true } }),
  ],
  server: { port: 4173 },
  preview: {
    port: 4173,
    proxy: { '/api': 'http://127.0.0.1:4174' },
  },
});
