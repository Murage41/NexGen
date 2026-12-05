import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { stationAppServiceWorker } from '../shared/pwa/serviceWorkerPlugin';

export default defineConfig({
  plugins: [react(), stationAppServiceWorker(path.resolve(__dirname, '../shared/pwa/sw.js'))],
  base: '/mobile/',
  server: {
    port: 5174,
    host: true,
    allowedHosts: ['.ngrok-free.dev'],
  },
});
