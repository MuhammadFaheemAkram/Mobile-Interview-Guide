/**
 * Postgres and Python for the exercises, both made for the browser. Their files go next to the site's own,
 * so nothing comes from another server, and a page asks for them only when a reader runs code.
 * The folder carries the version, because these files are kept for a year.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Plugin } from 'vite';

const ENGINES_ID = 'virtual:engines';
const FOLDER = 'assets/run';

interface Engine {
  folder: string;
  /** Megabytes to download, for the note beside the button. */
  size: number;
  files: Map<string, () => Buffer>;
}

/** A script and the scripts it imports from its own package. */
function scripts(dir: string, first: string, found = new Set<string>()): Set<string> {
  if (found.has(first)) return found;
  found.add(first);
  const text = fs.readFileSync(path.join(dir, first), 'utf8');
  for (const [, name] of text.matchAll(/(?:from|import)\s*\(?\s*"\.\/([^"]+\.js)"/g)) scripts(dir, name, found);
  return found;
}

function readEngines(root: string): { pglite: Engine; pyodide: Engine } {
  const engine = (name: string, short: string, sub: string, plain: (dir: string) => string[], packed: string[]): Engine => {
    const home = path.join(root, 'node_modules', name);
    const { version } = JSON.parse(fs.readFileSync(path.join(home, 'package.json'), 'utf8')) as { version: string };
    const dir = path.join(home, sub);
    const files = new Map<string, () => Buffer>();
    for (const file of plain(dir)) files.set(file, () => fs.readFileSync(path.join(dir, file)));
    // Not every host packs these by itself, so they are packed here and opened by the worker.
    for (const file of packed) files.set(`${file}.gz`, () => zlib.gzipSync(fs.readFileSync(path.join(dir, file)), { level: 9 }));
    const bytes = [...files].reduce((sum, [file, read]) => sum + (/\.(gz|zip)$/.test(file) ? read().length : zlib.gzipSync(read()).length), 0);
    return { folder: `${FOLDER}/${short}-${version}/`, size: Math.round(bytes / 1e5) / 10, files };
  };
  return {
    pglite: engine('@electric-sql/pglite', 'pglite', 'dist', (dir) => [...scripts(dir, 'index.js')], ['pglite.wasm', 'pglite.data', 'initdb.wasm']),
    pyodide: engine('pyodide', 'pyodide', '.', () => ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'], []),
  };
}

/** Where the engines lie, for the service worker, which keeps them when the site changes and they don't. */
export const engineFolders = (root: string) => Object.values(readEngines(root)).map(({ folder }) => folder);

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };

export function enginesPlugin(): Plugin {
  let root = process.cwd();
  let engines: ReturnType<typeof readEngines> | undefined;
  const load = () => (engines ??= readEngines(root));
  return {
    name: 'guide-engines',
    configResolved(config) {
      root = config.root;
    },
    resolveId: (id) => (id === ENGINES_ID ? '\0' + id : undefined),
    load(id) {
      if (id !== '\0' + ENGINES_ID) return undefined;
      const { pglite, pyodide } = load();
      return `export const engines = ${JSON.stringify({ sql: { folder: pglite.folder, size: pglite.size }, python: { folder: pyodide.folder, size: pyodide.size } })};`;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = (request.url ?? '').split('?')[0];
        const engine = Object.values(load()).find(({ folder }) => url.includes(folder));
        const file = engine?.files.get(url.slice(url.indexOf(engine.folder) + engine.folder.length));
        if (!file) return next();
        response.setHeader('Content-Type', TYPES[path.extname(url)] ?? 'application/octet-stream');
        response.end(file());
      });
    },
    generateBundle() {
      // The worker is a bundle of its own and asks for nothing here.
      for (const { folder, files } of Object.values(load())) for (const [file, read] of files) this.emitFile({ type: 'asset', fileName: folder + file, source: read() });
    },
  };
}
