import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type MiniSearch from 'minisearch';
import type { SearchResult } from 'minisearch';
import { findTopic } from '../content';
import type { SearchDoc } from '../content/types';
import { navigate } from '../lib/router';
import { CloseIcon, SearchIcon } from './Icons';

let indexPromise: Promise<MiniSearch<SearchDoc>> | null = null;

/** The index downloads the first time search opens, then stays in memory. */
function loadIndex(): Promise<MiniSearch<SearchDoc>> {
  indexPromise ??= Promise.all([import('minisearch'), import('virtual:search-index')]).then(
    ([{ default: MiniSearchClass }, { default: docs }]) => {
      const index = new MiniSearchClass<SearchDoc>({
        fields: ['heading', 'text', 'topicTitle'],
        storeFields: ['topic', 'heading', 'anchor', 'text'],
        extractField: (doc, field) => {
          if (field === 'topicTitle') return findTopic(doc.topic)?.topic.title ?? '';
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
          id: `${position}`,
          topic: topics[topic],
          heading,
          anchor,
          text,
        })),
      );
      return index;
    },
  );
  return indexPromise;
}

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
  const [index, setIndex] = useState<MiniSearch<SearchDoc> | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    window.setTimeout(() => input.current?.focus(), 10);
    loadIndex().then(setIndex, () => setFailed(true));
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const { hits, terms } = useMemo(() => {
    const trimmed = query.trim();
    if (!index || trimmed.length < 2) return { hits: [] as Hit[], terms: [] as string[] };
    let results: SearchResult[] = index.search(trimmed);
    if (results.length === 0) results = index.search(trimmed, { combineWith: 'OR' });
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
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-white shadow-2xl dark:bg-slate-900 sm:h-auto sm:max-h-[75vh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-200 sm:dark:border-slate-700">
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 dark:border-slate-800">
          <SearchIcon className="shrink-0 text-slate-400" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search topics, questions, concepts…"
            className="h-14 flex-1 bg-transparent text-base text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="icon-button -mr-2" onClick={onClose} aria-label="Close search">
            <CloseIcon />
          </button>
        </div>

        <ul ref={list} className="scrollbar-thin flex-1 overflow-y-auto p-2">
          {failed && <li className="px-4 py-10 text-center text-sm text-slate-500">Search could not load. Check your connection and try again.</li>}
          {!failed && !index && open && query.trim().length >= 2 && (
            <li className="px-4 py-10 text-center text-sm text-slate-500">Loading the index…</li>
          )}
          {index && query.trim().length >= 2 && hits.length === 0 && (
            <li className="px-4 py-10 text-center text-sm text-slate-500">No results for “{query.trim()}”.</li>
          )}
          {query.trim().length < 2 && (
            <li className="px-4 py-8 text-center text-sm text-slate-500">
              Try <span className="font-semibold">isolates</span>, <span className="font-semibold">keys</span>,{' '}
              <span className="font-semibold">riverpod</span> or <span className="font-semibold">ride hailing</span>.
            </li>
          )}
          {hits.map((hit, position) => {
            const ref = findTopic(hit.topic);
            const isTitle = !hit.anchor && hit.heading === ref?.topic.title;
            return (
              <li key={hit.id} data-index={position}>
                <button
                  type="button"
                  onMouseMove={() => setActive(position)}
                  onClick={() => go(hit)}
                  className={`w-full rounded-xl px-3.5 py-3 text-left transition-colors ${
                    position === active ? 'bg-brand-50 dark:bg-brand-900/40' : ''
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {ref ? `${ref.platform.name} · ${ref.section.title}` : hit.topic}
                  </div>
                  <div className="mt-0.5 font-bold text-slate-900 dark:text-white">
                    <Highlight text={isTitle ? hit.heading : `${ref?.topic.title ?? ''}${hit.heading ? ` › ${hit.heading}` : ''}`} terms={terms} />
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
        <div className="hidden border-t border-slate-200 px-4 py-2 text-xs text-slate-400 dark:border-slate-800 sm:block">
          ↑ ↓ to move · Enter to open · Esc to close
        </div>
      </div>
    </div>
  );
}
