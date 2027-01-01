import { useSyncExternalStore, type ComponentPropsWithRef, type MouseEvent } from 'react';

/**
 * A tiny History API router. The site has a handful of route shapes, so a full router library would
 * only add weight:
 *   /                              home
 *   /plan, /progress               the reader's plan, and their progress in every track
 *   /saved, /stories               pages kept for later with notes, and the reader's own work stories
 *   /today                         five minutes of questions from the tracks they follow
 *   /paths, /paths/:path           career paths and the questions that find one
 *   /compare, /compare/:page       one question answered for four platforms
 *   /cases, /cases/:case           something is broken: what would you do next?
 *   /:platform                     platform overview
 *   /:platform/drill               quick drill
 *   /:platform/shared?q=           a set of questions someone shared
 *   /:platform/round?case=        timed design round, in the system design track
 *   /:platform/exercises           code to write, run and get checked
 *   /:platform/exercises/:exercise one of them
 *   /:platform/must-know           must-know topics and critical questions
 *   /:platform/:section            section overview
 *   /:platform/:section/:topic     topic
 */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

export interface Route {
  path: string;
  segments: string[];
  hash: string;
  /** Query string without the question mark, e.g. `view=short`. */
  search: string;
}

const listeners = new Set<() => void>();
let snapshot = read();

function read(): Route {
  let path = window.location.pathname;
  if (BASE && path.startsWith(BASE)) path = path.slice(BASE.length);
  path = '/' + path.replace(/^\/+|\/+$/g, '');
  return {
    path,
    segments: path.split('/').filter(Boolean).map(decodeURIComponent),
    hash: decodeURIComponent(window.location.hash.replace(/^#/, '')),
    search: window.location.search.replace(/^\?/, ''),
  };
}

function emit() {
  const next = read();
  if (next.path !== snapshot.path || next.hash !== snapshot.hash || next.search !== snapshot.search) {
    snapshot = next;
    listeners.forEach((listener) => listener());
  }
}

// Safari never asks again for a file that failed once, even when the connection is back. So after a failure the next link
// loads its page afresh.
let fileFailed = false;
window.addEventListener('vite:preloadError', () => (fileFailed = true));

window.addEventListener('popstate', emit);
window.addEventListener('hashchange', emit);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** The address the site was opened at, before React runs. */
export function currentRoute(): Route {
  return snapshot;
}

export function href(path: string): string {
  return BASE + (path.startsWith('/') ? path : '/' + path);
}

export function navigate(path: string, options: { replace?: boolean } = {}) {
  const url = href(path);
  if (fileFailed && !options.replace) return window.location.assign(url);
  if (options.replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  const [, hash] = path.split('#');
  if (!hash) window.scrollTo({ top: 0 });
  emit();
}

type LinkProps = ComponentPropsWithRef<'a'> & { to: string };

export function Link({ to, onClick, ...rest }: LinkProps) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(to);
  };
  return <a href={href(to)} onClick={handle} {...rest} />;
}
