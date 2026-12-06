import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: true, global: true, process: true } }),
  ],
  server: { port: 4173 },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
          solana: ['@solana/web3.js', '@solana/spl-token'],
        },
      },
    },
  },
  preview: {
    port: 4173,
    proxy: { '/api': 'http://127.0.0.1:4174' },
  },
});
