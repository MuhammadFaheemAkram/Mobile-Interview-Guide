import { Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TopicRef } from '../content/types';
import type { QuickQuestion } from '../content/quiz';
import type { TopicStep } from '../content/steps';
import { plural } from '../lib/day';
import { answerStep, recordQuick, type StepProgress } from '../lib/storage';
import { ClosedAnswers } from '../markdown/Markdown';
import { Markdown } from '../markdown/lazy';
import { CheckIcon, ChevronLeft, CloseIcon } from './Icons';
import { isRight, QuestionView, type Pick } from './QuickRound';
import { InlineCode, primaryButton, quietButton, secondaryButton } from './ui';

const heading = 'font-serif font-semibold tracking-tight text-slate-900 dark:text-slate-100';
const RECAP = ['Recap'];

interface StepsViewProps {
  refInfo: TopicRef;
  steps: TopicStep[];
  /** Index of the step to show, or the number of steps for the end. */
  position: number;
  progress: StepProgress | undefined;
  body: string;
  onGo: (position: number) => void;
  onFull: () => void;
}

/** One part of the topic, then one question about it. After the last one the critical questions wait, closed. */
export function StepsView({ refInfo, steps, position, progress, body, onGo, onFull }: StepsViewProps) {
  const top = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(position);
  const step = steps[position];
  const answers = progress?.answers ?? {};

  // A new step starts at its own top, with the title of the topic already read.
  useLayoutEffect(() => {
    if (shown.current === position) return;
    shown.current = position;
    top.current?.scrollIntoView({ block: 'start' });
    title.current?.focus({ preventScroll: true });
  }, [position]);

  return (
    <div ref={top} className="scroll-mt-[calc(var(--header-h)+1.25rem)]">
      <StepBar steps={steps} answers={answers} position={position} />
      <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">{step ? `Step ${position + 1} of ${steps.length}, about ${step.minutes} min` : 'The last part'}</p>
      <h2 ref={title} tabIndex={-1} className={`mt-2 text-[1.625rem] leading-tight !outline-none !ring-0 sm:text-[2rem] ${heading}`}>
        {step ? <InlineCode text={step.name} /> : 'Now say it out loud'}
      </h2>
      {step ? (
        <OneStep key={position} topicId={refInfo.topic.id} step={step} body={body} answered={answers[step.question.id]} first={position === 0} last={position === steps.length - 1} onNext={() => onGo(position + 1)} onBack={() => onGo(position - 1)} />
      ) : (
        <StepsEnd refInfo={refInfo} steps={steps} answers={answers} body={body} onGo={onGo} onFull={onFull} />
      )}
    </div>
  );
}

/** One mark for each step: how its question went, and which one is open. */
function StepBar({ steps, answers, position }: { steps: TopicStep[]; answers: Record<string, boolean>; position: number }) {
  const done = steps.filter(({ question }) => answers[question.id] !== undefined).length;
  return (
    <div className="flex gap-1" role="progressbar" aria-label="Steps answered" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
      {steps.map(({ question }, index) => {
        const right = answers[question.id];
        return (
          <span key={question.id} className={`round-mark ${right !== undefined ? (right ? 'round-mark--right' : 'round-mark--wrong') : index === position ? 'round-mark--now' : ''} ${index === position ? 'round-mark--here' : ''}`} aria-hidden="true">
            {right === undefined ? null : right ? <CheckIcon width={11} height={11} strokeWidth={4} /> : <CloseIcon width={11} height={11} strokeWidth={4} />}
          </span>
        );
      })}
    </div>
  );
}

const proseClass = 'article prose prose-slate dark:prose-invert';

interface OneStepProps {
  topicId: string;
  step: TopicStep;
  body: string;
  /** How the first answer went, if there was one on an earlier visit. */
  answered: boolean | undefined;
  first: boolean;
  last: boolean;
  onNext: () => void;
  onBack: () => void;
}

function OneStep({ topicId, step, body, answered, first, last, onNext, onBack }: OneStepProps) {
  const [before] = useState(answered);
  const [again, setAgain] = useState(false);
  const [open, setOpen] = useState(before === undefined);
  const next = last ? 'To the last part' : 'Next step';
  return (
    <>
      <div className={`${proseClass} mt-6`}>
        <Suspense fallback={<div className="min-h-[40vh]" />}>
          <Markdown source={body} only={step.read} />
        </Suspense>
      </div>
      <section className="no-print mt-10 max-w-[var(--measure)] border-t border-slate-200 pt-8 dark:border-slate-800" aria-labelledby="step-question">
        <p className="label">{again ? 'Once more' : 'Your turn'}</p>
        <h3 id="step-question" className="mt-2 text-[1.1875rem] font-semibold leading-snug text-slate-900 dark:text-slate-100 sm:text-xl sm:leading-snug">
          <InlineCode text={step.question.ask} />
        </h3>
        {open ? (
          <StepQuestion question={step.question} topicId={topicId} next={next} onNext={onNext} />
        ) : (
          <>
            <p className="mt-4 flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${before ? 'bg-emerald-600' : 'bg-rose-600'}`} aria-hidden="true">
                {before ? <CheckIcon width={13} height={13} strokeWidth={3.5} /> : <CloseIcon width={13} height={13} strokeWidth={3.5} />}
              </span>
              {before ? 'You had this one right at the first try.' : 'You missed this one at the first try.'}
            </p>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              <button type="button" className={primaryButton} onClick={onNext}>
                {next}
              </button>
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setAgain(true);
                  setOpen(true);
                }}
              >
                Answer it again
              </button>
            </div>
          </>
        )}
        {!first && (
          <div className="mt-4">
            <button type="button" className={`${quietButton} -ml-4`} onClick={onBack}>
              <ChevronLeft width={16} height={16} className="mr-1" /> Previous step
            </button>
          </div>
        )}
      </section>
    </>
  );
}

function StepQuestion({ question, topicId, next, onNext }: { question: QuickQuestion; topicId: string; next: string; onNext: () => void }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const [line, setLine] = useState<number | null>(null);
  const answer = (value: Pick) => {
    if (pick) return;
    const right = isRight(question, value);
    recordQuick(question.id, question.topic, right);
    answerStep(topicId, question.id, right);
    setPick(value);
  };
  const right = pick !== null && isRight(question, pick);
  return (
    <>
      <QuestionView question={question} pick={pick} onPick={answer} line={line} onLine={setLine} inPage />
      {!pick && question.kind === 'bug' && (
        <button type="button" className={`${primaryButton} mt-3 w-full`} disabled={line === null} onClick={() => line !== null && answer({ line })}>
          {line === null ? 'Tap a line first' : `Check line ${line}`}
        </button>
      )}
      {pick && (
        <div className={`quiz-bar step-bar ${right ? 'quiz-bar--right' : 'quiz-bar--wrong'}`}>
          <p role="status" className="quiz-bar__verdict">
            <span className="quiz-bar__icon" aria-hidden="true">
              {right ? <CheckIcon width={18} height={18} strokeWidth={3.5} /> : <CloseIcon width={18} height={18} strokeWidth={3.5} />}
            </span>
            {right ? 'Right' : pick === 'pass' ? 'Now you know' : 'Not this one'}
          </p>
          <button type="button" className={`${primaryButton} shrink-0 px-6`} onClick={onNext}>
            {next}
          </button>
        </div>
      )}
    </>
  );
}

function StepsEnd({ refInfo: { topic }, steps, answers, body, onGo, onFull }: { refInfo: TopicRef; steps: TopicStep[]; answers: Record<string, boolean>; body: string; onGo: (position: number) => void; onFull: () => void }) {
  const right = steps.filter(({ question }) => answers[question.id]).length;
  const answered = steps.filter(({ question }) => answers[question.id] !== undefined).length;
  const open = steps.findIndex(({ question }) => answers[question.id] === undefined);
  const missed = steps.flatMap(({ name, question }, index) => (answers[question.id] === false ? [{ name, index }] : []));
  const critical = useMemo(() => topic.critical ?? [], [topic]);
  const rest = topic.questions - critical.length;
  const more = [
    ...(/^## (Code examples|In practice)\s*$/m.test(body) ? ['longer examples'] : []),
    ...(rest > 0 ? [plural(rest, 'more question')] : []),
    ...(/^## Problem solving\s*$/m.test(body) ? ['problems to solve'] : []),
  ];
  return (
    <>
      <p className="lede mt-3 max-w-[var(--measure)]">
        {answered > 0 && `${right} of ${answered} right at the first try. `}An interview offers no options, so answer {critical.length === 1 ? 'this one' : 'these'} in your own words before you open {critical.length === 1 ? 'it' : 'them'}.
      </p>
      {open >= 0 && (
        <p className="mt-3">
          <button type="button" className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={() => onGo(open)}>
            Step {open + 1} is still open
          </button>
        </p>
      )}
      {missed.length > 0 && (
        <div className="mt-6">
          <p className="font-semibold text-slate-900 dark:text-slate-100">Worth another look</p>
          <ul className="mt-1">
            {missed.map(({ name, index }) => (
              <li key={index}>
                <button type="button" className="inline-flex min-h-11 items-center text-left font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={() => onGo(index)}>
                  {name.replace(/`/g, '')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={`${proseClass} mt-8`}>
        <Suspense fallback={<div className="min-h-[40vh]" />}>
          {critical.length > 0 && (
            <ClosedAnswers value={true}>
              <Markdown source={body} critical={critical} only="critical" />
            </ClosedAnswers>
          )}
          <h2>Recap</h2>
          <Markdown source={body} only={RECAP} />
        </Suspense>
      </div>
      <div className="no-print mt-10 max-w-[var(--measure)]">
        <p className="leading-relaxed text-slate-700 dark:text-slate-300">
          The full page goes further{more.length > 0 && `, with ${new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(more)}`}.
        </p>
        <button type="button" className={`${secondaryButton} mt-4 w-full sm:w-auto`} onClick={onFull}>
          Open the full page, {topic.minutes} min
        </button>
        <button type="button" className={`${quietButton} mt-2 w-full sm:ml-2 sm:mt-0 sm:w-auto`} onClick={() => onGo(0)}>
          Back to step 1
        </button>
      </div>
    </>
  );
}
