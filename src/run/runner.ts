/** Starts an engine when it's first needed and hands it the reader's code. */
import { engines } from 'virtual:engines';
import { useSyncExternalStore } from 'react';
import type { Exercise, Language } from '../content/exercises.ts';
import type { RunResult } from './result.ts';
import type { FromWorker, ToWorker } from './worker.ts';

/** Seconds that one run may take. The engine's own start doesn't count. */
export const LIMIT = 10;

export type EngineState = 'off' | 'loading' | 'ready';

interface Engine {
  worker: Worker;
  ready: Promise<void>;
}

const running = new Map<Language, Engine>();
const states: Record<Language, EngineState> = { sql: 'off', python: 'off' };
const listeners = new Set<() => void>();
let runs = 0;

const setState = (language: Language, state: EngineState) => {
  states[language] = state;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useEngine = (language: Language) => useSyncExternalStore(subscribe, () => states[language], () => states[language]);

/** Megabytes of the first download. */
export const engineSize = (language: Language) => engines[language].size;

function stop(language: Language) {
  running.get(language)?.worker.terminate();
  running.delete(language);
  setState(language, 'off');
}

/** Fetches and starts the engine. Safe to call again: it starts once. */
export function warmUp(language: Language): Promise<void> {
  const old = running.get(language);
  if (old) return old.ready;
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: language });
  const ready = new Promise<void>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'ready') resolve();
      if (data.type === 'failed') reject(new Error(data.message));
    };
    worker.onerror = (event) => reject(new Error(event.message || 'The engine stopped'));
  });
  running.set(language, { worker, ready });
  setState(language, 'loading');
  const folder = new URL(import.meta.env.BASE_URL + engines[language].folder, window.location.href).href;
  worker.postMessage({ type: 'load', language, folder } satisfies ToWorker);
  ready.then(
    () => setState(language, 'ready'),
    () => stop(language),
  );
  return ready;
}

const NAMES: Record<Language, string> = { sql: 'Postgres', python: 'Python' };
export const engineName = (language: Language) => NAMES[language];

const stopped = (message: string): RunResult => ({ solved: false, error: { message: '', hint: message }, checks: [] });

export async function runCode(exercise: Exercise, code: string): Promise<RunResult> {
  const { language } = exercise;
  try {
    await warmUp(language);
  } catch {
    return stopped(`${NAMES[language]} couldn't load. It needs a connection the first time. Check yours and run it again.`);
  }
  const { worker } = running.get(language)!;
  const id = (runs += 1);
  return new Promise((resolve) => {
    const end = (result: RunResult) => {
      window.clearTimeout(timer);
      worker.removeEventListener('message', listen);
      resolve(result);
    };
    const listen = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'done' && data.id === id) end(data.result);
    };
    const timer = window.setTimeout(() => {
      // Only ending the whole engine stops code that never gives control back.
      stop(language);
      end(stopped(`Stopped after ${LIMIT} seconds. Is there a loop that never ends, or work that grows too fast?`));
    }, LIMIT * 1000);
    worker.addEventListener('message', listen);
    worker.onerror = () => {
      stop(language);
      end(stopped(`${NAMES[language]} stopped, perhaps because it ran out of memory. Run it again to start it fresh.`));
    };
    worker.postMessage({ type: 'run', id, exercise, code } satisfies ToWorker);
  });
}
