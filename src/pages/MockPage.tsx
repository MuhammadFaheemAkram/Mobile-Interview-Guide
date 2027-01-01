import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { findTopic, platformGroups, platformStats, roundTracks } from '../content';
import type { CodeQuestion } from '../content/quiz';
import type { Platform } from '../content/types';
import { Checklist, RATE_TONES } from '../components/Checklist';
import { CodeLines } from '../components/CodeLines';
import { CheckIcon, ChevronLeft, ChevronRight, ClockIcon, MicIcon } from '../components/Icons';
import { isRight, OptionText, QuestionView, type Pick as QuickPick } from '../components/QuickRound';
import { ReadinessRing } from '../components/Readiness';
import { VoicePlayer } from '../components/VoicePlayer';
import { Choice, InlineCode, primaryButton, ProgressBar, quietButton, secondaryButton } from '../components/ui';
import { dayOf, plural, relativeDayInline } from '../lib/day';
import { loadAnswer, shuffle } from '../lib/drill';
import { usePageMeta } from '../lib/meta';
import { answerValue, MOCK_LENGTHS, partAt, partEnd, partName, PARTS, pickMock, scoreMock, shapeOf, STORY_POINTS, wasAsked, whatToRead, type MockLength } from '../lib/mock';
import { loadCode, loadPoints } from '../lib/quick';
import { Link, navigate, useRoute } from '../lib/router';
import { rateChecklist } from '../lib/score';
import { useScreenOn } from '../lib/screen';
import { dropMock, getMock, recordAnswer, recordQuick, roundTime, saveMock, startMock, updateMock, updateMockItem, useMock, useMocks, type DrillResult, type Mock, type MockItem } from '../lib/storage';
import { useFollowedTracks } from '../lib/today';
import { beginAnswer, canRecord, clearVoices, closeMic, endAnswer, loadVoices, openMic, pauseAnswer, takesOf, useMic, useVoices, voiceKey, watchLevel } from '../lib/voice';
import { Markdown } from '../markdown/lazy';
import { pageText } from '../site';

/** After this long without a sign of life, the reader decides whether the time counts. */
const AWAY = 60_000;
/** Less time than this, in ms, is enough to read a question and not to answer it. */
const UNASKED = 5_000;
/** A main answer longer than this, in ms, leaves an interviewer no room to ask. */
const LONG = 180_000;

const heading = 'font-semibold tracking-tight text-slate-900 dark:text-slate-100';
const muted = 'text-slate-600 dark:text-slate-400';
const small = `font-sans text-sm font-semibold ${muted}`;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const mockPath = (track: string) => `/${track}/mock`;

/** How many pages of the interview are open. The microphone is let go a moment after the last one closes. */
let open = 0;

export function MockPage({ platform }: { platform?: Platform }) {
  const text = platform ? pageText.mockOf(platform.name) : pageText.mock;
  usePageMeta(platform ? mockPath(platform.id) : '/mock', text.title, text.description);
  const mock = useMock();
  const { search } = useRoute();
  useEffect(() => {
    open += 1;
    return () => {
      open -= 1;
      window.setTimeout(() => open === 0 && closeMic(), 300);
    };
  }, []);
  if (platform && mock?.track === platform.id) {
    if (mock.phase === 'talk') return <MockRun key={mock.id} platform={platform} mock={mock} />;
    if (mock.phase === 'check') return <MockCheck key={mock.id} platform={platform} mock={mock} />;
    if (new URLSearchParams(search).has('done')) return <MockSheet key={mock.id} platform={platform} mock={mock} />;
  }
  return <MockSetup key={platform?.id} platform={platform} mock={mock} />;
}

function Breadcrumb({ to, children }: { to: string; children: string }) {
  return (
    <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
      <Link to={to} className="tap inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100">
        <ChevronLeft width={14} height={14} /> {children}
      </Link>
    </nav>
  );
}

/** Points of a strong answer by question. Undefined while they load, empty when they can't. */
function usePoints(track: string): ((item: MockItem) => string[]) | undefined {
  const [points, setPoints] = useState<Record<string, string[]>>();
  useEffect(() => {
    let cancelled = false;
    loadPoints(track).then(
      (list) => !cancelled && setPoints(list),
      () => !cancelled && setPoints({}),
    );
    return () => {
      cancelled = true;
    };
  }, [track]);
  return useMemo(() => points && ((item: MockItem) => (item.kind === 'code' ? [] : (points[item.id] ?? (item.kind === 'story' ? STORY_POINTS : [])))), [points]);
}

function useCodeQuestion(track: string, item: MockItem): { question?: CodeQuestion; failed: boolean } {
  const [state, setState] = useState<{ question?: CodeQuestion; failed: boolean }>({ failed: false });
  const id = item.kind === 'code' ? item.id : undefined;
  useEffect(() => {
    let cancelled = false;
    if (id) {
      loadCode(track).then(
        (list) => {
          const question = list.find((other) => other.id === id);
          if (!cancelled) setState({ question, failed: !question });
        },
        () => !cancelled && setState({ failed: true }),
      );
    }
    return () => {
      cancelled = true;
    };
  }, [track, id]);
  return state;
}

// ---- Before it starts -------------------------------------------------------------------------

function MockSetup({ platform, mock }: { platform?: Platform; mock: Mock | null }) {
  const followed = useFollowedTracks();
  const mocks = useMocks();
  const mic = useMic();
  const [track, setTrack] = useState(platform?.id ?? followed[0]?.id);
  const [length, setLength] = useState<MockLength>(20);
  const [state, setState] = useState<'open' | 'picking' | 'failed'>('open');
  const chosen = platform ?? platformGroups.flatMap((group) => group.platforms).find(({ id }) => id === track);
  const running = mock && mock.phase !== 'done' ? platformGroups.flatMap((group) => group.platforms).find(({ id }) => id === mock.track) : undefined;
  const last = chosen ? mocks[chosen.id]?.[0] : undefined;
  const shape = shapeOf(length);
  const parts: [name: string, minutes: number, text: string][] = [
    ['Warm-up', shape.warm, 'A question most people in the job can answer.'],
    [plural(shape.main, 'big question'), shape.main * shape.each, 'From different corners of the track, each with follow-ups.'],
    ['Code', shape.code, 'Say what a short piece of code does, or find its bug.'],
    ['Your story', shape.story, 'Something you did yourself, as in a behavioural round.'],
  ];

  const start = async () => {
    if (!chosen) return;
    setState('picking');
    try {
      const items = await pickMock(chosen, length);
      if (!items.length) throw new Error('No questions');
      await clearVoices();
      startMock(Date.now(), chosen.id, length, items);
      navigate(mockPath(chosen.id));
      window.scrollTo({ top: 0 });
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <Breadcrumb to={platform ? `/${platform.id}` : '/'}>{platform ? platform.name : 'Home'}</Breadcrumb>
      <h1 className={`mt-3 text-[2rem] leading-tight sm:text-[2.625rem] ${heading}`}>{platform ? `${platform.name} mock interview` : 'Mock interview'}</h1>
      <p className="mt-3 lede">Answer out loud, against the clock, and see no answers until the end. Then you check yourself and get a score, with what to read next.</p>

      {running && (
        <p className="mt-6 rounded-xl bg-amber-50 px-4 py-3 leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          You have an interview open in {running.name}.{' '}
          <Link to={mockPath(running.id)} className="font-semibold underline underline-offset-4">
            Go on with it
          </Link>
          , or start here and lose it.
        </p>
      )}

      {!platform && (
        <fieldset className="mt-8">
          <legend className={`mb-2.5 text-lg ${heading}`}>Which track?</legend>
          <div className="flex flex-wrap gap-2">
            {platformGroups
              .flatMap((group) => group.platforms)
              .filter((item) => platformStats(item).topics > 0)
              .map((item) => (
                <Choice key={item.id} active={track === item.id} onClick={() => setTrack(item.id)}>
                  {item.name}
                </Choice>
              ))}
          </div>
        </fieldset>
      )}

      <fieldset className="mt-8">
        <legend className={`mb-2.5 text-lg ${heading}`}>How long?</legend>
        <div className="flex flex-wrap gap-2">
          {MOCK_LENGTHS.map((minutes) => (
            <Choice key={minutes} active={length === minutes} onClick={() => setLength(minutes)}>
              {minutes} minutes
            </Choice>
          ))}
        </div>
      </fieldset>
      <ol className="card mt-4 divide-y divide-slate-100 dark:divide-slate-800">
        {parts.map(([name, minutes, note]) => (
          <li key={name} className="flex items-baseline gap-4 px-4 py-3 sm:px-5">
            <span className="min-w-0 flex-1">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{name}</span>
              <span className={`mt-0.5 block text-sm leading-relaxed ${muted}`}>{note}</span>
            </span>
            <span className="shrink-0 text-sm tabular-nums text-slate-500 dark:text-slate-400">{minutes} min</span>
          </li>
        ))}
      </ol>

      <VoiceChoice />

      <button type="button" className={`${primaryButton} mt-8 w-full text-lg sm:w-auto sm:px-10`} onClick={start} disabled={!chosen || state === 'picking' || mic === 'asking'}>
        {state === 'picking' ? 'Picking your questions…' : 'Start the interview'}
      </button>
      {state === 'failed' && (
        <p role="alert" className="mt-3 font-semibold text-rose-800 dark:text-rose-300">
          The questions could not load. Check your connection and try again.
        </p>
      )}
      {!chosen && <p className={`mt-3 text-sm ${muted}`}>Pick a track first.</p>}
      <p className={`mt-4 text-sm leading-relaxed ${muted}`}>You can pause, and a reload keeps your place and your notes.</p>

      {last && chosen && (
        <p className="mt-6 border-t border-slate-200 pt-5 leading-relaxed text-slate-700 dark:border-slate-800 dark:text-slate-300">
          Your last one in {chosen.name}: {last.score} of 100, {relativeDayInline(dayOf(last.at))}.{' '}
          {mock?.phase === 'done' && mock.track === chosen.id && (
            <Link to={`${mockPath(chosen.id)}?done=1`} className="text-link">
              See the score sheet
            </Link>
          )}
        </p>
      )}
      {chosen && roundTracks.includes(chosen) && (
        <p className={`mt-4 leading-relaxed ${muted}`}>
          This one asks many short questions. For a single design case in 45 minutes, take the{' '}
          <Link to={`/${chosen.id}/round`} className="text-link">
            timed design round
          </Link>
          .
        </p>
      )}
    </div>
  );
}

const MIC_TEXT: Partial<Record<ReturnType<typeof useMic>, string>> = {
  asking: 'Your browser is asking for the microphone.',
  refused: 'The browser blocked the microphone. The interview works the same without it.',
  missing: 'No microphone found. The interview works the same without it.',
  lost: 'The microphone could not start. The interview works the same without it.',
};

/** Recording is an offer. Nothing asks for the microphone until the reader switches it on. */
function VoiceChoice() {
  const mic = useMic();
  if (!canRecord()) return <p className={`mt-8 leading-relaxed ${muted}`}>This browser can't record. Answer out loud anyway, and note a few words if you like.</p>;
  const on = mic === 'on' || mic === 'asking';
  return (
    <div className="mt-8">
      <button type="button" role="switch" aria-checked={on} aria-describedby="voice-note" onClick={() => (on ? closeMic() : void openMic())} className="flex min-h-14 w-full items-center gap-4 text-left">
        <span className="min-w-0 flex-1">
          <span className={`block text-lg ${heading}`}>Record my answers</span>
          <span id="voice-note" className={`mt-0.5 block leading-relaxed ${muted}`}>
            Optional. Hear yourself at the end, next to the points of a strong answer. It stays on this device, nothing is uploaded, and the next interview replaces it.
          </span>
        </span>
        <span className={`relative h-8 w-14 shrink-0 rounded-full border-2 transition-colors ${on ? 'border-brand-700 bg-brand-700 dark:border-brand-500 dark:bg-brand-600' : 'border-slate-400 bg-transparent dark:border-slate-500'}`} aria-hidden="true">
          <span className={`absolute top-1 h-5 w-5 rounded-full transition-[left] ${on ? 'left-[1.75rem] bg-white' : 'left-1 bg-slate-500 dark:bg-slate-400'}`} />
        </span>
      </button>
      <div aria-live="polite">{MIC_TEXT[mic] && <p className="mt-2 rounded-xl bg-slate-100 px-4 py-3 leading-relaxed text-slate-800 dark:bg-slate-900 dark:text-slate-200">{MIC_TEXT[mic]}</p>}</div>
      {mic === 'on' && (
        <div className="mt-3 flex items-center gap-3">
          <Level className="h-2 flex-1" />
          <p className={`shrink-0 text-sm ${muted}`}>Say something: the bar moves.</p>
        </div>
      )}
    </div>
  );
}

/** Moves with the voice, so the reader sees that they are heard. */
function Level({ className }: { className: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      watchLevel((level) => {
        if (bar.current) bar.current.style.transform = `scaleX(${level.toFixed(3)})`;
      }),
    [],
  );
  return (
    <span className={`block overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800 ${className}`} aria-hidden="true">
      <span ref={bar} className="block h-full origin-left bg-emerald-600 dark:bg-emerald-500" style={{ transform: 'scaleX(0)' }} />
    </span>
  );
}

// ---- Talking ----------------------------------------------------------------------------------

function MockRun({ platform, mock }: { platform: Platform; mock: Mock }) {
  // Decided once, when the page opens: was the reader away while the clock ran?
  const [away, setAway] = useState(() => (mock.since !== null ? Math.max(0, Date.now() - mock.seen) : 0));
  useEffect(() => void loadVoices(mock.id), [mock.id]);
  if (away <= AWAY) return <MockTalk platform={platform} mock={mock} />;
  const before = roundTime(mock, mock.seen);
  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-10 sm:px-8 sm:pt-16">
      <h1 className={`text-3xl ${heading}`}>Your interview is still here</h1>
      <p className="mt-3 lede">
        {platform.name}, {clock(before / 1000)} of {mock.length}:00. The time you were away doesn't count.
      </p>
      <button
        type="button"
        className={`${primaryButton} mt-6 w-full sm:w-auto`}
        onClick={() => {
          const now = Date.now();
          updateMock({ used: before, since: now, seen: now });
          setAway(0);
        }}
      >
        Go on from {clock(before / 1000)}
      </button>
      <div>
        <button type="button" className={`${quietButton} mt-3 -ml-4`} onClick={leave}>
          Drop this interview
        </button>
      </div>
    </div>
  );
}

function leave() {
  dropMock();
  void clearVoices();
  window.scrollTo({ top: 0 });
}

const FOLLOW_HINT = "Stay short. If you don't know, say so, and say how you would find out.";

function hintOf(item: MockItem, part: number, code?: CodeQuestion): string {
  if (part > 0) return FOLLOW_HINT;
  if (item.kind === 'warm') return 'Two or three calm sentences are a good start.';
  if (item.kind === 'story') return 'One real story. Say what you did yourself, and how it ended.';
  if (item.kind === 'code') return code?.kind === 'bug' ? 'Think out loud, then tap the line with the bug.' : 'Go through it out loud, then pick your answer.';
  return 'Give the short answer first, then explain it. Follow-ups come next.';
}

function nextLabel(items: MockItem[], at: number, part: number): string {
  if (part < items[at].next.length) return 'Next: a follow-up';
  const next = items[at + 1];
  if (!next) return 'Finish and check';
  return next.kind === 'code' ? 'Next: code' : next.kind === 'story' ? 'Next: your story' : 'Next question';
}

function MockTalk({ platform, mock }: { platform: Platform; mock: Mock }) {
  const [, tick] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const mic = useMic();
  const { items, at, part } = mock;
  const item = items[at];
  const total = mock.length * 60;
  const running = mock.since !== null;
  const seconds = Math.floor(roundTime(mock) / 1000);
  const over = seconds >= total;
  const due = partAt(items, seconds);
  const left = partEnd(items, at) - seconds;
  const { question, failed } = useCodeQuestion(platform.id, item);
  const last = at === items.length - 1 && part === item.next.length;
  const key = voiceKey(mock.id, at, part);
  useScreenOn(running);

  useEffect(() => {
    if (mic !== 'on') return;
    if (running) beginAnswer(key);
    pauseAnswer(!running);
  }, [mic, key, running]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - (getMock()?.seen ?? now) > 5000) updateMock({ seen: now });
      tick((count) => count + 1);
    }, 500);
    return () => window.clearInterval(timer);
  }, [running]);

  // A phone can stop this page without warning, so note the time when it goes out of sight.
  useEffect(() => {
    const onHide = () => updateMock({ seen: Date.now() });
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  const pause = () => {
    const now = Date.now();
    updateMock((current) => (current.since === null ? { since: now, seen: now } : { used: roundTime(current, now), since: null, seen: now }));
  };

  /** Notes the time of this part, then goes to the next one or ends the talk. */
  const go = (stop: boolean) => {
    const now = Date.now();
    const used = roundTime(mock, now);
    const timed = items.map((other, index) => (index === at ? { ...other, spent: other.spent.map((ms, place) => (place === part ? ms + used - mock.mark : ms)) } : other));
    if (stop || last) {
      // Whoever stops right after a new question came up was never really asked it.
      const fresh = used - mock.mark < UNASKED && !(part === 0 && (item.notes.trim() || item.pick !== undefined)) && at + part > 0;
      const end = !fresh ? { at, part } : part > 0 ? { at, part: part - 1 } : { at: at - 1, part: items[at - 1].next.length };
      void endAnswer();
      closeMic();
      updateMock({ items: timed, ...end, phase: 'check', used, since: null, seen: now, view: 0 });
    } else {
      const next = part < item.next.length ? { at, part: part + 1 } : { at: at + 1, part: 0 };
      // Going on is also a way out of the pause.
      updateMock({ items: timed, ...next, mark: used, seen: now, used, since: now });
      window.setTimeout(() => title.current?.focus({ preventScroll: true }), 0);
    }
    window.scrollTo({ top: 0 });
  };

  const place = !running ? 'Paused' : over ? 'Time is up. Finish your sentence, then check it.' : at > due ? 'You are ahead of the clock.' : left > 0 ? `${clock(left)} left for this question` : 'Time to go on to the next question.';
  const late = over || (running && left <= 0);
  const text = part > 0 ? item.next[part - 1].text : item.text;

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--header-h))] max-w-3xl flex-col px-4 pt-4 sm:px-8 sm:pt-6">
      <div className="flex items-center gap-4">
        <p className={`text-3xl tabular-nums ${heading} ${running ? '' : 'opacity-60'}`} role="timer" aria-label="Time used">
          {clock(seconds)}
        </p>
        <p className={`min-w-0 flex-1 text-sm font-semibold leading-snug ${late ? 'text-amber-800 dark:text-amber-300' : muted}`} aria-live="polite">
          {running && !over && at <= due && left > 0 ? <span aria-hidden="true">{place}</span> : place}
        </p>
        <button type="button" className={`${quietButton} -mr-2 shrink-0 sm:mr-0`} onClick={pause}>
          <ClockIcon width={16} height={16} className="mr-1.5" /> {running ? 'Pause' : 'Go on'}
        </button>
      </div>
      <PartBar mock={mock} seconds={seconds} />

      <div className="flex-1 pb-8 pt-7 sm:pt-10">
        <p className={small}>{part > 0 ? `Follow-up ${part} of ${item.next.length}` : partName(items, at)}</p>
        <h1 ref={title} tabIndex={-1} className={`mt-2 break-words text-2xl leading-snug !outline-none !ring-0 sm:text-3xl sm:leading-snug ${heading}`}>
          <InlineCode text={text} />
        </h1>
        {part > 0 && (
          <p className={`mt-3 leading-relaxed ${muted}`}>
            You were asked: <InlineCode text={item.text} />
          </p>
        )}
        <p className={`mt-3 leading-relaxed ${muted}`}>{hintOf(item, part, question)}</p>

        {item.kind === 'code' && (failed ? <p className={`mt-5 ${muted}`}>The code could not load. Go on to the next question.</p> : question ? <CodePick key={item.id} question={question} item={item} index={at} /> : <p className={`mt-5 ${muted}`}>Loading…</p>)}

        <Recording />

        <label htmlFor="mock-notes" className="mt-6 block font-semibold text-slate-900 dark:text-slate-100">
          Notes, if you want them
        </label>
        <textarea
          id="mock-notes"
          key={at}
          value={item.notes}
          onChange={(event) => updateMockItem(at, { notes: event.target.value })}
          placeholder="A few words, so you remember what you said."
          className="mt-2 min-h-24 w-full resize-y rounded-2xl border border-slate-300 bg-panel p-4 text-base leading-relaxed text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
        />
      </div>

      <div className="sticky bottom-0 -mx-4 flex gap-3 border-t border-slate-200 bg-paper px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 dark:border-slate-800 dark:bg-paper-dark sm:-mx-8 sm:px-8">
        {over ? (
          <button type="button" className={`${primaryButton} w-full`} onClick={() => go(true)}>
            Check my answers
          </button>
        ) : (
          <>
            <button type="button" className={`${primaryButton} flex-1`} onClick={() => go(false)}>
              {nextLabel(items, at, part)}
            </button>
            {!last && (
              <button type="button" className={`${quietButton} min-h-12`} onClick={() => window.confirm('Stop here and check what you said so far?') && go(true)}>
                Stop
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** One piece for each question, as wide as its minutes, filled by the clock. The questions behind the reader are marked, whatever the clock says. */
function PartBar({ mock, seconds }: { mock: Mock; seconds: number }) {
  const { items, at } = mock;
  return (
    <ol className="mt-3 flex gap-1" aria-label="Parts of the interview">
      {items.map((item, index) => {
        const start = partEnd(items, index) - item.minutes * 60;
        const filled = index < at ? 1 : Math.min(1, Math.max(0, (seconds - start) / (item.minutes * 60)));
        return (
          <li key={index} className="basis-0" style={{ flexGrow: item.minutes }} aria-current={index === at ? 'step' : undefined}>
            <span className="sr-only">
              {partName(items, index)}, {item.minutes} minutes{index < at ? ', done' : ''}
            </span>
            <span className="block h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
              <span className="block h-full bg-brand-500" style={{ width: `${filled * 100}%` }} />
            </span>
            <span className={`mt-1.5 block h-1 rounded-full ${index === at ? 'bg-slate-900 dark:bg-slate-100' : ''}`} aria-hidden="true" />
          </li>
        );
      })}
    </ol>
  );
}

/** Whether the voice is being kept, and the way to switch that, during the interview. */
function Recording() {
  const mic = useMic();
  if (!canRecord() || mic === 'missing') return null;
  if (mic === 'on') {
    return (
      <div className="mt-6 flex items-center gap-3">
        <MicIcon width={20} height={20} className="shrink-0 text-emerald-700 dark:text-emerald-400" />
        <span className="shrink-0 font-semibold text-slate-900 dark:text-slate-100">Recording</span>
        <Level className="h-2 min-w-8 flex-1" />
        <button type="button" className={`${quietButton} -mr-2 shrink-0`} onClick={closeMic}>
          Turn off
        </button>
      </div>
    );
  }
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1">
      <button type="button" className={`${quietButton} -ml-4`} onClick={() => void openMic()} disabled={mic === 'asking'}>
        <MicIcon width={18} height={18} className="mr-1.5" /> {mic === 'asking' ? 'Asking your browser…' : 'Record my answers'}
      </button>
      {(mic === 'refused' || mic === 'lost') && (
        <p role="status" className={`text-sm ${muted}`}>
          {mic === 'refused' ? 'The browser blocked the microphone. Go on without it.' : 'Recording stopped. Go on without it, or try again.'}
        </p>
      )}
    </div>
  );
}

/** The code question while the interview runs: the reader picks, changes their mind, and learns nothing yet. */
function CodePick({ question, item, index }: { question: CodeQuestion; item: MockItem; index: number }) {
  const options = useMemo(() => (question.kind === 'print' ? shuffle([question.right, ...question.wrong]) : []), [question]);
  const choose = (pick: QuickPick) => {
    if (pick === 'pass') return;
    updateMockItem(index, { pick: 'line' in pick ? pick.line : pick.option.text, right: isRight(question, pick) });
  };
  return (
    <div className="mt-5">
      <CodeLines
        code={question.code}
        language={question.language}
        picker={question.kind === 'bug' ? { selected: typeof item.pick === 'number' ? item.pick : null, onSelect: (line) => choose({ line }), bug: null } : undefined}
      />
      {question.kind === 'print' && (
        <ul className="mt-5 space-y-2.5">
          {options.map((option) => {
            const on = item.pick === option.text;
            return (
              <li key={option.text}>
                <button type="button" aria-pressed={on} onClick={() => choose({ option })} className={`quiz-option quiz-option--open ${on ? 'quiz-option--chosen' : ''}`}>
                  <span className="quiz-option__mark" aria-hidden="true">
                    {on && <CheckIcon width={16} height={16} strokeWidth={3.5} />}
                  </span>
                  <span className="min-w-0 flex-1 self-center">
                    <OptionText text={option.text} output />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---- Checking ---------------------------------------------------------------------------------

function Takes({ mock, index, part = 0, label }: { mock: Mock; index: number; part?: number; label: string }) {
  const takes = takesOf(useVoices(), voiceKey(mock.id, index, part));
  if (!takes.length) return null;
  return (
    <div className="space-y-2">
      {takes.map((voice, take) => (
        <VoicePlayer key={voice.url} voice={voice} label={takes.length > 1 ? `${label}, part ${take + 1}` : label} />
      ))}
    </div>
  );
}

/** The guide's own answer, fetched when the reader opens it. */
function FullAnswer({ id, topic, number, summary }: { id: string; topic: string; number?: number; summary: string }) {
  const [answer, setAnswer] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const ref = findTopic(topic);
  const load = () => {
    if (answer !== null) return;
    setFailed(false);
    Promise.all([loadAnswer({ id, topic }), Markdown.preload()]).then(
      ([text]) => setAnswer(text),
      () => setFailed(true),
    );
  };
  return (
    <details className="rounded-2xl border border-slate-200 dark:border-slate-800" onToggle={(event) => event.currentTarget.open && load()}>
      <summary className="cursor-pointer px-4 py-3 font-semibold text-brand-700 dark:text-brand-300 sm:px-5">{summary}</summary>
      <div className="border-t border-slate-200 px-4 py-4 dark:border-slate-800 sm:px-5">
        {failed && <p>This answer could not load. Close it and open it again when you are connected.</p>}
        {!failed && answer === null && <p role="status">Loading the answer…</p>}
        {answer !== null && (
          <div className="article prose prose-slate dark:prose-invert">
            <Suspense fallback={null}>
              <Markdown source={answer} />
            </Suspense>
          </div>
        )}
        {ref && (
          <Link to={`/${topic}${number ? `#q${number}` : ''}`} className="mt-3 inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
            Read it in {ref.topic.title} <ChevronRight width={16} height={16} className="shrink-0" />
          </Link>
        )}
      </div>
    </details>
  );
}

const RATES: [DrillResult, string][] = [
  ['missed', 'Missed'],
  ['almost', 'Almost'],
  ['got', 'Got it'],
];
const rateName = (rate: DrillResult) => RATES.find(([id]) => id === rate)![1];

function Rate({ value, onChange, label }: { value: DrillResult | null; onChange: (value: DrillResult) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-3 gap-2">
      {RATES.map(([id, name]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={`flex min-h-12 items-center justify-center gap-1.5 rounded-xl border px-2 font-semibold transition-colors ${
            value === id ? `border-transparent ${RATE_TONES[id]}` : 'border-slate-300 bg-panel text-slate-700 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-500'
          }`}
        >
          {value === id && <CheckIcon width={15} height={15} strokeWidth={3.5} className="shrink-0" />} {name}
        </button>
      ))}
    </div>
  );
}

const setRate = (item: MockItem, index: number, part: number, rate: DrillResult) => updateMockItem(index, { rates: item.rates.map((old, place) => (place === part ? rate : old)) });

function MockCheck({ platform, mock }: { platform: Platform; mock: Mock }) {
  const points = usePoints(platform.id);
  const title = useRef<HTMLHeadingElement>(null);
  const voices = useVoices();
  const { items } = mock;
  const reached = items.filter((_, index) => wasAsked(mock, index)).length;
  const view = Math.min(mock.view, reached - 1);
  const item = items[view];
  const { question, failed } = useCodeQuestion(platform.id, item);
  useEffect(() => void loadVoices(mock.id), [mock.id]);

  const show = (next: number) => {
    updateMock({ view: next });
    window.scrollTo({ top: 0 });
    window.setTimeout(() => title.current?.focus({ preventScroll: true }), 0);
  };

  const finish = () => {
    if (!points) return;
    items.forEach((other, index) => {
      if (!wasAsked(mock, index)) return;
      if (other.kind === 'code') return recordQuick(other.id, other.topic, Boolean(other.right));
      const of = points(other).length;
      if (of) recordAnswer(other.id, other.topic, rateChecklist(other.ticks.length, of), [other.ticks.length, of]);
      else recordAnswer(other.id, other.topic, other.rates[0] ?? 'missed');
      other.next.forEach((next, place) => wasAsked(mock, index, place + 1) && recordAnswer(next.id, next.topic, other.rates[place + 1] ?? 'missed'));
    });
    const { score, parts, reached: far } = scoreMock(mock, (other) => points(other).length);
    saveMock(platform.id, { at: Date.now(), length: mock.length, score, parts, reached: far });
    updateMock({ phase: 'done' });
    navigate(`${mockPath(platform.id)}?done=1`, { replace: true });
    window.scrollTo({ top: 0 });
  };

  const list = points?.(item) ?? [];
  const asked = item.next.filter((_, place) => wasAsked(mock, view, place + 1));
  const pick: QuickPick | null = question ? (question.kind === 'bug' ? (typeof item.pick === 'number' ? { line: item.pick } : 'pass') : (([question.right, ...question.wrong].map((option) => ({ option })).find(({ option }) => option.text === item.pick) as QuickPick | undefined) ?? 'pass')) : null;
  const nothing = useCallback(() => undefined, []);
  const heard = takesOf(voices, voiceKey(mock.id, view, 0)).length > 0;
  const side = heard || Boolean(item.notes.trim());

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--header-h))] max-w-5xl flex-col px-4 pt-5 sm:px-8 sm:pt-8">
      <ProgressBar value={view + 1} max={reached} label="Answers checked" />
      <p className={`mt-3 text-sm ${muted}`}>
        Check your answers: {view + 1} of {reached}
      </p>

      <div className="flex-1 pb-10">
        <p className={`mt-6 ${small}`}>
          {partName(items, view)}, you took {clock(item.spent[0] / 1000)}
        </p>
        <h1 ref={title} tabIndex={-1} className={`mt-2 max-w-3xl break-words text-2xl leading-snug !outline-none !ring-0 sm:text-3xl sm:leading-snug ${heading}`}>
          <InlineCode text={item.text} />
        </h1>

        <div className={`mt-6 ${side ? 'grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : 'max-w-3xl'}`}>
          {side && (
            <div className="space-y-5 lg:sticky lg:top-[calc(var(--header-h)+1.5rem)] lg:self-start">
              {heard && (
                <div>
                  <h2 className={`mb-2 ${small}`}>Your answer</h2>
                  <Takes key={view} mock={mock} index={view} label="Your answer" />
                </div>
              )}
              {item.notes.trim() && (
                <div>
                  <h2 className={small}>Your notes</h2>
                  <p className="mt-2 whitespace-pre-wrap break-words rounded-2xl bg-slate-100 px-4 py-3 leading-relaxed text-slate-900 dark:bg-slate-900 dark:text-slate-100">{item.notes.trim()}</p>
                </div>
              )}
            </div>
          )}
          <div className="min-w-0 space-y-5">
            {item.kind === 'code' ? (
              question && pick ? (
                <div className="[&>*:first-child]:mt-0">
                  <QuestionView key={question.id} question={question} pick={pick} onPick={nothing} line={null} onLine={nothing} />
                </div>
              ) : (
                <p className={muted}>{failed ? 'The code could not load, so it counts as missed.' : 'Loading…'}</p>
              )
            ) : (
              <>
                {!points ? (
                  <p className={muted}>Loading the points of a strong answer…</p>
                ) : list.length > 0 ? (
                  <Checklist keys={false} points={list} ticked={item.ticks} onToggle={(point) => updateMockItem(view, { ticks: item.ticks.includes(point) ? item.ticks.filter((other) => other !== point) : [...item.ticks, point] })} />
                ) : (
                  <div>
                    <h2 className={`mb-3 text-lg ${heading}`}>How close was your answer?</h2>
                    <Rate label="How close was your answer?" value={item.rates[0]} onChange={(rate) => setRate(item, view, 0, rate)} />
                  </div>
                )}
                <FullAnswer key={item.id} id={item.id} topic={item.topic} number={item.number} summary={item.kind === 'story' ? 'Show how to answer it' : 'Show the full answer'} />
                {item.kind === 'story' && (
                  <p className={muted}>
                    A story you can use again?{' '}
                    <Link to="/stories" className="text-link">
                      Write it down in short notes
                    </Link>
                    . Your interview stays open.
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {asked.length > 0 && (
          <section className="mt-10 max-w-3xl" aria-labelledby="mock-follow">
            <h2 id="mock-follow" className={`text-xl ${heading}`}>
              The follow-ups
            </h2>
            <p className={`mt-1 ${muted}`}>Open the answer, then say how close you were. Without a mark it counts as missed.</p>
            <ol className="mt-5 space-y-8">
              {asked.map((next, place) => (
                <li key={next.id} className="space-y-3 border-t border-slate-200 pt-5 dark:border-slate-800">
                  <h3 className={`break-words text-lg leading-snug ${heading}`}>
                    <InlineCode text={next.text} />
                  </h3>
                  <Takes mock={mock} index={view} part={place + 1} label={`Your answer to follow-up ${place + 1}`} />
                  <FullAnswer id={next.id} topic={next.topic} number={next.number} summary="Show the answer" />
                  <Rate label="How close were you?" value={item.rates[place + 1]} onChange={(rate) => setRate(item, view, place + 1, rate)} />
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      <div className="sticky bottom-0 -mx-4 flex gap-3 border-t border-slate-200 bg-paper px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 dark:border-slate-800 dark:bg-paper-dark sm:-mx-8 sm:px-8">
        {view > 0 && (
          <button type="button" className={`${secondaryButton} shrink-0`} onClick={() => show(view - 1)}>
            Back
          </button>
        )}
        <button type="button" className={`${primaryButton} flex-1 lg:flex-none lg:px-12`} disabled={!points} onClick={() => (view < reached - 1 ? show(view + 1) : finish())}>
          {view < reached - 1 ? 'Next answer' : 'See the result'}
        </button>
      </div>
    </div>
  );
}

// ---- The score sheet --------------------------------------------------------------------------

function headline(score: number, early: boolean): [title: string, text: string] {
  if (early) return ['A start, and you know what comes next', 'You stopped early, and what was not asked counts as open. Take the next one to the end, even if it goes badly.'];
  if (score >= 80) return ['A strong interview', 'Most of what an interviewer listens for was there. Try the other length, or another track.'];
  if (score >= 60) return ['Close, with a few gaps', 'The base is there. The pages below close the largest gaps.'];
  if (score >= 35) return ['Part of it is there', 'You know some of this well. Read the pages below, then take another one in a few days.'];
  return ['Better here than in the real one', 'Now you know what to work on. Start with the first page below, and take it in short steps.'];
}

function MockSheet({ platform, mock }: { platform: Platform; mock: Mock }) {
  const results = useMocks()[platform.id];
  const points = usePoints(platform.id);
  const voices = useVoices();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    void loadVoices(mock.id);
    title.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [mock.id]);
  const counted = useMemo(() => (points ? scoreMock(mock, (item) => points(item).length) : undefined), [mock, points]);
  const reads = useMemo(() => (points ? whatToRead(mock, (item) => points(item).length) : []), [mock, points]);
  if (!counted || !points) return <div className="min-h-[70vh]" />;

  const { score, parts, reached } = counted;
  // The newest saved result is this one, so the one after it is the last time.
  const before = results?.[1];
  const missing = reached[1] - reached[0];
  const [name, text] = headline(score, reached[0] / reached[1] < 0.6);
  const longest = mock.items.reduce<MockItem | undefined>((most, item) => (item.kind !== 'code' && item.spent[0] > LONG && item.spent[0] > (most?.spent[0] ?? 0) ? item : most), undefined);
  const mine = [...voices.keys()].some((key) => key.startsWith(`${mock.id}/`));

  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      <p className={small}>{platform.name} mock interview</p>
      <div className="mt-3 flex items-center gap-5 sm:gap-7">
        <ReadinessRing score={score} label="Score" />
        <h1 ref={title} tabIndex={-1} className={`min-w-0 text-[1.75rem] leading-tight !outline-none !ring-0 sm:text-4xl ${heading}`}>
          {name}
        </h1>
      </div>
      <p className="mt-5 lede">{text}</p>
      <p className={`mt-3 leading-relaxed ${muted}`}>
        {clock(mock.used / 1000)} of {mock.length}:00 used
        {missing > 0 && `, ${plural(missing, 'question')} not reached`}.{before && ` Last time: ${before.score} of 100, ${relativeDayInline(dayOf(before.at))}.`}
      </p>

      <dl className="mt-8 grid gap-x-10 gap-y-5 sm:grid-cols-2">
        {PARTS.flatMap(({ id, name: label }) => {
          const pair = parts[id];
          if (!pair) return [];
          const share = Math.round((pair[0] / pair[1]) * 100);
          return [
            <div key={id}>
              <div className="flex justify-between gap-4 font-semibold text-slate-900 dark:text-slate-100">
                <dt>{label}</dt>
                <dd className="tabular-nums">{share}%</dd>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
                <div className="h-full rounded-full bg-brand-500" style={{ width: `${share}%` }} />
              </div>
            </div>,
          ];
        })}
      </dl>
      <p className={`mt-3 text-sm ${muted}`}>By your own ticks, so it is as honest as you were.</p>

      {longest && (
        <p className="mt-6 rounded-xl bg-amber-50 px-4 py-3 leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          Your longest answer took {clock(longest.spent[0] / 1000)}. Stop after about two minutes and let the interviewer ask on.
        </p>
      )}

      {reads.length > 0 && (
        <section className="mt-12" aria-labelledby="mock-read">
          <h2 id="mock-read" className={`text-2xl ${heading}`}>
            What to read next
          </h2>
          <p className={`mt-1 leading-relaxed ${muted}`}>The largest gaps first. What you missed also comes back in the drill tomorrow.</p>
          <ol className="card mt-4 divide-y divide-slate-100 dark:divide-slate-800">
            {reads.map(({ topic, why }) => {
              const ref = findTopic(topic)!;
              return (
                <li key={topic}>
                  <Link to={`/${topic}`} className="group flex items-center gap-4 px-4 py-4 sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{ref.topic.title}</span>
                      <span className={`mt-1 block text-sm leading-relaxed ${muted}`}>
                        <InlineCode text={why} />
                      </span>
                    </span>
                    <ChevronRight className="shrink-0 text-slate-400" />
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <section className="mt-12" aria-labelledby="mock-all">
        <h2 id="mock-all" className={`text-2xl ${heading}`}>
          Question by question
        </h2>
        <div className="mt-4 border-b border-slate-200 dark:border-slate-800">
          {mock.items.map((item, index) => (
            <SheetRow key={index} mock={mock} item={item} index={index} points={points(item).length} />
          ))}
        </div>
      </section>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <Link to={mockPath(platform.id)} className={primaryButton}>
          Another interview
        </Link>
        <Link to={`/${platform.id}`} className={secondaryButton}>
          Back to {platform.name}
        </Link>
      </div>
      {mine && (
        <p className={`mt-8 leading-relaxed ${muted}`}>
          Your recordings are only on this device, until the next interview.{' '}
          <button type="button" className="text-link min-h-11" onClick={() => window.confirm('Delete the recordings of this interview?') && void clearVoices()}>
            Delete them now
          </button>
        </p>
      )}
    </div>
  );
}

const Verdict = ({ rate, children }: { rate: DrillResult; children: ReactNode }) => <span className={`chip shrink-0 ${RATE_TONES[rate]}`}>{children}</span>;

function SheetRow({ mock, item, index, points }: { mock: Mock; item: MockItem; index: number; points: number }) {
  const asked = wasAsked(mock, index);
  const value = answerValue(item, points);
  const rate: DrillResult = points > 0 ? rateChecklist(item.ticks.length, points) : value === 1 ? 'got' : value > 0 ? 'almost' : 'missed';
  const word = points > 0 ? `${item.ticks.length} of ${points} points` : item.kind === 'code' ? (item.right ? 'Right' : item.pick === undefined ? 'No answer' : 'Wrong') : rateName(rate);
  const label = (
    <span className="min-w-0 flex-1">
      <span className={`block text-sm ${muted}`}>
        {partName(mock.items, index)}
        {asked && `, ${clock(item.spent.reduce((sum, ms) => sum + ms, 0) / 1000)}`}
      </span>
      <span className="mt-0.5 block break-words font-semibold leading-snug text-slate-900 dark:text-slate-100">
        <InlineCode text={item.text} />
      </span>
    </span>
  );
  if (!asked) {
    return (
      <div className="flex items-start gap-4 border-t border-slate-200 py-4 dark:border-slate-800">
        {label}
        <span className="chip chip-core shrink-0">Not reached</span>
      </div>
    );
  }
  return (
    <details className="group border-t border-slate-200 dark:border-slate-800">
      <summary className="flex cursor-pointer list-none items-start gap-3 py-4 [&::-webkit-details-marker]:hidden">
        {label}
        <Verdict rate={rate}>{word}</Verdict>
        <ChevronRight width={18} height={18} className="mt-0.5 shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-4 pb-6">
        <Takes mock={mock} index={index} label="Your answer" />
        {item.notes.trim() && <p className="whitespace-pre-wrap break-words rounded-2xl bg-slate-100 px-4 py-3 leading-relaxed text-slate-900 dark:bg-slate-900 dark:text-slate-100">{item.notes.trim()}</p>}
        {item.kind === 'code' ? (
          <Link to={`/${item.topic}`} className="inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
            Read about it in {findTopic(item.topic)?.topic.title ?? 'the guide'} <ChevronRight width={16} height={16} className="shrink-0" />
          </Link>
        ) : (
          <FullAnswer id={item.id} topic={item.topic} number={item.number} summary="Show the full answer" />
        )}
        {item.next.map((next, place) => {
          const heard = wasAsked(mock, index, place + 1);
          const mark = item.rates[place + 1] ?? 'missed';
          return (
            <div key={next.id} className="space-y-3 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
              <div className="flex items-start gap-3">
                <p className="min-w-0 flex-1 break-words font-semibold leading-snug text-slate-900 dark:text-slate-100">
                  <span className={`block text-sm font-normal ${muted}`}>Follow-up {place + 1}</span>
                  <InlineCode text={next.text} />
                </p>
                {heard ? <Verdict rate={mark}>{rateName(mark)}</Verdict> : <span className="chip chip-core shrink-0">Not reached</span>}
              </div>
              {heard && <Takes mock={mock} index={index} part={place + 1} label={`Your answer to follow-up ${place + 1}`} />}
              <FullAnswer id={next.id} topic={next.topic} number={next.number} summary="Show the answer" />
            </div>
          );
        })}
      </div>
    </details>
  );
}
