import type { Plugin } from 'vite';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';

// Writes dist/sw.js from shared/pwa/sw.js with this build's file list and a build
// id, so an installed phone or PC keeps exactly this build's files and drops the
// previous build's. Used by both the phone and the desktop builds.
export function stationAppServiceWorker(templatePath: string): Plugin {
  return {
    name: 'nexgen-station-app-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const template = readFileSync(templatePath, 'utf8');
      const files = Object.keys(bundle).filter((file) => !file.endsWith('.map')).sort();
      if (!files.includes('index.html')) files.push('index.html');
      const hash = createHash('sha256').update(template);
      for (const file of files) {
        const item = bundle[file];
        if (!item) continue;
        hash.update(file);
        hash.update(item.type === 'chunk' ? item.code : item.source);
      }
      const source = template
        .replace('__BUILD__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}
