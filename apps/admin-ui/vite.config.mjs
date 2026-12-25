import { defineConfig } from 'vite';
import tailwind from '@tailwindcss/vite';
export default defineConfig({
  base: '/admin/',
  plugins: [tailwind()],
  server: {
    host: '127.0.0.1',
    port: 3002,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/socket.io': { target: 'ws://127.0.0.1:3000', ws: true },
    },
  },
});
