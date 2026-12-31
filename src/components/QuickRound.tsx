import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findTopic, platforms } from '../content';
import type { Platform } from '../content/types';
import type { QuickQuestion, QuizOption } from '../content/quiz';
import { plural, relativeDayInline } from '../lib/day';
import { shuffle } from '../lib/drill';
import { pickQuick, type QuickSet } from '../lib/quick';
import { Link, navigate } from '../lib/router';
import { readiness, topicScore, trackStars } from '../lib/score';
import { getDrill, getQuick, recordQuick, useDrill, useQuick } from '../lib/storage';
import { pickMix } from '../lib/today';
import { CodeLines } from './CodeLines';
import { CheckIcon, ChevronRight, CloseIcon } from './Icons';
import { ReadinessRing } from './Readiness';
import { Stars } from './Stars';
import { InlineCode, primaryButton, quietButton, secondaryButton } from './ui';

const heading = 'font-semibold tracking-tight text-slate-900 dark:text-slate-100';
const muted = 'text-slate-600 dark:text-slate-400';
const LETTERS = ['A', 'B', 'C', 'D'];

/** What the reader did with a question: an option, a line of code, or nothing because they don't know. */
export type Pick = { option: QuizOption } | { line: number } | 'pass';

interface Answer {
  question: QuickQuestion;
  right: boolean;
}

export function isRight(question: QuickQuestion, pick: Pick): boolean {
  if (pick === 'pass') return false;
  if (question.kind === 'bug') return 'line' in pick && question.bug.includes(pick.line);
  return 'option' in pick && pick.option === question.right;
}

/** Where the page answers it. A question of a short step belongs to the page as a whole. */
const answerPath = (question: QuickQuestion) => (question.kind === 'choice' && question.number ? `/${question.topic}#q${question.number}` : `/${question.topic}`);

/** One question. Its options are shuffled each time it is shown. */
export function QuestionView({ question, pick, onPick, line, onLine, inPage = false }: { question: QuickQuestion; pick: Pick | null; onPick: (pick: Pick) => void; line: number | null; onLine: (line: number) => void; /** Below the text it asks about: no letter keys while reading, and no link to that text. */ inPage?: boolean }) {
  const options = useMemo(() => (question.kind === 'bug' ? [] : shuffle([question.right, ...question.wrong])), [question]);
  const ref = findTopic(question.topic);

  useEffect(() => {
    if (inPage || pick || question.kind === 'bug') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || document.querySelector('[role="dialog"]')) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test((event.target as HTMLElement).tagName)) return;
      const key = event.key.toLowerCase();
      const index = '1234'.includes(key) ? Number(key) - 1 : 'abcd'.indexOf(key);
      if (index >= 0 && options[index]) onPick({ option: options[index] });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options, pick, onPick, question.kind, inPage]);

  return (
    <>
      {question.kind !== 'choice' && (
        <div className="mt-5">
          <CodeLines
            code={question.code}
            language={question.language}
            picker={question.kind === 'bug' ? { selected: pick && pick !== 'pass' && 'line' in pick ? pick.line : line, onSelect: onLine, bug: pick ? question.bug : null } : undefined}
          />
        </div>
      )}

      {question.kind !== 'bug' && (
        <ul className="mt-5 space-y-2.5">
          {options.map((option, index) => (
            <li key={option.text}>
              <OptionCard
                option={option}
                letter={LETTERS[index]}
                keys={!inPage}
                output={question.kind === 'print'}
                state={!pick ? 'open' : option === question.right ? 'right' : pick !== 'pass' && 'option' in pick && pick.option === option ? 'picked' : 'other'}
                picked={Boolean(pick && pick !== 'pass' && 'option' in pick && pick.option === option)}
                onPick={() => onPick({ option })}
              />
            </li>
          ))}
        </ul>
      )}

      {pick && question.kind === 'bug' && <BugAnswer question={question} line={pick !== 'pass' && 'line' in pick ? pick.line : null} />}

      {!pick && (
        <button type="button" className={`${quietButton} -ml-3 mt-3`} onClick={() => onPick('pass')}>
          I don't know, show me
        </button>
      )}
      {pick && ref && !inPage && (
        <Link
          to={answerPath(question)}
          className="mt-5 inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300"
        >
          {question.kind === 'choice' && question.number ? 'Read the full answer' : `Read about it in ${ref.topic.title}`} <ChevronRight width={16} height={16} className="shrink-0" />
        </Link>
      )}
    </>
  );
}

/** "It doesn't compile" is a sentence between outputs, so it reads like one. */
const isSentence = (text: string) => /^(It|Nothing|The program|An error)\b/.test(text) && !text.includes('\n');

export function OptionText({ text, output }: { text: string; output: boolean }) {
  return output && !isSentence(text) ? <code className="block whitespace-pre-wrap break-words font-mono text-[0.92em] leading-relaxed">{text}</code> : <InlineCode text={text} />;
}

function OptionCard({ option, letter, keys, output, state, picked, onPick }: { option: QuizOption; letter: string; keys: boolean; output: boolean; state: 'open' | 'right' | 'picked' | 'other'; picked: boolean; onPick: () => void }) {
  const text = <OptionText text={option.text} output={output} />;
  if (state === 'open') {
    return (
      <button type="button" onClick={onPick} aria-keyshortcuts={keys ? letter : undefined} className="quiz-option quiz-option--open">
        <span className="quiz-option__mark" aria-hidden="true">
          {letter}
        </span>
        <span className="min-w-0 flex-1 self-center">{text}</span>
      </button>
    );
  }
  return (
    <div className={`quiz-option quiz-option--${state}`} data-picked={picked || undefined}>
      <span className="quiz-option__mark" aria-hidden="true">
        {state === 'right' ? <CheckIcon width={16} height={16} strokeWidth={3.5} /> : state === 'picked' ? <CloseIcon width={16} height={16} strokeWidth={3.5} /> : letter}
      </span>
      <div className="min-w-0 flex-1 self-center">
        {(state === 'right' || state === 'picked') && (
          <span className="quiz-option__tag">{state === 'right' ? (picked ? 'Your answer, and it is right' : 'The right answer') : 'Your answer'}</span>
        )}
        <span className="block font-semibold">{text}</span>
        <span className="quiz-option__why">
          <InlineCode text={option.why} />
        </span>
      </div>
    </div>
  );
}

/** The smallest indentation goes, so the repaired lines start at the edge and keep their shape. */
function dedent(code: string): string {
  const lines = code.split('\n');
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return lines.map((line) => line.slice(indent)).join('\n');
}

function BugAnswer({ question, line }: { question: Extract<QuickQuestion, { kind: 'bug' }>; line: number | null }) {
  // The line the reader picked comes first: that is the thought to correct.
  const fine = [...question.fine].sort((a, b) => Number(b.line === line) - Number(a.line === line));
  return (
    <div className="mt-5 space-y-5">
      <div className="quiz-option quiz-option--right">
        <span className="quiz-option__mark" aria-hidden="true">
          <CheckIcon width={16} height={16} strokeWidth={3.5} />
        </span>
        <div className="min-w-0 flex-1 self-center">
          <span className="block font-semibold">
            {question.bug.length > 1 ? `The bug is in lines ${question.bug.slice(0, -1).join(', ')} and ${question.bug.at(-1)}` : `The bug is in line ${question.bug[0]}`}
          </span>
          <span className="quiz-option__why">
            <InlineCode text={question.why} />
          </span>
        </div>
      </div>
      <div>
        <h2 className={`font-sans text-sm font-semibold ${muted}`}>Repaired</h2>
        <div className="code-fix">
          <CodeLines code={dedent(question.fix)} language={question.language} />
        </div>
      </div>
      <div>
        <h2 className={`font-sans text-sm font-semibold ${muted}`}>These lines are fine</h2>
        <ul className="mt-2 space-y-2.5">
          {fine.map((item) => (
            <li key={item.line} className="flex gap-3 leading-relaxed text-slate-700 dark:text-slate-300">
              <span className="w-14 shrink-0 font-semibold tabular-nums text-slate-900 dark:text-slate-100">Line {item.line}</span>
              <span>
                <InlineCode text={item.why} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** One mark for each question of the round, so the bar shows how it went and not only how far. */
function RoundBar({ results, size, position }: { results: boolean[]; size: number; position: number }) {
  const right = results.filter(Boolean).length;
  return (
    <div
      className="flex flex-1 gap-1"
      role="progressbar"
      aria-label="Questions answered"
      aria-valuemin={0}
      aria-valuemax={size}
      aria-valuenow={results.length}
      aria-valuetext={`${results.length} of ${size} answered, ${right} right`}
    >
      {Array.from({ length: size }, (_, index) => {
        const result = results[index];
        return (
          <span key={index} className={`round-mark ${result === undefined ? (index === position ? 'round-mark--now' : '') : result ? 'round-mark--right' : 'round-mark--wrong'}`} aria-hidden="true">
            {result === undefined ? null : result ? <CheckIcon width={11} height={11} strokeWidth={4} /> : <CloseIcon width={11} height={11} strokeWidth={4} />}
          </span>
        );
      })}
    </div>
  );
}

const PRAISE = ['Right', 'Right again', 'Three in a row', 'Four in a row', 'Five in a row', 'Six in a row', 'Seven in a row', 'Eight in a row', 'Nine in a row', 'Ten in a row'];

/** A round of one track, or without a track the five-minute mix of the ones the reader follows. */
export type QuickSource = { platform: Platform; set: QuickSet } | { mix: Platform[] };

const starsOf = (tracks: readonly Platform[]) => new Map(tracks.flatMap((track) => [...trackStars(track, getDrill(), getQuick())]));

export function QuickRound({ source }: { source: QuickSource }) {
  const platform = 'platform' in source ? source.platform : undefined;
  const set = 'set' in source ? source.set : undefined;
  const [round, setRound] = useState(0);
  const [queue, setQueue] = useState<QuickQuestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const [size, setSize] = useState(0);
  const [pick, setPick] = useState<Pick | null>(null);
  const [line, setLine] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [before, setBefore] = useState<{ score: number; stars: Map<string, number> } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const verdict = useRef<HTMLParagraphElement>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setQueue(null);
    setFailed(false);
    setPosition(0);
    setPick(null);
    setLine(null);
    setAnswers([]);
    ('mix' in source ? pickMix(source.mix) : pickQuick(source.platform.id, source.set)).then(
      (questions) => {
        if (cancelled) return;
        setQueue(questions);
        setSize(questions.length);
        setBefore(
          'mix' in source
            ? { score: 0, stars: starsOf(platforms) }
            : { score: readiness(source.platform, getDrill(), getQuick()).score, stars: starsOf([source.platform]) },
        );
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [source, round]);

  const question = queue?.[position];
  const returning = position >= size;

  const answer = useCallback(
    (next: Pick) => {
      if (!question || pick) return;
      const right = isRight(question, next);
      recordQuick(question.id, question.topic, right);
      setPick(next);
      setAnswers((previous) => [...previous, { question, right }]);
      // A miss comes back at the end, but twice is enough for one round.
      const misses = answers.filter((item) => item.question.id === question.id && !item.right).length;
      if (!right && misses < 2) setQueue((previous) => [...previous!, question]);
    },
    [question, pick, answers],
  );

  const next = useCallback(() => {
    setPosition((value) => value + 1);
    setPick(null);
    setLine(null);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    if (position > 0) title.current?.focus({ preventScroll: true });
  }, [position]);
  useEffect(() => {
    if (!pick) return;
    verdict.current?.focus({ preventScroll: true });
    // The reasons push the reader's own answer down. Bring it back above the bar, because its reason matters most.
    const card = body.current?.querySelector('[data-picked]')?.getBoundingClientRect();
    const hidden = card ? card.bottom + 110 - window.innerHeight : 0;
    if (hidden > 0) window.scrollBy({ top: hidden, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [pick]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
      if (/^(BUTTON|A|SUMMARY|INPUT|SELECT|TEXTAREA)$/.test((event.target as HTMLElement).tagName) || document.querySelector('[role="dialog"]')) return;
      if (pick) next();
      else if (line !== null) answer({ line });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pick, line, next, answer]);

  if (failed || !queue || !queue.length) {
    const text = failed ? 'The questions could not load' : !queue ? 'Picking your questions…' : set?.kind === 'weak' ? 'No weak spots yet' : 'Nothing is waiting here';
    return (
      <div className="mx-auto max-w-2xl px-4 pb-24 pt-16 sm:px-8">
        <h1 className={`text-2xl ${heading}`}>{text}</h1>
        {(failed || queue) && (
          <>
            <p className="mt-3 lede">
              {failed ? 'If you are offline, open the drill once with a connection. The quiz then works without one.' : 'Start with the questions an interviewer is most likely to ask.'}
            </p>
            {failed ? (
              <button type="button" className={`${primaryButton} mt-6`} onClick={() => setRound((value) => value + 1)}>
                Try again
              </button>
            ) : (
              <Link to={platform ? `/${platform.id}/drill?quiz=mix` : '/'} className={`${primaryButton} mt-6`}>
                {platform ? 'Start a quick quiz' : 'Choose a track'}
              </Link>
            )}
          </>
        )}
      </div>
    );
  }
  if (!question) return <QuickSummary source={source} answers={answers} before={before} onAgain={() => setRound((value) => value + 1)} />;

  const first = answers.slice(0, size).map(({ right }) => right);
  const right = pick ? isRight(question, pick) : false;
  const streak = [...answers].reverse().findIndex((item) => !item.right);
  const run = streak < 0 ? answers.length : streak;
  const ref = findTopic(question.topic);
  const last = pick !== null && position === queue.length - 1;

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--header-h))] max-w-3xl flex-col px-4 pt-5 sm:px-8 sm:pt-8">
      <div className="flex items-center gap-4">
        <RoundBar results={first} size={size} position={position} />
        <Link to={platform ? `/${platform.id}/drill` : '/'} className="-my-2 inline-flex min-h-11 items-center text-sm font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100">
          Stop
        </Link>
      </div>
      <p className={`mt-3 text-sm font-semibold ${muted}`}>
        {returning ? 'Back again: you missed this one' : `Question ${position + 1} of ${size}`}
        {ref && ` · ${platform ? '' : `${ref.platform.name}, `}${ref.topic.title}`}
      </p>

      <div ref={body} className="flex-1 pb-6">
        <h1 ref={title} tabIndex={-1} className={`mt-4 text-[1.35rem] leading-snug !outline-none !ring-0 sm:text-2xl sm:leading-snug ${heading}`}>
          <InlineCode text={question.ask} />
        </h1>
        <QuestionView key={position} question={question} pick={pick} onPick={answer} line={line} onLine={setLine} />
      </div>

      {(pick || question.kind === 'bug') && (
        <div className={`quiz-bar ${pick ? (right ? 'quiz-bar--right' : 'quiz-bar--wrong') : ''}`}>
          {pick ? (
            <>
              <p ref={verdict} tabIndex={-1} className="quiz-bar__verdict !outline-none !ring-0">
                <span className="quiz-bar__icon" aria-hidden="true">
                  {right ? <CheckIcon width={18} height={18} strokeWidth={3.5} /> : <CloseIcon width={18} height={18} strokeWidth={3.5} />}
                </span>
                {right ? PRAISE[Math.min(run, PRAISE.length) - 1] : pick === 'pass' ? 'Now you know' : 'Not this one'}
              </p>
              <button type="button" className={`${primaryButton} shrink-0 px-7`} onClick={next}>
                {last ? 'See the result' : 'Next'}
              </button>
            </>
          ) : (
            <button type="button" className={`${primaryButton} w-full text-lg`} disabled={line === null} onClick={() => line !== null && answer({ line })}>
              {line === null ? 'Tap a line first' : `Check line ${line}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function QuickSummary({ source, answers, before, onAgain }: { source: QuickSource; answers: Answer[]; before: { score: number; stars: Map<string, number> } | null; onAgain: () => void }) {
  const drill = useDrill();
  const quick = useQuick();
  const platform = 'platform' in source ? source.platform : undefined;
  const set = 'set' in source ? source.set : undefined;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  const first = answers.filter((item, index) => answers.findIndex((other) => other.question.id === item.question.id) === index);
  const right = first.filter((item) => item.right).length;
  const missed = first.filter((item) => !item.right);
  const score = platform ? readiness(platform, drill, quick).score : 0;
  const gain = before ? score - before.score : 0;
  const topics = [...new Set(first.map(({ question }) => question.topic))].flatMap((id) => {
    const ref = findTopic(id);
    const result = ref && topicScore(ref.platform, id, drill, quick);
    return result && ref ? [{ id, title: ref.topic.title, stars: result.stars, fresh: Math.max(0, result.stars - (before?.stars.get(id) ?? 0)) }] : [];
  });
  const earned = topics.filter(({ fresh }) => fresh > 0);
  const single = set?.kind === 'topic' ? findTopic(set.topic) : undefined;
  const spoken = set?.kind === 'topic' ? `set=topic&of=${set.topic.split('/').slice(1).join('/')}` : set?.kind === 'section' ? `set=section&of=${set.slug}` : 'set=critical';

  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      <p className={`text-sm font-semibold ${muted}`}>{single ? single.topic.title : platform ? `${platform.name} quick quiz` : 'Five-minute mix'}</p>
      <h1 ref={title} tabIndex={-1} className={`mt-2 text-4xl !outline-none !ring-0 ${heading}`}>
        {right} of {first.length} right
      </h1>
      <p className="mt-3 lede">
        {missed.length === 0 ? 'All of them at the first try. Now say them out loud: an interview offers no options.' : `${plural(missed.length, 'question comes', 'questions come')} back tomorrow. Read the reasons again below.`}
      </p>

      {platform && <div className="card mt-6 flex items-center gap-5 p-5">
        <ReadinessRing score={score} size={88} />
        <div className="min-w-0">
          <p className="font-semibold text-slate-900 dark:text-slate-100">{platform.name} readiness</p>
          <p className={`mt-0.5 leading-snug ${muted}`}>{gain > 0 ? `Up ${gain} from ${before!.score}` : gain < 0 ? `Down ${-gain} from ${before!.score}` : score > 0 ? 'About the same as before' : 'It moves with your first right answers'}</p>
        </div>
      </div>}

      {earned.length > 0 && (
        <section className="mt-8" aria-labelledby="new-stars">
          <h2 id="new-stars" className={`text-xl ${heading}`}>{plural(earned.reduce((sum, { fresh }) => sum + fresh, 0), 'new star')}</h2>
          <ul className="card mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {earned.map((item) => (
              <li key={item.id} className="flex items-center gap-4 px-5 py-3.5">
                <span className="min-w-0 flex-1 font-semibold leading-snug text-slate-900 dark:text-slate-100">{item.title}</span>
                <Stars count={item.stars} fresh={item.fresh} size={22} className="shrink-0" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {missed.length > 0 && (
        <section className="mt-8" aria-labelledby="missed">
          <h2 id="missed" className={`text-xl ${heading}`}>What to read again</h2>
          <ul className="card mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {missed.map(({ question }) => {
              const due = quick.cards[question.id]?.due ?? 0;
              return (
                <li key={question.id}>
                  <Link to={answerPath(question)} className="group block px-5 py-4">
                    <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">
                      <InlineCode text={question.ask} />
                    </span>
                    <span className="mt-1.5 block leading-relaxed text-slate-700 dark:text-slate-300">
                      <InlineCode text={question.kind === 'bug' ? question.why : question.kind === 'print' ? question.right.why : `${question.right.text}. ${question.right.why}`} />
                    </span>
                    <span className={`mt-1.5 block text-sm ${muted}`}>
                      {findTopic(question.topic)?.topic.title}
                      {due > 0 && ` · back ${relativeDayInline(due)}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {single ? (
          <Link to={`/${single.platform.id}/drill?${spoken}`} className={primaryButton}>
            Now say it out loud
          </Link>
        ) : (
          <button type="button" className={primaryButton} onClick={onAgain}>
            Another round
          </button>
        )}
        {single ? (
          <Link to={`/${single.topic.id}`} className={secondaryButton}>
            Back to the topic
          </Link>
        ) : (
          <Link to={platform ? `/${platform.id}/drill?${spoken}` : '/progress'} className={secondaryButton}>
            {platform ? 'Now say some out loud' : 'See your progress'}
          </Link>
        )}
        <button type="button" className={quietButton} onClick={() => navigate(platform ? `/${platform.id}/drill` : '/')}>
          {platform ? 'Choose something else' : 'Back to the home page'}
        </button>
      </div>
    </div>
  );
}

export default QuickRound;
