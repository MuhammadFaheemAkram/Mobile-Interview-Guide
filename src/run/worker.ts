/** Runs the reader's code away from the page, so a loop that never ends can be stopped. One worker holds one engine. */
import type { Exercise } from '../content/exercises.ts';
import harness from './harness.py?raw';
import { preparePython, runPython } from './python.ts';
import type { RunResult } from './result.ts';
import { runSql } from './sql.ts';

export type ToWorker = { type: 'load'; language: Exercise['language']; folder: string } | { type: 'run'; id: number; exercise: Exercise; code: string };
export type FromWorker = { type: 'ready' } | { type: 'failed'; message: string } | { type: 'done'; id: number; result: RunResult };

const say = (message: FromWorker) => self.postMessage(message);

let run: ((exercise: Exercise, code: string) => Promise<RunResult>) | undefined;

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  const data = await response.arrayBuffer();
  // Some hosts unpack a .gz file on the way, so its first bytes decide.
  const [first, second] = new Uint8Array(data, 0, 2);
  if (first !== 0x1f || second !== 0x8b) return data;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function load(language: Exercise['language'], folder: string) {
  if (language === 'sql') {
    const [{ PGlite }, pgliteWasmModule, initdbWasmModule, data] = await Promise.all([
      import(/* @vite-ignore */ `${folder}index.js`) as Promise<typeof import('@electric-sql/pglite')>,
      bytes(`${folder}pglite.wasm.gz`).then((wasm) => WebAssembly.compile(wasm)),
      bytes(`${folder}initdb.wasm.gz`).then((wasm) => WebAssembly.compile(wasm)),
      bytes(`${folder}pglite.data.gz`),
    ]);
    const db = await PGlite.create({ pgliteWasmModule, initdbWasmModule, fsBundle: new Blob([data]) });
    run = (exercise, code) => (exercise.language === 'sql' ? runSql(db, exercise, code) : Promise.reject(new Error('Not an SQL exercise')));
  } else {
    const { loadPyodide } = (await import(/* @vite-ignore */ `${folder}pyodide.mjs`)) as typeof import('pyodide');
    const start = preparePython(await loadPyodide({ indexURL: folder }), harness);
    run = (exercise, code) => (exercise.language === 'python' ? runPython(start, exercise, code) : Promise.reject(new Error('Not a Python exercise')));
  }
}

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'load') {
    try {
      await load(data.language, data.folder);
      say({ type: 'ready' });
    } catch (error) {
      say({ type: 'failed', message: String(error) });
    }
    return;
  }
  const result = await run!(data.exercise, data.code).catch((error: unknown): RunResult => ({ solved: false, error: { message: error instanceof Error ? error.message : String(error) }, checks: [] }));
  say({ type: 'done', id: data.id, result });
};
