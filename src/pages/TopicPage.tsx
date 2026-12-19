import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import { levelLabel, loadTopicBody, neighbours } from '../content';
import type { TopicRef } from '../content/types';
import { Link, useRoute } from '../lib/router';
import { rememberTopic, setPractice, toggleDone, useDone, usePractice } from '../lib/storage';
import { CheckIcon, ChevronDown, ChevronLeft, ChevronRight, ClockIcon, EyeOffIcon, QuestionIcon } from '../components/Icons';

const Markdown = lazy(() => import('../markdown/Markdown'));

interface TocItem {
  id: string;
  text: string;
}

function ReadingProgress() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, window.scrollY / max) : 0;
      if (bar.current) bar.current.style.transform = `scaleX(${ratio})`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="no-print fixed inset-x-0 top-[var(--header-h)] z-30 h-0.5">
      <div ref={bar} className="h-full origin-left bg-brand-500" style={{ transform: 'scaleX(0)' }} />
    </div>
  );
}

function useTableOfContents(container: RefObject<HTMLElement | null>, ready: boolean) {
  const [items, setItems] = useState<TocItem[]>([]);
  const [active, setActive] = useState<string>('');

  useEffect(() => {
    if (!ready || !container.current) return;
    const headings = Array.from(container.current.querySelectorAll<HTMLHeadingElement>('h2[id]'));
    setItems(headings.map((heading) => ({ id: heading.id, text: heading.textContent ?? '' })));

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting);
        if (visible.length) setActive(visible[0].target.id);
      },
      { rootMargin: '-15% 0px -70% 0px' },
    );
    headings.forEach((heading) => observer.observe(heading));
    return () => observer.disconnect();
  }, [container, ready]);

  return { items, active };
}

function Toc({ items, active }: { items: TocItem[]; active: string }) {
  return (
    <ul className="space-y-0.5 text-sm">
      {items.map((item) => (
        <li key={item.id}>
          <a
            href={`#${item.id}`}
            className={`block rounded-md border-l-2 py-1 pl-3 leading-snug transition-colors ${
              active === item.id
                ? 'border-brand-500 font-semibold text-brand-700 dark:text-brand-300'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            {item.text}
          </a>
        </li>
      ))}
    </ul>
  );
}

function scrollToHash(hash: string) {
  if (!hash) return;
  const target = document.getElementById(hash);
  if (!target) return;
  if (target instanceof HTMLDetailsElement) target.open = true;
  target.closest('details')?.setAttribute('open', '');
  target.scrollIntoView({ block: 'start' });
}

export function TopicPage({ refInfo }: { refInfo: TopicRef }) {
  const { platform, section, topic } = refInfo;
  const route = useRoute();
  const done = useDone();
  const practice = usePractice();
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const article = useRef<HTMLDivElement>(null);
  const { prev, next } = neighbours(topic.id);
  const isDone = Boolean(done[topic.id]);

  useEffect(() => {
    let cancelled = false;
    setBody(null);
    setError(false);
    setRendered(false);
    setTocOpen(false);
    document.title = `${topic.title} · ${platform.name} · Mobile Interview Guide`;
    rememberTopic(platform.id, topic.id);
    loadTopicBody(topic).then(
      (text) => !cancelled && setBody(text),
      () => !cancelled && setError(true),
    );
    return () => {
      cancelled = true;
    };
  }, [platform, topic]);

  // Markdown renders inside Suspense; wait a frame after the body arrives so the DOM is in place.
  useEffect(() => {
    if (body === null) return;
    let frame = requestAnimationFrame(function check() {
      if (article.current?.querySelector('h2, p')) setRendered(true);
      else frame = requestAnimationFrame(check);
    });
    return () => cancelAnimationFrame(frame);
  }, [body]);

  useEffect(() => {
    if (rendered) scrollToHash(route.hash);
  }, [rendered, route.hash]);

  const { items, active } = useTableOfContents(article, rendered);

  return (
    <>
      <ReadingProgress />
      <div className="mx-auto flex w-full max-w-[72rem] gap-10 px-4 pb-24 pt-6 sm:px-8 lg:pt-10">
        <article className="min-w-0 max-w-reading flex-1">
          <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
            <Link to={`/${platform.id}`} className="hover:text-slate-900 dark:hover:text-white">
              {platform.name}
            </Link>
            <ChevronRight width={14} height={14} />
            <Link to={`/${section.id}`} className="hover:text-slate-900 dark:hover:text-white">
              {section.title}
            </Link>
          </nav>

          <h1 className="text-[2rem] font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-[2.5rem]">
            {topic.title}
          </h1>
          {topic.summary && <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">{topic.summary}</p>}

          <div className="mt-5 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-500 dark:text-slate-400">
            <span className={`chip chip-${topic.level}`}>{levelLabel[topic.level] ?? topic.level}</span>
            <span className="inline-flex items-center gap-1">
              <ClockIcon width={16} height={16} /> {topic.minutes} min
            </span>
            {topic.questions > 0 && (
              <span className="inline-flex items-center gap-1">
                <QuestionIcon width={16} height={16} /> {topic.questions} questions
              </span>
            )}
            {topic.questions > 0 && (
              <button
                type="button"
                onClick={() => setPractice(!practice)}
                aria-pressed={practice}
                className={`ml-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
                  practice
                    ? 'border-brand-500 bg-brand-500 text-white'
                    : 'border-slate-300 text-slate-600 hover:border-slate-400 dark:border-slate-700 dark:text-slate-300'
                }`}
                title="Hide every answer so you can test yourself"
              >
                <EyeOffIcon width={14} height={14} /> Practice mode {practice ? 'on' : 'off'}
              </button>
            )}
          </div>

          {items.length > 1 && (
            <div className="mt-6 rounded-xl border border-slate-200 dark:border-slate-800 xl:hidden">
              <button
                type="button"
                onClick={() => setTocOpen((value) => !value)}
                aria-expanded={tocOpen}
                className="flex w-full items-center justify-between px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-200"
              >
                On this page
                <ChevronDown width={16} height={16} className={`transition-transform ${tocOpen ? 'rotate-180' : ''}`} />
              </button>
              {tocOpen && (
                <div className="px-2 pb-3" onClick={() => setTocOpen(false)}>
                  <Toc items={items} active={active} />
                </div>
              )}
            </div>
          )}

          <div ref={article} className="article prose prose-slate mt-8 dark:prose-invert">
            {error && (
              <p>
                This topic could not load. If you are offline, open it again once you are connected, and it will stay
                available offline after that.
              </p>
            )}
            {!error && body === null && <ArticleSkeleton />}
            {body !== null && (
              <Suspense fallback={<ArticleSkeleton />}>
                <Markdown source={body} />
              </Suspense>
            )}
          </div>

          {body !== null && (
            <div className="no-print mt-14 border-t border-slate-200 pt-8 dark:border-slate-800">
              <button
                type="button"
                onClick={() => toggleDone(topic.id)}
                className={`inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-bold transition-colors sm:w-auto ${
                  isDone
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300 dark:ring-emerald-800'
                    : 'bg-slate-900 text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200'
                }`}
              >
                <CheckIcon width={18} height={18} />
                {isDone ? 'Marked as done' : 'Mark as done'}
              </button>

              <div className="mt-8 grid gap-3 sm:grid-cols-2">
                {prev ? (
                  <Link to={`/${prev.topic.id}`} className="card group p-4 hover:border-brand-300 dark:hover:border-brand-700">
                    <span className="flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-slate-400">
                      <ChevronLeft width={14} height={14} /> Previous
                    </span>
                    <span className="mt-1 block font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                      {prev.topic.title}
                    </span>
                  </Link>
                ) : (
                  <span />
                )}
                {next && (
                  <Link to={`/${next.topic.id}`} className="card group p-4 text-right hover:border-brand-300 dark:hover:border-brand-700">
                    <span className="flex items-center justify-end gap-1 text-xs font-bold uppercase tracking-wider text-slate-400">
                      Next <ChevronRight width={14} height={14} />
                    </span>
                    <span className="mt-1 block font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                      {next.topic.title}
                    </span>
                  </Link>
                )}
              </div>
            </div>
          )}
        </article>

        {items.length > 1 && (
          <aside className="hidden w-60 shrink-0 xl:block">
            <div className="scrollbar-thin sticky top-[calc(var(--header-h)+2rem)] max-h-[calc(100vh-var(--header-h)-4rem)] overflow-y-auto">
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">On this page</p>
              <Toc items={items} active={active} />
            </div>
          </aside>
        )}
      </div>
    </>
  );
}

function ArticleSkeleton() {
  return (
    <div className="not-prose animate-pulse space-y-4" aria-label="Loading">
      <div className="h-7 w-1/3 rounded-lg bg-slate-200 dark:bg-slate-800" />
      <div className="h-4 w-full rounded bg-slate-200 dark:bg-slate-800" />
      <div className="h-4 w-11/12 rounded bg-slate-200 dark:bg-slate-800" />
      <div className="h-4 w-4/5 rounded bg-slate-200 dark:bg-slate-800" />
      <div className="h-40 w-full rounded-xl bg-slate-200 dark:bg-slate-800" />
    </div>
  );
}
