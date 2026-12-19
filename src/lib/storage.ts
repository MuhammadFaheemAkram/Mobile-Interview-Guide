import { useSyncExternalStore } from 'react';

/**
 * Small localStorage-backed stores. Everything stays on the reader's device: no account, no server.
 */
function createStore<T>(key: string, fallback: T, options: { raw?: boolean } = {}) {
  const listeners = new Set<() => void>();
  const decode = (raw: string) => (options.raw ? (raw as unknown as T) : (JSON.parse(raw) as T));
  const encode = (input: T) => (options.raw ? String(input) : JSON.stringify(input));
  let value: T = fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) value = decode(raw);
  } catch {
    /* private mode or corrupt value: keep the fallback */
  }

  const set = (next: T | ((previous: T) => T)) => {
    value = typeof next === 'function' ? (next as (previous: T) => T)(value) : next;
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, encode(value));
    } catch {
      /* storage full or unavailable */
    }
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  window.addEventListener('storage', (event) => {
    if (event.key !== key || event.newValue === null) return;
    try {
      value = decode(event.newValue);
      listeners.forEach((listener) => listener());
    } catch {
      /* ignore */
    }
  });

  const use = () => useSyncExternalStore(subscribe, () => value, () => value);
  return { get: () => value, set, use };
}

// ---- Progress -------------------------------------------------------------------------------

const done = createStore<Record<string, number>>('mig.done', {});

export function useDone() {
  return done.use();
}

export function toggleDone(topicId: string) {
  done.set((previous) => {
    const next = { ...previous };
    if (next[topicId]) delete next[topicId];
    else next[topicId] = Date.now();
    return next;
  });
}

export function resetProgress(topicIds: string[]) {
  done.set((previous) => {
    const next = { ...previous };
    topicIds.forEach((id) => delete next[id]);
    return next;
  });
}

const lastRead = createStore<Record<string, string>>('mig.lastRead', {});

export function useLastRead() {
  return lastRead.use();
}

export function rememberTopic(platformId: string, topicId: string) {
  if (lastRead.get()[platformId] === topicId) return;
  lastRead.set((previous) => ({ ...previous, [platformId]: topicId }));
}

// ---- Reading settings -----------------------------------------------------------------------

export type FontSize = 'sm' | 'md' | 'lg' | 'xl';

// Stored as plain strings, because the inline script in index.html reads them before React loads.
const fontSize = createStore<FontSize>('mig.fontSize', 'md', { raw: true });

export function useFontSize() {
  return fontSize.use();
}

export function setFontSize(size: FontSize) {
  fontSize.set(size);
  document.documentElement.dataset.fontSize = size;
}

const theme = createStore<'light' | 'dark' | null>('mig.theme', null, { raw: true });

export function useTheme(): 'light' | 'dark' {
  const saved = theme.use();
  return saved ?? (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
}

export function setTheme(next: 'light' | 'dark') {
  theme.set(next);
  document.documentElement.classList.toggle('dark', next === 'dark');
  window.dispatchEvent(new Event('mig-theme'));
}

/** Practice mode hides every answer until the reader opens it. */
const practice = createStore<boolean>('mig.practice', false);

export function usePractice() {
  return practice.use();
}

export function setPractice(on: boolean) {
  practice.set(on);
}
