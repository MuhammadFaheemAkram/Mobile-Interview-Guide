import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type MiniSearch from 'minisearch';
import type { SearchResult } from 'minisearch';
import { cases, comparisons, findCase, findComparison, findPath, findPlatform, findTopic, paths, platforms } from '../content';
import { COMPARED } from '../content/compare';
import type { SearchDoc } from '../content/types';
import { navigate, useRoute } from '../lib/router';
import { CloseIcon, SearchIcon } from './Icons';

interface PlatformIndex {
  platform: string;
  index: MiniSearch<SearchDoc>;
}

/** Pages of `/compare` have an index of their own, searched with every platform they cover. */
const COMPARE = 'compare';
const comparisonOf = (topic: string) => (topic.startsWith(`${COMPARE}/`) ? findComparison(topic.slice(COMPARE.length + 1)) : undefined);

/** Career paths, searched together with every track. */
const PATHS = 'paths';
const pathOf = (topic: string) => (topic.startsWith(`${PATHS}/`) ? findPath(topic.slice(PATHS.length + 1)) : undefined);

/** Cases, searched together with every track too. */
const CASES = 'cases';
const caseOf = (topic: string) => (topic.startsWith(`${CASES}/`) ? findCase(topic.slice(CASES.length + 1)) : undefined);

const indexPromises = new Map<string, Promise<PlatformIndex>>();

/**
 * Each platform has its own index, downloaded the first time search needs it and then kept in
 * memory. Searching one platform never downloads the others.
 */
function loadIndex(platform: string): Promise<PlatformIndex> {
  let promise = indexPromises.get(platform);
  if (!promise) {
    promise = Promise.all([import('minisearch'), import('virtual:search-index')])
      .then(async ([{ default: MiniSearchClass }, { loaders }]) => {
        const load = loaders[platform];
        const docs = load ? (await load()).default : { topics: [], rows: [] };
        const index = new MiniSearchClass<SearchDoc>({
          fields: ['heading', 'text', 'topicTitle'],
          storeFields: ['topic', 'heading', 'anchor', 'text'],
          extractField: (doc, field) => {
            if (field === 'topicTitle') return findTopic(doc.topic)?.topic.title ?? comparisonOf(doc.topic)?.title ?? pathOf(doc.topic)?.title ?? caseOf(doc.topic)?.title ?? '';
            return (doc as unknown as Record<string, string>)[field];
          },
          searchOptions: {
            boost: { heading: 3, topicTitle: 2 },
            prefix: true,
            fuzzy: 0.15,
            combineWith: 'AND',
          },
        });
        const { topics, rows } = docs as { topics: string[]; rows: [number, string, string, string][] };
        index.addAll(
          rows.map(([topic, heading, anchor, text], position) => ({
            id: `${platform}:${position}`,
            topic: topics[topic],
            heading,
            anchor,
            text,
          })),
        );
        return { platform, index };
      })
      .catch((error: unknown) => {
        // Let a later attempt retry, for example after the connection comes back.
        indexPromises.delete(platform);
        throw error;
      });
    indexPromises.set(platform, promise);
  }
  return promise;
}

/** Platforms that have content to search. */
const searchable = platforms.filter((platform) => platform.status === 'ready' && platform.sections.some((section) => section.topics.length));

const EXAMPLES: Record<string, string[]> = {
  flutter: ['isolates', 'keys', 'riverpod', 'ride hailing'],
  ios: ['actors', 'retain cycle', 'diffable', 'ride hailing'],
  'mobile-ai': ['Foundation Models', 'Gemini Nano', 'App Intents', 'thermal'],
  'system-design': ['idempotency', 'cursor', 'fan-out', 'offline'],
  python: ['asyncio', 'GIL', 'N+1', 'dependency injection'],
  devops: ['CrashLoopBackOff', 'terraform state', '502', 'SLO'],
  'app-security': ['OAuth', 'IDOR', 'Keychain', 'threat model'],
  'cyber-security': ['ransomware', 'SIEM', 'DMARC', 'phishing'],
  'sql-and-data': ['window function', 'EXPLAIN', 'backfill', 'star schema'],
  'ai-engineering': ['tool calling', 'RAG', 'prompt injection', 'evals'],
};
const DEFAULT_EXAMPLES = ['concurrency', 'dependency injection', 'testing', 'system design'];

interface Hit {
  id: string;
  topic: string;
  heading: string;
  anchor: string;
  snippet: string;
}

function makeSnippet(text: string, terms: string[]): string {
  if (!text) return '';
  const lower = text.toLowerCase();
  const position = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, position - 60);
  return (start > 0 ? '…' : '') + text.slice(start, start + 170).trim() + (start + 170 < text.length ? '…' : '');
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
  if (!escaped.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const route = useRoute();
  const routePlatform = findPlatform(route.segments[0]);
  const current = searchable.find((platform) => platform.id === routePlatform?.id);
  // Search the platform you are reading by default. Elsewhere, or when asked, search all of them.
  const [everywhere, setEverywhere] = useState(false);
  const scope = current && !everywhere ? [current.id] : searchable.map((platform) => platform.id);
  if (comparisons.length && scope.some((id) => COMPARED.some(([other]) => other === id))) scope.push(COMPARE);
  if (paths.length && (!current || everywhere)) scope.push(PATHS);
  if (cases.length && (!current || everywhere)) scope.push(CASES);
  const scopeKey = scope.join(',');
  const [loaded, setLoaded] = useState<{ key: string; indexes: PlatformIndex[] } | null>(null);
  const index = loaded?.key === scopeKey ? loaded.indexes : null;
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    // At once, still inside the tap that opened the search: a moment later an iPhone shows no keyboard.
    // With a keyboard it also scrolls the page behind, unless it is told not to.
    input.current?.focus({ preventScroll: true });
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  useEffect(() => {
    if (!open) setEverywhere(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFailed(false);
    Promise.all(scopeKey.split(',').filter(Boolean).map(loadIndex)).then(
      (indexes) => {
        if (!cancelled) setLoaded({ key: scopeKey, indexes });
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, scopeKey]);

  const { hits, terms } = useMemo(() => {
    const trimmed = query.trim();
    if (!index || trimmed.length < 2) return { hits: [] as Hit[], terms: [] as string[] };
    const run = (options?: { combineWith: 'OR' }) =>
      index.flatMap(({ index: platformIndex }) => platformIndex.search(trimmed, options)).sort((a, b) => b.score - a.score);
    let results: SearchResult[] = run();
    if (results.length === 0) results = run({ combineWith: 'OR' });
    const words = trimmed.split(/\s+/).filter((word) => word.length > 1);
    const seen = new Map<string, number>();
    const hits: Hit[] = [];
    for (const result of results) {
      // Keep at most three hits per topic so one long page doesn't fill the list.
      const count = seen.get(result.topic) ?? 0;
      if (count >= 3) continue;
      seen.set(result.topic, count + 1);
      hits.push({
        id: result.id,
        topic: result.topic,
        heading: result.heading,
        anchor: result.anchor,
        snippet: makeSnippet(result.text, words),
      });
      if (hits.length >= 40) break;
    }
    return { hits, terms: words };
  }, [index, query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const examples = (current && !everywhere && EXAMPLES[current.id]) || DEFAULT_EXAMPLES;
  const canWiden = Boolean(current) && searchable.length > 1;

  const go = (hit: Hit) => {
    onClose();
    setQuery('');
    navigate(`/${hit.topic}${hit.anchor ? `#${hit.anchor}` : ''}`);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((value) => Math.min(value + 1, hits.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((value) => Math.max(value - 1, 0));
    } else if (event.key === 'Enter' && hits[active]) {
      event.preventDefault();
      go(hits[active]);
    } else if (event.key === 'Escape') {
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-0 sm:p-6 sm:pt-[10vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="absolute inset-0 bg-slate-950/50" onClick={onClose} />
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-panel shadow-2xl dark:bg-slate-900 sm:h-auto sm:max-h-[75vh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-200 sm:dark:border-slate-700">
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 dark:border-slate-800">
          <SearchIcon className="shrink-0 text-slate-400" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search topics, questions, concepts…"
            className="h-14 flex-1 bg-transparent text-base text-slate-900 !outline-none placeholder:text-slate-500 focus-visible:ring-0 focus-visible:ring-offset-0 dark:text-slate-100"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="icon-button -mr-2" onClick={onClose} aria-label="Close search">
            <CloseIcon />
          </button>
        </div>
        {canWiden && current && (
          <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2 text-sm dark:border-slate-800" role="radiogroup" aria-label="Search in">
            <span className="text-slate-500 dark:text-slate-400">Search in</span>
            {[
              { value: false, label: current.name },
              { value: true, label: 'All tracks' },
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                role="radio"
                aria-checked={everywhere === option.value}
                onClick={() => {
                  setEverywhere(option.value);
                  input.current?.focus();
                }}
                className={`tap rounded-full px-3 py-1 font-semibold transition-colors ${
                  everywhere === option.value
                    ? 'bg-slate-900 text-white dark:bg-panel dark:text-slate-900'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        {/* The keyboard of a phone covers the end of the list, so it goes away when the reader scrolls. */}
        <ul ref={list} onTouchMove={() => input.current?.blur()} className="scrollbar-thin flex-1 overflow-y-auto overscroll-contain p-2">
          {failed && <li className="px-4 py-10 text-center text-sm text-slate-500">Search could not load. Check your connection and try again.</li>}
          {!failed && !index && open && query.trim().length >= 2 && (
            <li className="px-4 py-10 text-center text-sm text-slate-500">Loading the index…</li>
          )}
          {index && query.trim().length >= 2 && hits.length === 0 && (
            <li className="px-4 py-10 text-center text-sm text-slate-500">No results for “{query.trim()}”.</li>
          )}
          {query.trim().length < 2 && (
            <li className="px-4 py-8 text-center text-sm text-slate-500">
              Try{' '}
              {examples.map((example, position) => (
                <span key={example}>
                  <span className="font-semibold">{example}</span>
                  {position < examples.length - 2 ? ', ' : position === examples.length - 2 ? ' or ' : '.'}
                </span>
              ))}
            </li>
          )}
          {hits.map((hit, position) => {
            const ref = findTopic(hit.topic);
            const compared = comparisonOf(hit.topic);
            const path = pathOf(hit.topic);
            const story = caseOf(hit.topic);
            const title = ref?.topic.title ?? compared?.title ?? path?.title ?? story?.title ?? '';
            const isTitle = !hit.anchor && (hit.heading === title || hit.heading === compared?.question);
            return (
              <li key={hit.id} data-index={position}>
                <button
                  type="button"
                  onMouseMove={() => setActive(position)}
                  onClick={() => go(hit)}
                  className={`block w-full rounded-xl px-3.5 py-3 text-left transition-colors ${
                    position === active ? 'bg-brand-50 dark:bg-brand-900/40' : ''
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {ref ? `${ref.platform.name} · ${ref.section.title}` : compared ? 'One question, four platforms' : path ? 'Career path' : story ? 'Case to solve' : hit.topic}
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
                    <Highlight text={isTitle ? hit.heading : `${title}${hit.heading ? ` › ${hit.heading}` : ''}`} terms={terms} />
                  </div>
                  {hit.snippet && (
                    <div className="mt-1 line-clamp-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      <Highlight text={hit.snippet} terms={terms} />
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="hidden border-t border-slate-200 px-4 py-2 text-xs text-slate-500 dark:text-slate-400 dark:border-slate-800 sm:block">
          ↑ ↓ to move · Enter to open · Esc to close
        </div>
      </div>
    </div>
  );
}
