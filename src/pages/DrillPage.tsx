import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findTopic } from '../content';
import type { Platform } from '../content/types';
import { CheckIcon, ChevronLeft, ChevronRight, ClockIcon } from '../components/Icons';
import { FollowUps } from '../components/FollowUps';
import { ReadinessPanel } from '../components/Readiness';
import { ShareSet } from '../components/ShareSet';
import { WeakSpots } from '../components/WeakSpots';
import { InlineCode, primaryButton, ProgressBar, quietButton, secondaryButton } from '../components/ui';
import { plural, relativeDayInline, today } from '../lib/day';
import { loadCritical, loadFollowUps, pickRound, pickSharedSet, ROUND, type DrillQuestion, type DrillSet, type FollowUp } from '../lib/drill';
import { drillDay, drillProgress, type Plan } from '../lib/plan';
import { loadCode, loadPoints, loadQuiz, type QuickSet } from '../lib/quick';
import { rateChecklist } from '../lib/score';
import { usePageMeta } from '../lib/meta';
import { splitPage } from '../lib/splitPage';
import { Link, navigate, useRoute } from '../lib/router';
import { readSharedSet, sharedSetPath } from '../lib/share';
import { pageText } from '../site';
import { dueCards, getDrill, recordAnswer, useDrill, usePlan, useQuick, type DrillResult } from '../lib/storage';
import { Markdown } from '../markdown/lazy';

const SECONDS = 90;
/** A topic has a few questions that matter, so its spoken round is short. */
const TOPIC_ROUND = 5;

/** Its code colours are only needed once a quiz starts. */
const QuickRound = splitPage(() => import('../components/QuickRound').then((module) => module.QuickRound));

/** Reads the set from the address, e.g. `?set=section&of=concurrency`. */
function readSet(search: string, platform: Platform, plan: Plan | null): DrillSet | null {
  const params = new URLSearchParams(search);
  const kind = params.get('set');
  if (kind === 'critical' || kind === 'all' || kind === 'due' || kind === 'weak') return { kind };
  const slug = params.get('of');
  if (kind === 'section' && platform.sections.some((section) => section.slug === slug)) return { kind, slug: slug! };
  if (kind === 'topic' && findTopic(`${platform.id}/${slug}`)) return { kind, topic: `${platform.id}/${slug}` };
  if (kind === 'plan' && plan?.track === platform.id) {
    const item = plan.days.flatMap((day) => day.items).find((entry) => entry.kind === 'drill' && drillDay(entry) === Number(params.get('day')));
    if (item) return { kind, item };
  }
  return null;
}

/** Reads a quick round from the address, e.g. `?quiz=mix` or `?quiz=topic&of=concurrency/actors-and-isolation`. */
function readQuick(search: string, platform: Platform): QuickSet | null {
  const params = new URLSearchParams(search);
  const kind = params.get('quiz');
  if (kind === 'mix' || kind === 'code' || kind === 'due' || kind === 'weak') return { kind };
  const of = params.get('of');
  if (kind === 'section' && platform.sections.some((section) => section.slug === of)) return { kind, slug: of! };
  if (kind === 'topic' && findTopic(`${platform.id}/${of}`)) return { kind, topic: `${platform.id}/${of}` };
  return null;
}

export function DrillPage({ platform, shared = false }: { platform: Platform; shared?: boolean }) {
  const text = shared ? pageText.shared(platform.name) : pageText.drill(platform.name);
  usePageMeta(`/${platform.id}/drill`, text.title, text.description);
  const route = useRoute();
  const plan = usePlan();
  const planRef = useRef(plan);
  planRef.current = plan;
  // The set follows the address only: answering a question must not restart the round.
  const set = useMemo(() => (shared ? null : readSet(route.search, platform, planRef.current)), [route.search, platform, shared]);
  const quick = useMemo(() => (shared ? null : readQuick(route.search, platform)), [route.search, platform, shared]);
  if (shared) return <SharedSet key={route.search} platform={platform} search={route.search} />;
  if (quick) return <QuickRound key={route.search} platform={platform} set={quick} />;
  if (!set) return <DrillStart platform={platform} />;
  return <DrillRound key={route.search} platform={platform} set={set} />;
}

function DrillStart({ platform }: { platform: Platform }) {
  const drill = useDrill();
  const plan = usePlan();
  const [link, setLink] = useState<string[] | null>(null);
  const [section, setSection] = useState(platform.sections.find((item) => item.topics.some((topic) => topic.mustKnow))?.slug ?? platform.sections[0].slug);
  const quick = useQuick();
  const due = dueCards(drill, platform.id).length;
  const quickDue = dueCards(quick, platform.id).length;
  const seen = platform.critical.filter(([id]) => drill.cards[id]).length;
  const planItem = plan?.track === platform.id ? plan.days.find((day) => day.day === today())?.items.find((item) => item.kind === 'drill') : undefined;
  const planLeft = planItem && plan ? (planItem.count ?? 0) - drillProgress(plan, planItem, drill) : 0;
  const started = [drill, quick].some(({ cards }) => Object.values(cards).some((card) => card.topic.startsWith(`${platform.id}/`)));
  const quizzes = platform.critical.filter(([, , quiz]) => quiz).length + platform.code.length;
  const inSection = (topic: string) => topic.startsWith(`${section}/`);
  const sectionQuiz = platform.critical.some(([, topic, quiz]) => quiz && inSection(topic)) || platform.code.some(([, topic]) => inSection(topic));

  // Fetch the lists ahead, so the first round starts at once and works offline.
  useEffect(() => {
    for (const load of [loadQuiz, loadCode, loadCritical, loadPoints]) load(platform.id).catch(() => undefined);
    if (quizzes) QuickRound.preload().catch(() => undefined);
  }, [platform.id, quizzes]);

  const spoken: [to: string, title: string, text: string][] = [];
  if (planItem && planLeft > 0) spoken.push([`set=plan&day=${drillDay(planItem)}`, "Today's questions from your plan", `${plural(planLeft, 'question')} left today`]);
  if (due > 0) spoken.push(['set=due', 'What you missed', `${plural(due, 'question is', 'questions are')} back today`]);
  spoken.push(['set=critical', 'Critical questions', `The ${platform.critical.length} most likely to decide the round. ${seen ? `You have answered ${seen}.` : 'Most important first.'}`]);
  spoken.push(['set=all', 'The whole track', 'Ten questions from anywhere, to find gaps you don’t know about']);

  return (
    <div className="guide-surface mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <Breadcrumb platform={platform} />
      <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">Quick drill</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">Answer first, read later. What you miss comes back at the end of the round, and again tomorrow.</p>

      {started && <ReadinessPanel platform={platform} className="mt-7" />}

      {quizzes > 0 && (
        <section className="mt-9" aria-labelledby="tap-heading">
          <h2 id="tap-heading" className={groupTitle}>
            Tap the answer
          </h2>
          <ul className="mt-3 space-y-3">
            <StartRow to={`/${platform.id}/drill?quiz=mix`} title="Quick quiz" text="Ten questions, marked at once, with the reason for every option" featured />
            {quickDue > 0 && <StartRow to={`/${platform.id}/drill?quiz=due`} title="Missed or due again" text={`${plural(quickDue, 'quick question is', 'quick questions are')} back today`} />}
            {platform.code.length > 0 && <StartRow to={`/${platform.id}/drill?quiz=code`} title="Code questions" text="What does this print? Which line has the bug?" />}
          </ul>
        </section>
      )}

      <section className="mt-9" aria-labelledby="say-heading">
        <h2 id="say-heading" className={groupTitle}>
          Say it out loud
        </h2>
        <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-400">90 seconds a question, as in the interview. Then tick the points you covered.</p>
        <ul className="mt-3 space-y-3">
          {spoken.map(([to, title, text]) => (
            <StartRow key={to} to={`/${platform.id}/drill?${to}`} title={title} text={text} featured={quizzes === 0 && to === spoken[0][0]} />
          ))}
        </ul>
      </section>

      {/* An empty score says little to a new reader, so the ways to start come first. */}
      {!started && <ReadinessPanel platform={platform} className="mt-9" />}

      <section className="card mt-9 p-5">
        <label htmlFor="drill-section" className="block text-lg font-extrabold text-slate-900 dark:text-white">
          One section
        </label>
        <select
          id="drill-section"
          value={section}
          onChange={(event) => setSection(event.target.value)}
          className="mt-3 min-h-12 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          {platform.sections
            .filter((item) => item.topics.some((topic) => topic.questions > 0))
            .map((item) => (
              <option key={item.slug} value={item.slug}>
                {item.title}
              </option>
            ))}
        </select>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          {sectionQuiz && (
            <Link to={`/${platform.id}/drill?quiz=section&of=${section}`} className={secondaryButton}>
              Quiz it
            </Link>
          )}
          <Link to={`/${platform.id}/drill?set=section&of=${section}`} className={secondaryButton}>
            Say it out loud
          </Link>
        </div>
      </section>
      <WeakSpots platform={platform} className="mt-3" />

      <section className="mt-10 border-t border-slate-200 pt-8 dark:border-slate-800">
        <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Drill with a friend</h2>
        <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-400">
          Get a link that opens the same ten critical questions for both of you. No account needed.
        </p>
        <div className="mt-4">
          {link ? (
            <>
              <ShareSet platform={platform} ids={link} />
              <Link to={sharedSetPath(platform.id, link)} className="mt-2 inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                Answer them yourself <ChevronRight width={16} height={16} />
              </Link>
            </>
          ) : (
            <button type="button" className={secondaryButton} onClick={() => void pickSharedSet(platform.id).then(setLink, () => undefined)}>
              Make a link
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

const groupTitle = 'text-xl font-extrabold tracking-tight text-slate-900 dark:text-white';

function StartRow({ to, title, text, featured = false }: { to: string; title: string; text: string; featured?: boolean }) {
  return (
    <li>
      <Link
        to={to}
        className={`flex items-center gap-4 rounded-2xl border p-5 transition-colors ${
          featured
            ? 'guide-primary-action border-transparent bg-brand-600 text-white'
            : 'border-slate-200 bg-white text-slate-900 hover:border-brand-400 dark:border-slate-800 dark:bg-panel-dark dark:text-white dark:hover:border-brand-500'
        }`}
      >
        <span className="flex-1">
          <span className="block text-lg font-extrabold">{title}</span>
          <span className={`mt-0.5 block text-sm ${featured ? 'text-white/90' : 'text-slate-600 dark:text-slate-400'}`}>{text}</span>
        </span>
        <ChevronRight className="shrink-0" />
      </Link>
    </li>
  );
}

const NUMBERS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** What a friend sees first. It says how it works before any clock runs. */
function SharedSet({ platform, search }: { platform: Platform; search: string }) {
  const { ids, asked } = useMemo(() => readSharedSet(search), [search]);
  const set = useMemo<DrillSet>(() => ({ kind: 'shared', ids }), [ids]);
  const [found, setFound] = useState<number | null>(ids.length ? null : 0);
  const [failed, setFailed] = useState(false);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!ids.length) return;
    let cancelled = false;
    pickRound(platform.id, set).then(
      (questions) => !cancelled && setFound(questions.length),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [platform.id, ids, set]);

  if (started) return <DrillRound platform={platform} set={set} />;
  if (failed) {
    return (
      <Message title="The questions could not load">
        <p>Check your connection, then open the link again.</p>
      </Message>
    );
  }
  if (found === null) return <Message title="Opening the questions…" />;
  if (found === 0) {
    return (
      <Message title="This link has no questions we can open">
        <p>It was probably cut off when it was copied. Ask for it again, or start with the questions an interviewer is most likely to ask.</p>
        <Link to={`/${platform.id}/drill?set=critical`} className={`${primaryButton} mt-6`}>
          Drill ten critical {platform.name} questions
        </Link>
      </Message>
    );
  }
  const missing = asked - found;
  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      <p className="font-bold text-slate-600 dark:text-slate-400">Someone sent you these</p>
      <h1 className="mt-2 text-4xl font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white">
        {NUMBERS[found]} {platform.name} interview {found === 1 ? 'question' : 'questions'}
      </h1>
      <p className="mt-4 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        Answer each one out loud within 90 seconds, then open the answer and say how close you were. It's the same set your friend has, in the same order.
      </p>
      {missing > 0 && (
        <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          {plural(missing, 'question')} from this link could not be found. The guide may have changed since, or the link was cut off.
        </p>
      )}
      <button type="button" className={`${primaryButton} mt-8 w-full text-lg sm:w-auto sm:px-10`} onClick={() => setStarted(true)}>
        Start
      </button>
      <p className="mt-6 text-slate-600 dark:text-slate-400">
        No account needed. Your answers stay on this device. <Link to="/" className="font-semibold underline underline-offset-4">What is this guide?</Link>
      </p>
    </div>
  );
}

function Breadcrumb({ platform }: { platform: Platform }) {
  return (
    <nav className="text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
      <Link to={`/${platform.id}`} className="inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-white">
        <ChevronLeft width={14} height={14} /> {platform.name}
      </Link>
    </nav>
  );
}

interface Answer {
  question: DrillQuestion;
  result: DrillResult;
  /** Points said and points in all, when the question has a checklist. */
  points?: [number, number];
}

function DrillRound({ platform, set }: { platform: Platform; set: DrillSet }) {
  const [round, setRound] = useState(0);
  const [queue, setQueue] = useState<DrillQuestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const [open, setOpen] = useState(false);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [size, setSize] = useState(0);
  const [followUps, setFollowUps] = useState<ReadonlyMap<string, FollowUp[]>>(new Map());
  const [checklists, setChecklists] = useState<Record<string, string[]>>({});
  const [ticked, setTicked] = useState<number[]>([]);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let cancelled = false;
    setQueue(null);
    setFailed(false);
    setPosition(0);
    setOpen(false);
    setAnswers([]);
    setTicked([]);
    pickRound(platform.id, set, set.kind === 'topic' ? TOPIC_ROUND : ROUND).then(
      (questions) => {
        if (cancelled) return;
        setQueue(questions);
        setSize(questions.length);
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [platform.id, set, round]);

  // Fetch the renderer while the reader thinks, so the first answer opens at once.
  useEffect(() => {
    Markdown.preload().catch(() => undefined);
    // A round works without its follow-ups, so a failed download is not worth a message.
    loadFollowUps(platform.id).then((list) => setFollowUps(new Map(list.map((item) => [item.id, item.next]))), () => undefined);
    // Without its checklist a question is rated with three buttons, as those without points are.
    loadPoints(platform.id).then(setChecklists, () => undefined);
  }, [platform.id]);

  const question = queue?.[position];
  const returning = position >= size;
  const points = question && checklists[question.id];

  const answer = useCallback(
    (result: DrillResult, said?: [number, number]) => {
      if (!question) return;
      recordAnswer(question.id, question.topic, result, said);
      setAnswers((previous) => [...previous, { question, result, points: said }]);
      // A miss goes to the end of the line, but nobody should be stuck on one question: twice is enough.
      const misses = answers.filter((item) => item.question.id === question.id && item.result === 'missed').length;
      if (result === 'missed' && misses < 2) setQueue((previous) => [...previous!, question]);
      setPosition((previous) => previous + 1);
      setOpen(false);
      setTicked([]);
      window.scrollTo({ top: 0 });
    },
    [question, answers],
  );
  const toggle = useCallback((index: number) => setTicked((previous) => (previous.includes(index) ? previous.filter((item) => item !== index) : [...previous, index])), []);
  const finish = useCallback(() => {
    if (points) answer(rateChecklist(ticked.length, points.length), [ticked.length, points.length]);
  }, [points, ticked, answer]);

  // Screen readers and keyboards start each question at its title.
  useEffect(() => {
    if (position > 0) title.current?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || !question) return;
      const target = event.target as HTMLElement;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || document.querySelector('[role="dialog"]')) return;
      if (!open && event.key === ' ' && !/^(BUTTON|A|SUMMARY)$/.test(target.tagName)) {
        event.preventDefault();
        setOpen(true);
      } else if (open && points) {
        if (Number(event.key) >= 1 && Number(event.key) <= points.length) toggle(Number(event.key) - 1);
        else if (event.key === 'Enter' && !event.repeat && !/^(BUTTON|A|SUMMARY)$/.test(target.tagName)) finish();
      } else if (open && ['1', '2', '3'].includes(event.key)) {
        answer((['missed', 'almost', 'got'] as const)[Number(event.key) - 1]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [question, open, answer, points, toggle, finish]);

  if (failed) {
    return (
      <Message title="The questions could not load">
        <p>If you are offline, open the drill once with a connection. The critical list then works without one.</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={primaryButton} onClick={() => setRound((value) => value + 1)}>
            Try again
          </button>
          <Link to={`/${platform.id}`} className={secondaryButton}>
            Back to {platform.name}
          </Link>
        </div>
      </Message>
    );
  }
  if (!queue) return <Message title="Picking your questions…" />;
  if (!queue.length && set.kind === 'weak') {
    return (
      <Message title="No weak spots yet">
        <p>They show up once you have answered a few drill questions. Start with the ones an interviewer is most likely to ask.</p>
        <Link to={`/${platform.id}/drill?set=critical`} className={`${primaryButton} mt-6`}>
          Drill the critical list
        </Link>
      </Message>
    );
  }
  if (!queue.length) {
    return (
      <Message title="Nothing is waiting here">
        <p>There are no questions to bring back right now.</p>
        <Link to={`/${platform.id}/drill?set=critical`} className={`${primaryButton} mt-6`}>
          Drill the critical list
        </Link>
      </Message>
    );
  }
  if (!question) return <Summary platform={platform} set={set} answers={answers} onAgain={() => setRound((value) => value + 1)} />;

  const ref = findTopic(question.topic);
  const next = followUps.get(question.id);
  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--header-h))] max-w-3xl flex-col px-4 pt-5 sm:px-8 sm:pt-8">
      <div className="flex items-center gap-4">
        <div className="flex-1">
          <ProgressBar value={position} max={queue.length} label="Questions answered" />
        </div>
        <Link to={`/${platform.id}/drill`} className="text-sm font-semibold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">
          Stop
        </Link>
      </div>
      <p className="mt-3 text-sm font-semibold text-slate-600 dark:text-slate-400">
        {returning ? 'Back again: you missed this one' : `Question ${position + 1} of ${size}`}
        {ref && ` · ${ref.topic.title}`}
      </p>

      <div className="flex-1 pb-6">
        <h1 ref={title} tabIndex={-1} className="mt-5 text-2xl font-extrabold leading-snug tracking-tight text-slate-900 !outline-none !ring-0 dark:text-white sm:text-3xl sm:leading-snug">
          <InlineCode text={question.text} />
        </h1>
        {open ? (
          <div className="mt-6">
            {points && (
              <>
                <Checklist points={points} ticked={ticked} onToggle={toggle} />
                <h2 className="mb-3 mt-9 text-sm font-bold text-slate-600 dark:text-slate-400">The full answer</h2>
              </>
            )}
            <div className="article prose prose-slate dark:prose-invert">
              <Suspense fallback={null}>
                <Markdown source={question.answer} />
              </Suspense>
            </div>
            {ref && (
              <Link to={`/${question.topic}#q${question.number}`} className="mt-6 inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                Read it in {ref.topic.title} <ChevronRight width={16} height={16} />
              </Link>
            )}
            {next && (
              <div className="article prose prose-slate mt-6 dark:prose-invert [&_.follow-ups]:pt-5">
                <FollowUps key={question.id} items={next} inTurn />
              </div>
            )}
          </div>
        ) : (
          <Timer key={position} />
        )}
      </div>

      <div className="sticky bottom-0 -mx-4 border-t border-slate-200 bg-paper/95 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur dark:border-slate-800 dark:bg-paper-dark/95 sm:-mx-8 sm:px-8">
        {open && points ? (
          <div className="flex items-center gap-4">
            <p className="min-w-0 flex-1 font-bold leading-tight text-slate-900 dark:text-white" aria-live="polite">
              <span className="tabular-nums">
                {ticked.length} of {points.length}
              </span>{' '}
              points
              <span className="block text-sm font-semibold text-slate-600 dark:text-slate-400">{VERDICT[rateChecklist(ticked.length, points.length)]}</span>
            </p>
            <button type="button" className={`${primaryButton} shrink-0 px-7`} onClick={finish}>
              Next
            </button>
          </div>
        ) : open ? (
          <div role="group" aria-label="How did you do?">
            <p className="mb-2 text-center text-sm font-semibold text-slate-600 dark:text-slate-400">How close was your answer?</p>
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              <RateButton tone="missed" shortcut="1" onClick={() => answer('missed')}>
                Missed
              </RateButton>
              <RateButton tone="almost" shortcut="2" onClick={() => answer('almost')}>
                Almost
              </RateButton>
              <RateButton tone="got" shortcut="3" onClick={() => answer('got')}>
                Got it
              </RateButton>
            </div>
          </div>
        ) : (
          <button type="button" className={`${primaryButton} w-full text-lg`} onClick={() => setOpen(true)}>
            Show the answer
          </button>
        )}
      </div>
    </div>
  );
}

const TONES: Record<DrillResult, string> = {
  missed: 'bg-rose-100 text-rose-900 hover:bg-rose-200 dark:bg-rose-900/60 dark:text-rose-50 dark:hover:bg-rose-900',
  almost: 'bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-900/60 dark:text-amber-50 dark:hover:bg-amber-900',
  got: 'bg-emerald-100 text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-900/60 dark:text-emerald-50 dark:hover:bg-emerald-900',
};

/** What the ticks add up to, in the same three steps as everywhere else in the drill. */
const VERDICT: Record<DrillResult, string> = {
  missed: 'Counts as missed, back tomorrow',
  almost: 'Almost, back in two days',
  got: 'A good answer',
};

/** The points of a strong answer, to tick after speaking. */
function Checklist({ points, ticked, onToggle }: { points: string[]; ticked: number[]; onToggle: (index: number) => void }) {
  return (
    <section aria-labelledby="checklist">
      <h2 id="checklist" className="text-lg font-extrabold text-slate-900 dark:text-white">
        Which of these did you say?
      </h2>
      <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">Be strict: an interviewer only counts what they heard.</p>
      <ul className="card mt-3 divide-y divide-slate-100 dark:divide-slate-800">
        {points.map((point, index) => {
          const on = ticked.includes(index);
          return (
            <li key={point}>
              <button type="button" role="checkbox" aria-checked={on} aria-keyshortcuts={String(index + 1)} onClick={() => onToggle(index)} className="flex min-h-14 w-full items-center gap-3.5 px-4 py-3 text-left sm:px-5">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${on ? 'bg-emerald-600 text-white' : 'border-2 border-slate-400 dark:border-slate-500'}`}>
                  {on && <CheckIcon width={16} height={16} strokeWidth={3.5} />}
                </span>
                <span className="min-w-0 flex-1 leading-snug text-slate-800 dark:text-slate-200">
                  <InlineCode text={point} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RateButton({ tone, shortcut, onClick, children }: { tone: DrillResult; shortcut: string; onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} aria-keyshortcuts={shortcut} className={`min-h-14 rounded-xl px-2 text-base font-extrabold transition-colors ${TONES[tone]}`}>
      {children}
    </button>
  );
}

function Timer() {
  const [left, setLeft] = useState(SECONDS);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    // Count from the clock, not from ticks: a phone slows timers down when the screen dims.
    const end = Date.now() + left * 1000;
    const timer = window.setInterval(() => {
      const rest = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(rest);
      if (rest === 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
    // `left` is read once per start, on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  const length = 2 * Math.PI * 20;
  return (
    <div className="mt-8 flex items-center gap-4">
      <svg viewBox="0 0 48 48" width="56" height="56" className="-rotate-90" aria-hidden="true">
        <circle cx="24" cy="24" r="20" fill="none" strokeWidth="5" className="stroke-slate-200 dark:stroke-slate-800" />
        <circle
          cx="24"
          cy="24"
          r="20"
          fill="none"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - left / SECONDS)}
          className={left > 15 ? 'stroke-brand-500' : 'stroke-amber-500'}
        />
      </svg>
      <div>
        <p className="font-bold text-slate-900 dark:text-white">
          {left > 0 ? (
            <>
              Say your answer out loud. <span className="tabular-nums">{left} s</span>
            </>
          ) : (
            <span role="status">Time is up. Finish your sentence, then check.</span>
          )}
        </p>
        {left > 0 && (
          <button type="button" className="-ml-1 inline-flex min-h-9 items-center gap-1 rounded-lg px-1 text-sm font-semibold text-slate-600 hover:underline dark:text-slate-400" onClick={() => setPaused((value) => !value)}>
            <ClockIcon width={15} height={15} /> {paused ? 'Start the timer again' : 'Pause'}
          </button>
        )}
      </div>
    </div>
  );
}

function Message({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-16 sm:px-8">
      <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">{title}</h1>
      <div className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">{children}</div>
    </div>
  );
}

function Summary({ platform, set, answers, onAgain }: { platform: Platform; set: DrillSet; answers: Answer[]; onAgain: () => void }) {
  const plan = usePlan();
  const drill = useDrill();
  // The first try counts as the score: getting it right a minute later is practice, not knowledge.
  const first = answers.filter((item, index) => answers.findIndex((other) => other.question.id === item.question.id) === index);
  const got = first.filter((item) => item.result === 'got').length;
  const weak = first.filter((item) => item.result !== 'got');
  const planLeft = set.kind === 'plan' && plan ? (set.item.count ?? 0) - drillProgress(plan, set.item, drill) : 0;
  const ids = first.map((item) => item.question.id);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      <p className="text-sm font-bold text-slate-600 dark:text-slate-400">{platform.name} drill</p>
      <h1 ref={heading} tabIndex={-1} className="mt-2 text-4xl font-extrabold tracking-tight text-slate-900 !outline-none !ring-0 dark:text-white">
        {got} of {first.length} answered well
      </h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        {weak.length === 0
          ? 'All of them, out loud and in time. These come back after a longer gap.'
          : `${plural(weak.length, 'answer needs', 'answers need')} another look. Read the topic, not only the answer.`}
      </p>

      {weak.length > 0 && (
        <ul className="card mt-6 divide-y divide-slate-100 dark:divide-slate-800">
          {weak.map(({ question, result, points }) => {
            const due = getDrill().cards[question.id]?.due ?? 0;
            const ref = findTopic(question.topic);
            return (
              <li key={question.id}>
                <Link to={`/${question.topic}?view=short`} className="group flex items-start gap-3 px-5 py-4">
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                      <InlineCode text={question.text} />
                    </span>
                    <span className="mt-1 block text-sm text-slate-600 dark:text-slate-400">
                      {ref?.topic.title}
                      {due > 0 && ` · back ${relativeDayInline(due)}`}
                    </span>
                  </span>
                  <span className={`chip shrink-0 ${TONES[result]}`}>{points ? `${points[0]} of ${points[1]} points` : result === 'missed' ? 'Missed' : 'Almost'}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        {set.kind === 'shared' ? (
          <Link to={plan ? `/${platform.id}/drill?set=critical` : `/plan?track=${platform.id}`} className={primaryButton}>
            {plan ? 'Ten critical questions' : 'Make a plan for your interview'}
          </Link>
        ) : set.kind === 'plan' && planLeft <= 0 ? (
          <Link to="/plan" className={primaryButton}>
            Back to today's plan
          </Link>
        ) : (
          <button type="button" className={primaryButton} onClick={onAgain}>
            {set.kind === 'plan' ? `Next ${Math.min(ROUND, planLeft)} of today's ${planLeft} left` : set.kind === 'topic' ? 'Once more' : 'Another ten'}
          </button>
        )}
        {set.kind === 'plan' && planLeft > 0 ? (
          <Link to="/plan" className={secondaryButton}>
            Back to the plan
          </Link>
        ) : (
          <button type="button" className={set.kind === 'plan' ? quietButton : secondaryButton} onClick={() => navigate(`/${platform.id}/drill`)}>
            Choose something else
          </button>
        )}
      </div>

      {set.kind !== 'shared' && <ReadinessPanel platform={platform} className="mt-10" />}
      {set.kind !== 'weak' && <WeakSpots platform={platform} className="mt-3" />}

      <section className="mt-10 border-t border-slate-200 pt-8 dark:border-slate-800">
        <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">{first.length === 1 ? 'Send this question' : `Send these ${first.length}`} to a friend</h2>
        <p className="mb-4 mt-1 leading-relaxed text-slate-600 dark:text-slate-400">They get the same questions in the same order, and none of your answers.</p>
        <ShareSet platform={platform} ids={ids} />
      </section>
    </div>
  );
}
