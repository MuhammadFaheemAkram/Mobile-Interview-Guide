import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { comparisonsOf, levelLabel, loadTopicBody, neighbours } from '../content';
import type { TopicRef } from '../content/types';
import type { TopicStep } from '../content/steps';
import { loadFollowUps, type FollowUp } from '../lib/drill';
import { loadSteps } from '../lib/quick';
import { Link, navigate, useRoute } from '../lib/router';
import { splitPage } from '../lib/splitPage';
import { usePageMeta } from '../lib/meta';
import { planStatus } from '../lib/plan';
import { prerenderedArticle } from '../lib/prerendered';
import { goToStep, rememberTopic, setPractice, setStepsFirst, setView, toggleDone, useDone, useDrill, usePlan, usePractice, useStepProgress, useStepsFirst, useView, type StepProgress, type TopicView } from '../lib/storage';
import { FollowUpContext } from '../components/FollowUps';
import { JoinedLinks, TryRound } from '../components/Joined';
import { PathNext } from '../components/MyPath';
import { itemPath, itemTitle } from '../components/PlanItems';
import { MustKnowChip, primaryButton, secondaryButton, Segmented } from '../components/ui';
import { plural } from '../lib/day';
import { CheckIcon, ChevronDown, ChevronRight, CloseIcon } from '../components/Icons';
import { TestYourself } from '../components/TestYourself';
import { TopicCases } from '../components/CaseLinks';
import { SaveBar, SaveContext } from '../components/Save';
import { StoriesLink } from '../components/StoriesLink';
import { dayText } from '../content/checked';
import { exercisePath, TopicExercises } from '../components/ExerciseLinks';
import { Markdown } from '../markdown/lazy';
import { ProblemLinks } from '../markdown/problems';

/** With the questions and their code colours, so it loads only on a topic that has steps. */
const StepsView = splitPage(() => import('../components/StepsView').then((module) => module.StepsView));

/** The short steps are a version too, on the topics that have them. */
type PageView = TopicView | 'steps';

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
    <div className="no-print fixed inset-x-0 top-[var(--header-h)] z-30 h-px">
      <div ref={bar} className="h-full origin-left bg-slate-400 dark:bg-slate-600" style={{ transform: 'scaleX(0)' }} />
    </div>
  );
}

function useTableOfContents(container: RefObject<HTMLElement | null>, ready: boolean, view: PageView) {
  const [items, setItems] = useState<TocItem[]>([]);
  const [active, setActive] = useState<string>('');

  useEffect(() => {
    if (!ready || !container.current || view === 'steps') return setItems([]);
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
    <ul className="border-l border-slate-200 text-[0.9375rem] dark:border-slate-800">
      {items.map((item) => (
        <li key={item.id}>
          <a
            href={`#${item.id}`}
            className={`-ml-px block border-l-2 py-3 pl-4 leading-snug transition-colors xl:py-2 ${
              active === item.id
                ? 'border-brand-700 font-semibold text-slate-900 dark:border-brand-300 dark:text-slate-100'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            {item.text}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The steps by name, with how each question went. Any step can be opened at any time. */
function StepList({ steps, position, progress, onGo }: { steps: TopicStep[]; position: number; progress: StepProgress | undefined; onGo: (position: number) => void }) {
  return (
    <ol className="border-l border-slate-200 text-[0.9375rem] dark:border-slate-800">
      {[...steps.map(({ name, question }) => ({ name: name.replace(/`/g, ''), right: progress?.answers[question.id] })), { name: 'Now say it out loud', right: undefined }].map(({ name, right }, index) => (
        <li key={index}>
          <button
            type="button"
            onClick={() => onGo(index)}
            aria-current={position === index ? 'step' : undefined}
            className={`-ml-px flex min-h-11 w-full items-start gap-2 border-l-2 py-2 pl-4 text-left leading-snug transition-colors ${
              position === index
                ? 'border-brand-700 font-semibold text-slate-900 dark:border-brand-300 dark:text-slate-100'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <span className="min-w-0 flex-1">{name}</span>
            {right !== undefined && (
              <span className={`mt-0.5 shrink-0 ${right ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                {right ? <CheckIcon width={15} height={15} strokeWidth={3} aria-hidden="true" /> : <CloseIcon width={15} height={15} strokeWidth={3} aria-hidden="true" />}
                <span className="sr-only">{right ? ' (right)' : ' (missed)'}</span>
              </span>
            )}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** Finds the element of a link such as `#how-it-works`, or `#q12` for a question card. */
function findHashTarget(hash: string): HTMLElement | null {
  const exact = document.getElementById(hash);
  // A saved question keeps its number when its words changed since.
  const number = exact ? undefined : hash.match(/^q\d+(?=-|$)/)?.[0];
  return number ? document.querySelector<HTMLElement>(`.qa[id^="${number}-"]`) : exact;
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

/** The number of the step in the address, from 1. */
function stepFrom(search: string): number | null {
  const value = Number(new URLSearchParams(search).get('step'));
  return Number.isInteger(value) && value > 0 ? value : null;
}

function viewFrom(search: string, topic: TopicRef['topic']): PageView | null {
  const value = new URLSearchParams(search).get('view');
  if (topic.steps && (value === 'steps' || stepFrom(search))) return 'steps';
  return value === 'short' || value === 'full' ? value : null;
}

/** Steps, short or full, with the time each one takes. */
function ViewSwitch({ topic, view, onChange }: { topic: TopicRef['topic']; view: PageView; onChange: (view: PageView) => void }) {
  const options: [PageView, string, number][] = [
    ...(topic.steps ? [['steps', 'Steps', topic.steps[1]] as [PageView, string, number]] : []),
    ['short', 'Short', topic.short ?? topic.minutes],
    ['full', 'Full', topic.minutes],
  ];
  return <Segmented label="Version of this topic" options={options.map(([value, name, minutes]) => ({ value, name, note: `${minutes} min` }))} value={view} onChange={onChange} />;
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
            Next in today's plan: <span className="font-semibold text-slate-900 dark:text-slate-100">{itemTitle(next)}</span>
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
  const stepsFirst = useStepsFirst();
  // A choice on the page counts for the address it was made at, so a new address is never read through an old choice.
  const [picked, setPicked] = useState<{ search: string; view: PageView } | null>(null);
  const wantedView = picked?.search === route.search ? picked.view : viewFrom(route.search, topic);
  const [steps, setSteps] = useState<TopicStep[] | null>(null);
  // A link into the text needs the text, so it never opens the steps. Neither does a page whose steps can't load.
  const asked: PageView = wantedView ?? (topic.steps && stepsFirst && !route.hash ? 'steps' : savedView);
  const view: PageView = topic.short === undefined || (asked === 'steps' && body !== null && !steps) ? 'full' : asked;
  const progress = useStepProgress()[topic.id];
  const stepCount = topic.steps?.[0] ?? 0;
  const position = Math.min((stepFrom(route.search) ?? (progress?.step ?? 0) + 1) - 1, stepCount);
  const article = useRef<HTMLDivElement>(null);
  const { prev, next } = neighbours(topic.id);
  const isDone = Boolean(done[topic.id]);
  const inSteps = view === 'steps';
  const problems = useMemo(() => new Map(platform.exercises.flatMap(({ id, topic: of, problem }) => (of === topic.id && problem ? [[problem, exercisePath(platform.id, id)]] : []))), [platform, topic.id]);

  useEffect(() => {
    let cancelled = false;
    setBody(null);
    setError(false);
    setRendered(false);
    setTocOpen(false);
    rememberTopic(platform.id, topic.id);
    // Follow-ups arrive with the text, so nothing moves later. Without them the page still opens.
    const next = topic.critical ? loadFollowUps(platform.id).catch(() => []) : [];
    const parts: Promise<TopicStep[]> = topic.steps ? loadSteps(topic.id).catch(() => []) : Promise.resolve([]);
    Promise.all([loadTopicBody(topic), next, parts]).then(
      ([text, list, own]) => {
        if (cancelled) return;
        setSteps(own.length ? own : null);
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
    if (body === null || inSteps) return;
    let frame = requestAnimationFrame(function check() {
      // The placeholder can hold the same headings, so its going away is what counts.
      if (article.current?.querySelector('h2, p') && !article.current.querySelector('[data-placeholder]')) setRendered(true);
      else frame = requestAnimationFrame(check);
    });
    return () => cancelAnimationFrame(frame);
  }, [body, inSteps]);

  // Each step has an address, so the browser's Back goes one step back. The address also says where the reader is.
  useEffect(() => {
    if (!inSteps) return;
    if (route.hash) return setPicked({ search: route.search, view: 'full' });
    if (stepFrom(route.search) === null) navigate(`/${topic.id}?step=${position + 1}`, { replace: true });
    else goToStep(topic.id, position);
  }, [inSteps, route.search, route.hash, position, topic.id]);
  const goTo = (next: number) => navigate(`/${topic.id}?step=${next + 1}`);

  // A link to something the short version leaves out opens the full version.
  useEffect(() => {
    if (!rendered || !route.hash) return;
    if (scrollToHash(route.hash)) return article.current ? holdHash(route.hash, article.current) : undefined;
    if (view !== 'full') setPicked({ search: route.search, view: 'full' });
  }, [rendered, route.hash, route.search, view]);

  const { items, active } = useTableOfContents(article, rendered, view);
  usePageMeta(`/${topic.id}`, `${topic.title} · ${platform.name}`, topic.summary);

  const chooseView = (next: PageView) => {
    if (topic.steps) setStepsFirst(next === 'steps');
    if (next !== 'steps') setView(next);
    const step = stepFrom(route.search) !== null;
    setPicked({ search: step ? '' : route.search, view: next });
    if (step) navigate(`/${topic.id}`, { replace: true });
  };
  const atEnd = !inSteps || position === stepCount;
  const waiting = <ArticlePlaceholder html={view === 'full' && !practice ? prerenderedArticle(`/${topic.id}`) : null} />;

  return (
    <>
      {!inSteps && <ReadingProgress />}
      <div className="mx-auto flex w-full max-w-[76rem] gap-16 px-5 pb-28 pt-8 sm:px-10 lg:pt-14">
        <article className="min-w-0 max-w-reading flex-1">
          <div className="max-w-[var(--measure)]">
            <nav className="mb-5 flex flex-wrap items-center gap-1.5 text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
              <Link to={`/${platform.id}`} className="tap hover:text-slate-900 dark:hover:text-slate-100">
                {platform.name}
              </Link>
              <ChevronRight width={14} height={14} />
              <Link to={`/${section.id}`} className="tap hover:text-slate-900 dark:hover:text-slate-100">
                {section.title}
              </Link>
            </nav>

            <h1 className="text-[2.125rem] font-semibold leading-[1.12] tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.875rem]">{topic.title}</h1>
            {topic.summary && <p className="lede mt-4">{topic.summary}</p>}

            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.9375rem] text-slate-500 dark:text-slate-400">
              {topic.mustKnow && <MustKnowChip />}
              <span className={`chip chip-${topic.level}`}>{levelLabel[topic.level] ?? topic.level}</span>
              {topic.short === undefined && <span>{topic.minutes} min</span>}
              {topic.questions > 0 && <span>{plural(topic.questions, 'question')}</span>}
              {topic.checked && <span>Checked {dayText(topic.checked, true)}</span>}
            </div>
            <SaveBar address={`/${topic.id}`} title={topic.title} className="mt-3" />

            <TryRound refInfo={refInfo} />

            {(topic.short !== undefined || topic.questions > 0) && (
              <div className="no-print mt-7 flex flex-wrap items-center gap-x-5 gap-y-2">
                {topic.short !== undefined && <ViewSwitch topic={topic} view={view} onChange={chooseView} />}
                {topic.questions > 0 && !inSteps && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={practice}
                    onClick={() => setPractice(!practice)}
                    className="group inline-flex min-h-11 items-center gap-2.5 text-[0.9375rem] font-medium text-slate-700 dark:text-slate-300"
                    title="Hide every answer so you can test yourself"
                  >
                    <span className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${practice ? 'bg-brand-700 dark:bg-brand-500' : 'bg-slate-400 dark:bg-slate-600'}`} aria-hidden="true">
                      <span className={`h-5 w-5 rounded-full bg-white transition-transform ${practice ? 'translate-x-4' : ''}`} />
                    </span>
                    Practice mode
                  </button>
                )}
              </div>
            )}
            {topic.short !== undefined && view === 'short' && (
              <p className="no-print mt-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">
                Overview, traps{topic.critical?.length ? `, ${plural(topic.critical.length, 'critical question')}` : ''} and recap.
              </p>
            )}

            {inSteps && <p className="no-print mt-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">One part at a time, with a question after each. Stop whenever you like: your place is kept.</p>}

            {(items.length > 1 || (inSteps && steps)) && (
              <div className="mt-6 border-y border-slate-200 dark:border-slate-800 xl:hidden">
                <button
                  type="button"
                  onClick={() => setTocOpen((value) => !value)}
                  aria-expanded={tocOpen}
                  className="flex min-h-12 w-full items-center justify-between py-3 text-[0.9375rem] font-semibold text-slate-700 dark:text-slate-200"
                >
                  {inSteps ? 'All steps' : 'On this page'}
                  <ChevronDown width={18} height={18} className={`transition-transform ${tocOpen ? 'rotate-180' : ''}`} />
                </button>
                {tocOpen && (
                  <div className="pb-4 pl-px" onClick={() => setTocOpen(false)}>
                    {inSteps && steps ? <StepList steps={steps} position={position} progress={progress} onGo={goTo} /> : <Toc items={items} active={active} />}
                  </div>
                )}
              </div>
            )}
          </div>

          {inSteps && steps && body !== null && (
            <div className="mt-10 sm:mt-12">
              <Suspense fallback={waiting}>
                <FollowUpContext value={followUps}>
                  <SaveContext value={`/${topic.id}`}>
                    <StepsView refInfo={refInfo} steps={steps} position={position} progress={progress} body={body} onGo={goTo} onFull={() => chooseView('full')} />
                  </SaveContext>
                </FollowUpContext>
              </Suspense>
            </div>
          )}

          <div ref={article} className={inSteps && steps && body !== null ? 'hidden' : 'article prose prose-slate mt-10 dark:prose-invert sm:mt-12'}>
            {error && (
              <p>
                This topic could not load. If you are offline, open it again once you are connected, and it will stay
                available offline after that.
              </p>
            )}
            {!error && body === null && waiting}
            {body !== null && !inSteps && (
              <Suspense fallback={waiting}>
                <FollowUpContext value={followUps}>
                  <ProblemLinks value={problems}>
                    <SaveContext value={`/${topic.id}`}>
                      <Markdown key={view} source={body} short={view === 'short'} critical={topic.critical} />
                    </SaveContext>
                  </ProblemLinks>
                </FollowUpContext>
              </Suspense>
            )}
          </div>

          {body !== null && atEnd && (
            <div className="no-print mt-20 max-w-[var(--measure)] border-t border-slate-200 pt-10 dark:border-slate-800">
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
                className={`inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold transition-colors sm:w-auto ${
                  isDone
                    ? 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-300 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300 dark:ring-emerald-800'
                    : 'bg-brand-700 text-white hover:bg-brand-800 dark:bg-brand-600 dark:hover:bg-brand-500'
                }`}
              >
                <CheckIcon width={18} height={18} />
                {isDone ? 'Marked as done' : 'Mark as done'}
              </button>
              <TestYourself refInfo={refInfo} />
              <TopicExercises refInfo={refInfo} />
              <TopicCases refInfo={refInfo} />
              {platform.pages.stories === topic.id && <StoriesLink />}
              <NextUp topicId={topic.id} />

              <JoinedLinks refInfo={refInfo} />
              {compared.length > 0 && (
                <div className="mt-8">
                  <h2 className="label">The same subject on four platforms</h2>
                  <ul className="mt-1">
                    {compared.map((page) => (
                      <li key={page.slug}>
                        <Link to={`/compare/${page.slug}`} className="inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
                          {page.question} <ChevronRight width={16} height={16} className="shrink-0" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <nav className="mt-12 grid border-t border-slate-200 dark:border-slate-800 sm:grid-cols-2 sm:gap-x-10" aria-label="Previous and next topic">
                {prev ? <Neighbour to={prev.topic.id} label="Previous" title={prev.topic.title} /> : <span className="max-sm:hidden" />}
                {next && <Neighbour to={next.topic.id} label="Next" title={next.topic.title} />}
              </nav>
            </div>
          )}
        </article>

        {(items.length > 1 || (inSteps && steps)) && (
          <aside className="hidden w-56 shrink-0 xl:block">
            <div className="scrollbar-thin sticky top-[calc(var(--header-h)+3.5rem)] max-h-[calc(100vh-var(--header-h)-4rem)] overflow-y-auto">
              <p className="label mb-3">{inSteps ? 'All steps' : 'On this page'}</p>
              {inSteps && steps ? <StepList steps={steps} position={position} progress={progress} onGo={goTo} /> : <Toc items={items} active={active} />}
            </div>
          </aside>
        )}
      </div>
    </>
  );
}

function Neighbour({ to, label, title }: { to: string; label: 'Previous' | 'Next'; title: string }) {
  const next = label === 'Next';
  return (
    <Link to={`/${to}`} className={`group block py-5 max-sm:border-b max-sm:border-slate-200 max-sm:dark:border-slate-800 ${next ? 'sm:text-right' : ''}`}>
      <span className="text-sm text-slate-500 dark:text-slate-400">{label}</span>
      <span className="mt-0.5 block font-serif text-lg font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{title}</span>
    </Link>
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
