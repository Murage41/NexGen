import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { stationAppServiceWorker } from '../shared/pwa/serviceWorkerPlugin';

const isElectron = process.env.ELECTRON === 'true';

export default defineConfig(async () => {
  const plugins: any[] = [react()];
  // The installed NexGen window keeps its screens on the PC, so it opens (and shows
  // "Starting NexGen…") even before NexGen is running. Not for the old Electron build.
  if (!isElectron) plugins.push(stationAppServiceWorker(path.resolve(__dirname, '../shared/pwa/sw.js')));

  if (isElectron) {
    const electron = (await import('vite-plugin-electron')).default;
    const electronRenderer = (await import('vite-plugin-electron-renderer')).default;
    plugins.push(
      electron([
        { entry: 'src/main/index.ts' },
        {
          entry: 'src/preload/index.ts',
          onstart(args: any) { args.reload(); },
        },
      ]),
      electronRenderer(),
    );
  }

  return {
    plugins,
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src/renderer'),
      },
    },
  };
});
