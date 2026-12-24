import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findTopic, loadTopicBody, roundsOf } from '../content';
import { countChecks, LEVELS, levelOf, ROUND_MINUTES, splitRound, stepAt, stepEnd, STEPS, type Round, type RoundCheck, type RoundLevel } from '../content/rounds';
import type { Platform, TopicRef } from '../content/types';
import { CheckIcon, ChevronLeft, ChevronRight, ClockIcon } from '../components/Icons';
import { InlineCode, primaryButton, quietButton, secondaryButton } from '../components/ui';
import { dayOf, relativeDayInline } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { Link, navigate, useRoute } from '../lib/router';
import { dropRound, getActiveRound, roundTime, saveRound, startRound, updateRound, useActiveRound, usePlan, useRounds, type ActiveRound, type RoundResult } from '../lib/storage';
import { Markdown } from '../markdown/lazy';
import { pageText } from '../site';

const END = ROUND_MINUTES * 60;
/** After this long without a sign of life, the reader decides whether the time counts. */
const AWAY = 60_000;
/** The clock doesn't take the box away from somebody who is typing. */
const TYPING = 8_000;

const heading = 'font-extrabold tracking-tight text-slate-900 dark:text-white';
const muted = 'text-slate-600 dark:text-slate-400';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const levelName = (level: RoundLevel | null) => LEVELS.find((item) => item.id === level)?.name;

const LEVEL_CHIP: Record<RoundLevel, string> = {
  mid: 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200',
  senior: 'bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-200',
  staff: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
};

export function RoundPage({ platform }: { platform: Platform }) {
  usePageMeta(`/${platform.id}/round`, pageText.round.title, pageText.round.description);
  const route = useRoute();
  const active = useActiveRound();
  const cases = roundsOf(platform);
  const params = new URLSearchParams(route.search);
  const ref = cases.find((item) => item.topic.slug === params.get('case'));
  if (!ref) return <RoundIndex platform={platform} cases={cases} />;
  if (active?.topic === ref.topic.id) return <RoundRun key={ref.topic.id} platform={platform} refInfo={ref} active={active} />;
  if (params.has('done')) return <RoundSummary platform={platform} refInfo={ref} />;
  return <RoundReady platform={platform} refInfo={ref} other={active} />;
}

function Breadcrumb({ to, children }: { to: string; children: string }) {
  return (
    <nav className="text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
      <Link to={to} className="inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-white">
        <ChevronLeft width={14} height={14} /> {children}
      </Link>
    </nav>
  );
}

const roundPath = (ref: TopicRef) => `/${ref.platform.id}/round?case=${ref.topic.slug}`;

/** `Senior, yesterday` */
function lastTry(results: RoundResult[] | undefined): string | null {
  if (!results?.length) return null;
  const [last] = results;
  return `${levelName(levelOf(last.got, last.of)) ?? 'Not there yet'}, ${relativeDayInline(dayOf(last.at))}`;
}

// ---- Choosing a case --------------------------------------------------------------------------

function RoundIndex({ platform, cases }: { platform: Platform; cases: TopicRef[] }) {
  const active = useActiveRound();
  const rounds = useRounds();
  const running = active ? findTopic(active.topic) : undefined;
  const surprise = () => {
    const fresh = cases.filter((item) => !rounds[item.topic.id]);
    const pool = fresh.length ? fresh : cases;
    navigate(roundPath(pool[Math.floor(Math.random() * pool.length)]));
  };
  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <Breadcrumb to={`/${platform.id}`}>{platform.name}</Breadcrumb>
      <h1 className={`mt-3 text-3xl sm:text-4xl ${heading}`}>Timed design round</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        One question and {ROUND_MINUTES} minutes, like the real interview. The clock moves you through six steps while you type notes. The sample answer stays hidden until you stop, and then you score yourself against it.
      </p>

      {running ? (
        <Link to={roundPath(running)} className={`${primaryButton} mt-6 w-full sm:w-auto`}>
          Go on with {running.topic.title} <ChevronRight width={18} height={18} />
        </Link>
      ) : (
        <button type="button" className={`${primaryButton} mt-6 w-full sm:w-auto`} onClick={surprise}>
          Surprise me with a case
        </button>
      )}

      {platform.sections
        .filter((section) => section.topics.some((topic) => topic.round))
        .map((section) => (
          <section key={section.id} className="mt-10">
            <h2 className={`text-xl ${heading}`}>{section.title}</h2>
            <ul className="card mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {cases
                .filter((item) => item.section === section)
                .map((item) => {
                  const last = lastTry(rounds[item.topic.id]);
                  return (
                    <li key={item.topic.id}>
                      <Link to={roundPath(item)} className="group flex items-center gap-4 px-4 py-4 sm:px-5">
                        <span className="min-w-0 flex-1">
                          <span className="block font-bold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{item.topic.title}</span>
                          <span className={`mt-0.5 block text-sm leading-relaxed ${muted}`}>{item.topic.round}</span>
                          {last && <span className="mt-1 block text-sm font-bold text-emerald-700 dark:text-emerald-300">{last}</span>}
                        </span>
                        <ChevronRight className="shrink-0 text-slate-400" />
                      </Link>
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
    </div>
  );
}

// ---- Before the clock runs --------------------------------------------------------------------

function RoundReady({ platform, refInfo, other }: { platform: Platform; refInfo: TopicRef; other: ActiveRound | null }) {
  const { topic } = refInfo;
  const running = other ? findTopic(other.topic) : undefined;
  const last = lastTry(useRounds()[topic.id]);
  // The page's file holds the interviewer's answers and the score list, so fetch it before the clock runs.
  useEffect(() => {
    loadTopicBody(topic).catch(() => undefined);
    Markdown.preload().catch(() => undefined);
  }, [topic]);
  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <Breadcrumb to={`/${platform.id}/round`}>All cases</Breadcrumb>
      <h1 className={`mt-3 text-3xl sm:text-4xl ${heading}`}>{topic.title}</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        {ROUND_MINUTES} minutes in six steps. Talk out loud as you would to an interviewer, draw on paper, and type the short version here. The question appears when the clock starts.
      </p>
      {last && <p className="mt-3 font-bold text-emerald-700 dark:text-emerald-300">Your last round: {last}</p>}

      <ol className="card mt-6 divide-y divide-slate-100 dark:divide-slate-800">
        {STEPS.map((step, index) => (
          <li key={step.name} className="flex items-baseline gap-4 px-4 py-3 sm:px-5">
            <span className="w-4 shrink-0 text-sm font-bold tabular-nums text-slate-500 dark:text-slate-400">{index + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="font-bold text-slate-900 dark:text-white">{step.name}</span>
              <span className={`mt-0.5 block text-sm ${muted}`}>{step.goal}</span>
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-500 dark:text-slate-400">{step.minutes} min</span>
          </li>
        ))}
      </ol>

      {running && (
        <p className="mt-6 rounded-xl bg-amber-50 px-4 py-3 leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          You have a round open: {running.topic.title}.{' '}
          <Link to={roundPath(running)} className="font-bold underline underline-offset-4">
            Go on with it
          </Link>
          , or start here and lose its notes.
        </p>
      )}
      <button
        type="button"
        className={`${primaryButton} mt-6 w-full text-lg sm:w-auto sm:px-10`}
        onClick={() => {
          startRound(topic.id, STEPS.length);
          window.scrollTo({ top: 0 });
        }}
      >
        Start the clock
      </button>
      <p className={`mt-4 text-sm leading-relaxed ${muted}`}>
        You can pause, and a reload keeps your notes. New to this? Read <Link to={`/${platform.sections[0].topics[0].id}`} className="font-semibold underline underline-offset-4">{platform.sections[0].topics[0].title}</Link> first.
      </p>
    </div>
  );
}

// ---- The round --------------------------------------------------------------------------------

function useRound(refInfo: TopicRef) {
  const [round, setRound] = useState<Round | null>(null);
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    let cancelled = false;
    loadTopicBody(refInfo.topic).then(
      (body) => !cancelled && setRound(splitRound(body)),
      () => {
        if (!cancelled) window.setTimeout(() => !cancelled && setFailed((count) => count + 1), 3000);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [refInfo.topic, failed]);
  return { round, failed: failed > 0 };
}

function RoundRun({ platform, refInfo, active }: { platform: Platform; refInfo: TopicRef; active: ActiveRound }) {
  const { round, failed } = useRound(refInfo);
  // Decided once, when the page opens: was the reader away while the clock ran?
  const [away, setAway] = useState(() => (active.phase === 'design' && active.since !== null ? Math.max(0, Date.now() - active.seen) : 0));

  if (active.phase === 'score') return <RoundScore platform={platform} refInfo={refInfo} active={active} round={round} failed={failed} />;
  if (away > AWAY) {
    const before = roundTime(active, active.seen);
    const resume = (used: number) => {
      const now = Date.now();
      updateRound({ used, since: now, seen: now });
      setAway(0);
    };
    return (
      <div className="mx-auto max-w-2xl px-4 pb-24 pt-10 sm:px-8 sm:pt-16">
        <h1 className={`text-3xl ${heading}`}>Your round is still here</h1>
        <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
          {refInfo.topic.title}, at {clock(before / 1000)} of {ROUND_MINUTES}:00. This page was closed for {away < 90 * 60_000 ? `about ${Math.max(1, Math.round(away / 60_000))} min` : 'a while'}. Your notes are saved.
        </p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <button type="button" className={primaryButton} onClick={() => resume(before)}>
            Go on from {clock(before / 1000)}
          </button>
          {before + away < END * 1000 && (
            <button type="button" className={secondaryButton} onClick={() => resume(before + away)}>
              I kept working, count the time
            </button>
          )}
        </div>
        <button type="button" className={`${quietButton} mt-3 -ml-4`} onClick={() => dropRound()}>
          Drop this round
        </button>
      </div>
    );
  }
  return <RoundClock refInfo={refInfo} active={active} round={round} failed={failed} />;
}

/** Keeps the screen on while the clock runs: people draw on paper for minutes. Not every browser can. */
function useScreenOn(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (next) => {
          if (stopped) void next.release();
          else lock = next;
        },
        () => undefined,
      );
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, [on]);
}

function RoundClock({ refInfo, active, round, failed }: { refInfo: TopicRef; active: ActiveRound; round: Round | null; failed: boolean }) {
  const [, tick] = useState(0);
  const typed = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const running = active.since !== null;
  const seconds = Math.floor(roundTime(active) / 1000);
  const over = seconds >= END;
  const due = stepAt(seconds);
  const step = STEPS[active.step];
  // The last step the clock moved to, so going back to an earlier one is the reader's choice.
  const reached = useRef(due);
  useScreenOn(running);

  const goTo = useCallback((next: number, byHand: boolean) => {
    updateRound({ step: next });
    window.scrollTo({ top: 0 });
    if (byHand) window.setTimeout(() => title.current?.focus({ preventScroll: true }), 0);
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      const current = getActiveRound();
      if (!current || current.since === null) return;
      const now = Date.now();
      if (now - current.seen > 5000) updateRound({ seen: now });
      const target = stepAt(roundTime(current, now) / 1000);
      if (target > reached.current && now - typed.current > TYPING) {
        // Follow the clock only from the step before: a reader elsewhere went there on purpose.
        if (current.step === target - 1) goTo(target, false);
        reached.current = target;
      }
      tick((count) => count + 1);
    }, 500);
    return () => window.clearInterval(timer);
  }, [running, goTo]);

  // A phone can stop this page without warning, so note the time when it goes out of sight.
  useEffect(() => {
    const onHide = () => updateRound({ seen: Date.now() });
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  const pause = () => {
    const now = Date.now();
    updateRound((current) => (current.since === null ? { since: now, seen: now } : { used: roundTime(current, now), since: null, seen: now }));
  };
  const finish = () => {
    const now = Date.now();
    updateRound((current) => ({ phase: 'score', used: Math.min(roundTime(current, now), END * 1000), since: null, seen: now }));
    window.scrollTo({ top: 0 });
  };

  const left = stepEnd(active.step) - seconds;
  const place = over
    ? 'Time is up. Finish your sentence, then score it.'
    : active.step > due
      ? 'You are ahead of the clock.'
      : left > 0
        ? `${clock(left)} left for this step`
        : `The clock is at step ${due + 1}: ${STEPS[due].name}`;

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--header-h))] max-w-5xl flex-col px-4 pt-4 sm:px-8 sm:pt-6">
      <div className="flex items-center gap-4">
        <p className={`text-3xl tabular-nums ${heading} ${running ? '' : 'opacity-60'}`} role="timer" aria-label="Time used">
          {clock(Math.min(seconds, END))}
        </p>
        <p className={`min-w-0 flex-1 text-sm font-semibold leading-snug ${over || (active.step < due && left <= 0) ? 'text-amber-800 dark:text-amber-300' : muted}`} aria-live="polite">
          {running || over ? (left > 0 && !over && active.step <= due ? <span aria-hidden="true">{place}</span> : place) : 'Paused'}
        </p>
        <button type="button" className={`${quietButton} -mr-2 shrink-0 sm:mr-0`} onClick={pause} disabled={over}>
          <ClockIcon width={16} height={16} className="mr-1.5" /> {running ? 'Pause' : 'Go on'}
        </button>
      </div>

      <StepBar view={active.step} seconds={seconds} notes={active.notes} onPick={(index) => goTo(index, true)} />

      <div className="grid flex-1 content-start gap-x-10 gap-y-6 pb-6 pt-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <p className="rounded-2xl bg-slate-100 px-4 py-3 font-semibold leading-relaxed text-slate-900 dark:bg-slate-900 dark:text-slate-100 sm:px-5">“{refInfo.topic.round}”</p>
          <h1 ref={title} tabIndex={-1} className={`mt-6 text-2xl !outline-none !ring-0 sm:text-3xl ${heading}`}>
            {active.step + 1}. {step.name}
          </h1>
          <p className="mt-1.5 leading-relaxed text-slate-700 dark:text-slate-300">{step.goal}</p>
          {active.step === 0 ? (
            <Interviewer round={round} failed={failed} asked={active.asked} />
          ) : (
            <ul className={`mt-4 space-y-1.5 leading-relaxed ${muted}`}>
              {step.prompts.map((prompt) => (
                <li key={prompt} className="flex gap-2.5">
                  <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                  {prompt}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-col">
          <label htmlFor="round-notes" className="font-bold text-slate-900 dark:text-white">
            Your notes for this step
          </label>
          <textarea
            id="round-notes"
            key={active.step}
            value={active.notes[active.step]}
            onChange={(event) => {
              typed.current = Date.now();
              const { value } = event.target;
              updateRound((current) => ({ notes: current.notes.map((note, index) => (index === current.step ? value : note)) }));
            }}
            placeholder="Short lines are enough. You will compare them with the sample answer."
            className="mt-2 min-h-[12rem] w-full flex-1 resize-y rounded-2xl border border-slate-300 bg-white p-4 text-base leading-relaxed text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-400 lg:min-h-[22rem]"
          />
        </div>
      </div>

      <div className="sticky bottom-0 -mx-4 flex gap-3 border-t border-slate-200 bg-paper/95 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur dark:border-slate-800 dark:bg-paper-dark/95 sm:-mx-8 sm:px-8">
        {active.step < STEPS.length - 1 && !over ? (
          <>
            <button type="button" className={`${primaryButton} flex-1 lg:flex-none lg:px-10`} onClick={() => goTo(active.step + 1, true)}>
              Next: {STEPS[active.step + 1].name}
            </button>
            <button type="button" className={`${quietButton} min-h-12`} onClick={() => window.confirm('Stop here and score what you have?') && finish()}>
              Stop
            </button>
          </>
        ) : (
          <button type="button" className={`${primaryButton} w-full lg:w-auto lg:px-10`} onClick={finish}>
            Stop and score it
          </button>
        )}
      </div>
    </div>
  );
}

/** Six parts as wide as their minutes, filled by the clock. The one on the screen is underlined. */
function StepBar({ view, seconds, notes, onPick }: { view: number; seconds: number; notes: string[]; onPick: (step: number) => void }) {
  return (
    <ol className="mt-3 flex gap-1" aria-label="Steps">
      {STEPS.map((step, index) => {
        const start = stepEnd(index) - step.minutes * 60;
        const filled = Math.min(1, Math.max(0, (seconds - start) / (step.minutes * 60)));
        return (
          <li key={step.name} className="min-w-10 basis-0" style={{ flexGrow: step.minutes }}>
            <button
              type="button"
              onClick={() => onPick(index)}
              aria-current={view === index ? 'step' : undefined}
              aria-label={`Step ${index + 1}: ${step.name}, ${step.minutes} minutes${notes[index].trim() ? ', has notes' : ''}`}
              className="group block w-full py-1 text-left"
            >
              <span className="block h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <span className="block h-full bg-brand-500" style={{ width: `${filled * 100}%` }} />
              </span>
              <span
                className={`mt-1.5 block truncate text-center text-sm sm:text-left ${
                  view === index ? 'font-extrabold text-slate-900 dark:text-white' : 'font-semibold text-slate-500 group-hover:text-slate-900 dark:text-slate-400 dark:group-hover:text-white'
                }`}
              >
                {index + 1}
                <span className="hidden md:inline">. {step.name}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** The reader thinks of a question first, then taps the closest one to hear the answer. */
function Interviewer({ round, failed, asked }: { round: Round | null; failed: boolean; asked: number[] }) {
  return (
    <div className="mt-4">
      <p className={`leading-relaxed ${muted}`}>Think of your own questions first. Then tap the ones you would ask, and the interviewer answers.</p>
      {!round && <p className={`mt-3 ${muted}`}>{failed ? 'The interviewer’s answers could not load. Trying again…' : 'Loading…'}</p>}
      <ul className="mt-3 space-y-2">
        {round?.asks.map((ask, index) => {
          const open = asked.includes(index);
          return (
            <li key={ask.question}>
              <button
                type="button"
                disabled={open}
                aria-expanded={open}
                onClick={() => updateRound((current) => ({ asked: [...current.asked, index] }))}
                className={`w-full rounded-xl border px-4 py-2.5 text-left leading-snug transition-colors ${
                  open
                    ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40'
                    : 'border-slate-300 bg-white hover:border-brand-400 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-brand-500'
                }`}
              >
                <span className="block font-semibold text-slate-900 dark:text-white">
                  <InlineCode text={ask.question} />
                </span>
                {open && (
                  <span className="mt-1 block text-emerald-900 dark:text-emerald-100">
                    <InlineCode text={ask.answer} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---- Scoring ----------------------------------------------------------------------------------

function RoundScore({ platform, refInfo, active, round, failed }: { platform: Platform; refInfo: TopicRef; active: ActiveRound; round: Round | null; failed: boolean }) {
  const ticks = useMemo(() => new Set(active.ticks), [active.ticks]);
  if (!round) {
    return (
      <div className="mx-auto max-w-3xl px-4 pb-24 pt-10 sm:px-8 sm:pt-16">
        <h1 className={`text-3xl ${heading}`}>Score your answer</h1>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-300">{failed ? 'The sample answer could not load. Your notes are saved, and this page keeps trying.' : 'Loading the sample answer…'}</p>
      </div>
    );
  }
  const has = (index: number) => ticks.has(round.checks[index].text);
  const got = countChecks(round.checks, has);
  const of = countChecks(round.checks);
  const toggle = (text: string) => updateRound((current) => ({ ticks: current.ticks.includes(text) ? current.ticks.filter((item) => item !== text) : [...current.ticks, text] }));
  const save = () => {
    saveRound(refInfo.topic.id, { at: Date.now(), minutes: Math.round(active.used / 60_000), got, of, notes: active.notes });
    // What was missed is worth more on the next screen than in storage, so it travels in memory only.
    missed = { topic: refInfo.topic.id, checks: round.checks.filter((_, index) => !has(index)) };
    navigate(`${roundPath(refInfo)}&done=1`, { replace: true });
  };

  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 sm:px-8 sm:pt-12">
      <p className={`text-sm font-bold ${muted}`}>
        {refInfo.topic.title}, {Math.max(1, Math.round(active.used / 60_000))} of {ROUND_MINUTES} min
      </p>
      <h1 className={`mt-2 text-3xl sm:text-4xl ${heading}`}>Score your answer</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        Tick what you wrote or said out loud. Be strict: an interviewer only counts what they heard.
      </p>

      {STEPS.map((step, index) => (
        <section key={step.name} className="mt-10 border-t border-slate-200 pt-8 dark:border-slate-800">
          <h2 className={`text-2xl ${heading}`}>
            {index + 1}. {step.name}
          </h2>
          <h3 className={`mt-4 text-sm font-bold ${muted}`}>Your notes</h3>
          {active.notes[index].trim() ? (
            <p className="mt-1 whitespace-pre-wrap break-words rounded-2xl bg-slate-100 px-4 py-3 leading-relaxed text-slate-900 dark:bg-slate-900 dark:text-slate-100">{active.notes[index].trim()}</p>
          ) : (
            <p className={`mt-1 ${muted}`}>Nothing typed for this step.</p>
          )}
          <h3 className={`mt-5 text-sm font-bold ${muted}`}>Did your answer have this?</h3>
          <ul className="card mt-2 divide-y divide-slate-100 dark:divide-slate-800">
            {round.checks.map((check, at) => check.step === index && <CheckRow key={check.text} check={check} on={has(at)} onToggle={() => toggle(check.text)} />)}
          </ul>
          <details className="mt-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <summary className="cursor-pointer px-4 py-3 font-bold text-brand-700 dark:text-brand-300 sm:px-5">Show the sample answer</summary>
            <div className="article prose prose-slate border-t border-slate-200 px-4 py-4 dark:border-slate-800 dark:prose-invert sm:px-5">
              <Suspense fallback={null}>
                <Markdown source={round.samples[index]} />
              </Suspense>
            </div>
          </details>
        </section>
      ))}

      <div className="sticky bottom-0 -mx-4 mt-12 flex items-center gap-4 border-t border-slate-200 bg-paper/95 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur dark:border-slate-800 dark:bg-paper-dark/95 sm:-mx-8 sm:px-8">
        <p className="min-w-0 flex-1 text-sm font-semibold leading-snug text-slate-700 dark:text-slate-300" aria-live="polite">
          {LEVELS.map(({ id, name }) => (
            <span key={id} className="mr-3 inline-block whitespace-nowrap">
              {name} <span className="font-extrabold tabular-nums text-slate-900 dark:text-white">{got[id]}/{of[id]}</span>
            </span>
          ))}
        </p>
        <button type="button" className={`${primaryButton} shrink-0`} onClick={save}>
          See the result
        </button>
      </div>
      <button
        type="button"
        className={`${quietButton} mb-6 mt-2 -ml-4`}
        onClick={() => {
          if (window.confirm('Drop this round without a score? Its notes are deleted.')) {
            dropRound();
            navigate(`/${platform.id}/round`);
          }
        }}
      >
        Drop this round
      </button>
    </div>
  );
}

function CheckRow({ check, on, onToggle }: { check: RoundCheck; on: boolean; onToggle: () => void }) {
  return (
    <li>
      <button type="button" role="checkbox" aria-checked={on} onClick={onToggle} className="flex w-full items-start gap-3 px-4 py-3.5 text-left sm:px-5">
        <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${on ? 'bg-emerald-600 text-white' : 'border-2 border-slate-400 dark:border-slate-500'}`}>
          {on && <CheckIcon width={14} height={14} strokeWidth={3.5} />}
        </span>
        <span className="min-w-0 flex-1 leading-snug text-slate-800 dark:text-slate-200">
          <InlineCode text={check.text} />
        </span>
        <span className={`chip shrink-0 ${LEVEL_CHIP[check.level]}`}>{levelName(check.level)}</span>
      </button>
    </li>
  );
}

let missed: { topic: string; checks: RoundCheck[] } | null = null;

const VERDICT: Record<RoundLevel, string> = {
  mid: 'The normal case works. What separates a senior answer is naming what goes wrong before you are asked.',
  senior: 'You brought up what goes wrong and named the price of your choices. Staff answers also see other teams, old versions and the next two years.',
  staff: 'You saw past this one design. Try another case, or do this one again in 35 minutes.',
};

function RoundSummary({ platform, refInfo }: { platform: Platform; refInfo: TopicRef }) {
  const results = useRounds()[refInfo.topic.id];
  const plan = usePlan();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // Never return this: newer Chrome versions answer with a promise, and React would call it as the cleanup.
    window.scrollTo({ top: 0 });
  }, []);
  const result = results?.[0];
  const before = results?.[1];
  if (!result) return <RoundReady platform={platform} refInfo={refInfo} other={getActiveRound()} />;

  const level = levelOf(result.got, result.of);
  const open = missed?.topic === refInfo.topic.id ? missed.checks : [];
  // The gaps that hold the answer back come first: the lowest level that is not complete.
  const next = LEVELS.map(({ id, name }) => ({ id, name, checks: open.filter((check) => check.level === id) })).filter((item) => item.checks.length);
  const inPlan = plan?.days.some((day) => day.items.some((item) => item.kind === 'case' && item.topic === refInfo.topic.id));
  const earlier = before ? levelName(levelOf(before.got, before.of)) : undefined;

  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      <p className={`text-sm font-bold ${muted}`}>{refInfo.topic.title}, timed round</p>
      <h1 ref={title} tabIndex={-1} className={`mt-2 text-4xl !outline-none !ring-0 ${heading}`}>
        {level ? `This reads as a ${levelName(level)!.toLowerCase()} answer` : 'Not there yet, and now you know why'}
      </h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        {level ? VERDICT[level] : 'The basics below were missing. Read the case once, then try the round again in a few days.'}
      </p>
      {before && <p className={`mt-3 ${muted}`}>Last time{earlier ? ` it read as ${earlier.toLowerCase()}` : ' it wasn’t there yet'}, {relativeDayInline(dayOf(before.at))}.</p>}

      <dl className="mt-8 space-y-4">
        {LEVELS.map(({ id, name }) => (
          <div key={id}>
            <div className="flex justify-between gap-4 font-bold text-slate-900 dark:text-white">
              <dt>{name}</dt>
              <dd className="tabular-nums">
                {result.got[id]} of {result.of[id]}
              </dd>
            </div>
            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
              <div className="h-full rounded-full bg-brand-500" style={{ width: `${(result.got[id] / Math.max(1, result.of[id])) * 100}%` }} />
            </div>
          </div>
        ))}
      </dl>
      <p className={`mt-3 text-sm ${muted}`}>By your own ticks, so it is as honest as you were.</p>

      {next.length > 0 && (
        <section className="mt-10">
          <h2 className={`text-xl ${heading}`}>What to add next time</h2>
          {next.map((item) => (
            <div key={item.id} className="mt-4">
              <h3 className={`text-sm font-bold ${muted}`}>{item.name}</h3>
              <ul className="mt-1.5 space-y-2">
                {item.checks.map((check) => (
                  <li key={check.text} className="leading-relaxed text-slate-800 dark:text-slate-200">
                    <span className="font-bold text-slate-900 dark:text-white">{STEPS[check.step].name}:</span> <InlineCode text={check.text} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <Link to={`/${refInfo.topic.id}?view=full`} className={primaryButton}>
          Read the whole case
        </Link>
        <Link to={inPlan ? '/plan' : `/${platform.id}/round`} className={secondaryButton}>
          {inPlan ? 'Back to the plan' : 'Choose another case'}
        </Link>
        <Link to={roundPath(refInfo)} className={quietButton}>
          Do this one again
        </Link>
      </div>
      {result.notes.some((note) => note.trim()) && (
        <details className="mt-8 rounded-2xl border border-slate-200 dark:border-slate-800">
          <summary className="cursor-pointer px-5 py-3 font-bold text-brand-700 dark:text-brand-300">Your notes from this round</summary>
          <div className="space-y-4 border-t border-slate-200 px-5 py-4 dark:border-slate-800">
            {STEPS.map(
              (step, index) =>
                result.notes[index]?.trim() && (
                  <div key={step.name}>
                    <h3 className="font-bold text-slate-900 dark:text-white">{step.name}</h3>
                    <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed text-slate-700 dark:text-slate-300">{result.notes[index].trim()}</p>
                  </div>
                ),
            )}
          </div>
        </details>
      )}
    </div>
  );
}
