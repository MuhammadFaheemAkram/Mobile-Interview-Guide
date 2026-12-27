import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { comparisonsOf, levelLabel, loadTopicBody, neighbours } from '../content';
import type { TopicRef } from '../content/types';
import { loadFollowUps, type FollowUp } from '../lib/drill';
import { Link, useRoute } from '../lib/router';
import { usePageMeta } from '../lib/meta';
import { planStatus } from '../lib/plan';
import { prerenderedArticle } from '../lib/prerendered';
import { rememberTopic, setPractice, setView, toggleDone, useDone, useDrill, usePlan, usePractice, useView, type TopicView } from '../lib/storage';
import { FollowUpContext } from '../components/FollowUps';
import { JoinedLinks, TryRound } from '../components/Joined';
import { PathNext } from '../components/MyPath';
import { itemPath, itemTitle } from '../components/PlanItems';
import { MustKnowChip, primaryButton, secondaryButton } from '../components/ui';
import { plural } from '../lib/day';
import { CheckIcon, ChevronDown, ChevronLeft, ChevronRight, ClockIcon, EyeOffIcon, QuestionIcon } from '../components/Icons';
import { TestYourself } from '../components/TestYourself';
import { Markdown } from '../markdown/lazy';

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

function useTableOfContents(container: RefObject<HTMLElement | null>, ready: boolean, view: TopicView) {
  const [items, setItems] = useState<TocItem[]>([]);
  const [active, setActive] = useState<string>('');

  useEffect(() => {
    if (!ready || !container.current) return;
    const headings = Array.from(container.current.querySelectorAll<HTMLHeadingElement>('h2[id]'));
    setItems(headings.map((heading) => ({ id: heading.id, text: heading.textContent ?? '' })));

    // The part being read is the last one whose heading has passed the top quarter of the screen. A link
    // can land in the middle of a part, far from any heading, so watching the headings alone isn't enough.
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = window.innerHeight * 0.25;
      setActive(headings.filter((heading) => heading.getBoundingClientRect().top <= line).at(-1)?.id ?? '');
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
  }, [container, ready, view]);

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

/** Finds the element of a link such as `#how-it-works`, or `#q12` for a question card. */
function findHashTarget(hash: string): HTMLElement | null {
  const exact = document.getElementById(hash);
  if (exact || !/^q\d+$/.test(hash)) return exact;
  return document.querySelector<HTMLElement>(`.qa[id^="${hash}-"]`);
}

/** Returns false when the page doesn't show what the link points to. */
function scrollToHash(hash: string): boolean {
  if (!hash) return true;
  const target = findHashTarget(hash);
  if (!target) return false;
  if (target instanceof HTMLDetailsElement) target.open = true;
  target.closest('details')?.setAttribute('open', '');
  target.scrollIntoView({ block: 'start' });
  return true;
}

/**
 * Diagrams above the target load late and push it down, and not every browser corrects for that.
 * Keeps the target in place for a few seconds, or until the reader does anything.
 */
function holdHash(hash: string, container: HTMLElement): () => void {
  const observer = new ResizeObserver(() => scrollToHash(hash));
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    events.forEach((name) => window.removeEventListener(name, stop));
  };
  const timer = window.setTimeout(stop, 4000);
  events.forEach((name) => window.addEventListener(name, stop, { passive: true }));
  observer.observe(container);
  return stop;
}

function viewFrom(search: string): TopicView | null {
  const value = new URLSearchParams(search).get('view');
  return value === 'short' || value === 'full' ? value : null;
}

/** Short or full, with the time each one takes. */
function ViewSwitch({ topic, view, onChange }: { topic: TopicRef['topic']; view: TopicView; onChange: (view: TopicView) => void }) {
  const critical = topic.critical?.length ?? 0;
  const options: [TopicView, string, number][] = [
    ['short', 'Short', topic.short ?? topic.minutes],
    ['full', 'Full', topic.minutes],
  ];
  return (
    <div className="no-print mt-6">
      <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-200/70 p-1 dark:bg-slate-800 sm:inline-grid sm:min-w-[22rem]" role="group" aria-label="Version of this topic">
        {options.map(([value, label, minutes]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => onChange(value)}
            className={`min-h-11 rounded-xl px-4 py-2 text-sm font-bold transition-colors ${
              view === value
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            {label} <span className="font-semibold opacity-75">· {minutes} min</span>
          </button>
        ))}
      </div>
      {view === 'short' && (
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          Overview, traps{critical > 0 ? `, ${plural(critical, 'critical question')}` : ''} and recap.
        </p>
      )}
    </div>
  );
}

/** For readers with a plan or a career path: what comes next, so they never have to go back and look. The interview comes first. */
function NextUp({ topicId }: { topicId: string }) {
  const plan = usePlan();
  const done = useDone();
  const drill = useDrill();
  if (!plan) return <PathNext topicId={topicId} />;
  const { current, open, daysLeft } = planStatus(plan, done, drill);
  const here = current?.items.some((item) => item.topic === topicId) || current?.carry === `read:${topicId}`;
  if (!here || daysLeft < 1) return <PathNext topicId={topicId} />;
  const next = open.find((item) => item.topic !== topicId);
  return (
    <div className="mt-6 flex flex-col gap-3 rounded-2xl bg-slate-100 p-5 dark:bg-slate-900 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 font-semibold text-slate-700 dark:text-slate-300">
        {next ? (
          <>
            Next in today's plan: <span className="font-bold text-slate-900 dark:text-white">{itemTitle(next)}</span>
          </>
        ) : (
          "That was the last open item on today's list."
        )}
      </p>
      {next && (
        <Link to={itemPath(plan, next)} className={primaryButton}>
          Go on <ChevronRight width={18} height={18} />
        </Link>
      )}
      <Link to="/plan" className={secondaryButton}>
        See the plan
      </Link>
    </div>
  );
}

export function TopicPage({ refInfo }: { refInfo: TopicRef }) {
  const { platform, section, topic } = refInfo;
  const route = useRoute();
  const done = useDone();
  const practice = usePractice();
  const [body, setBody] = useState<string | null>(null);
  const [followUps, setFollowUps] = useState<ReadonlyMap<number, FollowUp[]>>(new Map());
  const compared = useMemo(() => comparisonsOf(topic.id), [topic.id]);
  const [error, setError] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  // The address can ask for a version, as links from a plan do. Otherwise the reader's last choice holds.
  const savedView = useView();
  const [wantedView, setWantedView] = useState<TopicView | null>(() => viewFrom(route.search));
  const view: TopicView = topic.short === undefined ? 'full' : (wantedView ?? savedView);
  const article = useRef<HTMLDivElement>(null);
  const { prev, next } = neighbours(topic.id);
  const isDone = Boolean(done[topic.id]);

  useEffect(() => {
    let cancelled = false;
    setBody(null);
    setError(false);
    setRendered(false);
    setTocOpen(false);
    rememberTopic(platform.id, topic.id);
    // Follow-ups arrive with the text, so nothing moves later. Without them the page still opens.
    const next = topic.critical ? loadFollowUps(platform.id).catch(() => []) : [];
    Promise.all([loadTopicBody(topic), next]).then(
      ([text, list]) => {
        if (cancelled) return;
        setFollowUps(new Map(list.filter((item) => item.topic === topic.id).map((item) => [item.number, item.next])));
        setBody(text);
      },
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
      // The placeholder can hold the same headings, so its going away is what counts.
      if (article.current?.querySelector('h2, p') && !article.current.querySelector('[data-placeholder]')) setRendered(true);
      else frame = requestAnimationFrame(check);
    });
    return () => cancelAnimationFrame(frame);
  }, [body]);

  useEffect(() => setWantedView(viewFrom(route.search)), [route.search]);

  // A link to something the short version leaves out opens the full version.
  useEffect(() => {
    if (!rendered || !route.hash) return;
    if (scrollToHash(route.hash)) return article.current ? holdHash(route.hash, article.current) : undefined;
    if (view === 'short') setWantedView('full');
  }, [rendered, route.hash, view]);

  const { items, active } = useTableOfContents(article, rendered, view);
  usePageMeta(`/${topic.id}`, `${topic.title} · ${platform.name}`, topic.summary);

  const chooseView = (next: TopicView) => {
    setWantedView(next);
    setView(next);
  };
  const waiting = <ArticlePlaceholder html={view === 'full' && !practice ? prerenderedArticle(`/${topic.id}`) : null} />;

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
            {topic.mustKnow && <MustKnowChip />}
            <span className={`chip chip-${topic.level}`}>{levelLabel[topic.level] ?? topic.level}</span>
            {topic.short === undefined && (
              <span className="inline-flex items-center gap-1">
                <ClockIcon width={16} height={16} /> {topic.minutes} min
              </span>
            )}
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

          <TryRound refInfo={refInfo} />
          {topic.short !== undefined && <ViewSwitch topic={topic} view={view} onChange={chooseView} />}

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
            {!error && body === null && waiting}
            {body !== null && (
              <Suspense fallback={waiting}>
                <FollowUpContext value={followUps}>
                  <Markdown key={view} source={body} short={view === 'short'} critical={topic.critical} />
                </FollowUpContext>
              </Suspense>
            )}
          </div>

          {body !== null && (
            <div className="no-print mt-14 border-t border-slate-200 pt-8 dark:border-slate-800">
              {view === 'short' && (
                <button
                  type="button"
                  className={`${secondaryButton} mb-3 w-full sm:mb-0 sm:mr-3 sm:w-auto`}
                  onClick={() => {
                    chooseView('full');
                    window.scrollTo({ top: 0 });
                  }}
                >
                  Read the full topic, {topic.minutes} min
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleDone(topic.id)}
                className={`inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 min-h-12 font-bold transition-colors sm:w-auto ${
                  isDone
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300 dark:ring-emerald-800'
                    : 'bg-slate-900 text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200'
                }`}
              >
                <CheckIcon width={18} height={18} />
                {isDone ? 'Marked as done' : 'Mark as done'}
              </button>
              <TestYourself refInfo={refInfo} />
              <NextUp topicId={topic.id} />

              <JoinedLinks refInfo={refInfo} />
              {compared.length > 0 && (
                <div className="mt-8">
                  <h2 className="text-sm font-bold text-slate-600 dark:text-slate-400">The same subject on four platforms</h2>
                  <ul className="mt-1">
                    {compared.map((page) => (
                      <li key={page.slug}>
                        <Link to={`/compare/${page.slug}`} className="inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                          {page.question} <ChevronRight width={16} height={16} className="shrink-0" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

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

function ArticlePlaceholder({ html }: { html: string | null }) {
  return html ? <div data-placeholder dangerouslySetInnerHTML={{ __html: html }} /> : <ArticleSkeleton />;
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
