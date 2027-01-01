import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { contentPlugin, scan } from './plugins/content';
import { engineFolders, enginesPlugin } from './plugins/engines';
import { writePages } from './plugins/pages';

/**
 * Deploy target.
 * - Vercel or Netlify: leave BASE_PATH unset (served from "/").
 * - GitHub Pages project site: BASE_PATH=/Mobile-Interview-Guide/ (the workflow sets it).
 */
const base = process.env.BASE_PATH ?? '/';

/**
 * Writes the service worker (offline reading once a page has been opened) and a ready-made HTML file
 * for every address, see plugins/pages.tsx.
 */
function staticHostingPlugin(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'guide-static-hosting',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      // Precache the app shell: the entry chunk, everything it imports statically, and the CSS.
      const core = new Set<string>();
      const add = (file: string) => {
        const item = bundle[file];
        if (!item || core.has(file)) return;
        core.add(file);
        if (item.type === 'chunk') item.imports.forEach(add);
      };
      for (const [file, item] of Object.entries(bundle)) {
        if (file.endsWith('.css') || (item.type === 'chunk' && item.isEntry)) add(file);
      }
      // Every file with a content hash in its name, and what it imports: a new version finds the new edition of a kept file here.
      const files = Object.values(bundle).filter(({ fileName }) => /-[\w-]{8}\.\w+$/.test(fileName));
      const imports = Object.fromEntries(files.map((file) => [base + file.fileName, file.type === 'chunk' ? file.imports.map((name) => base + name) : []]));
      const version = new Date().toISOString();
      const template = fs.readFileSync(path.resolve(root, 'plugins/sw.template.js'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template
          .replace('__VERSION__', version)
          .replace('__BASE__', base)
          .replace('"__ENGINES__"', JSON.stringify(engineFolders(root).map((folder) => base + folder)))
          .replace('"__FILES__"', () => JSON.stringify(imports))
          .replace('"__CORE__"', JSON.stringify([`${base}app.html`, ...[...core].map((file) => base + file)])),
      });
    },
    closeBundle() {
      if (!fs.existsSync(path.join(outDir, 'index.html'))) return;
      const count = writePages(outDir, base, scan(root));
      console.log(`Wrote ${count} pages.`);
    },
  };
}

export default defineConfig({
  base,
  plugins: [react(), contentPlugin(), enginesPlugin(), staticHostingPlugin()],
  worker: { format: 'es' },
  server: {
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    // Keep font files as separate requests; the browser only downloads the subsets a page uses.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/mermaid') || id.includes('node_modules/cytoscape')) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/prismjs\//.test(id)) return 'prism';
          return undefined;
        },
      },
    },
  },
});
