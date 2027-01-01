import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { CodeEditor } from '../components/CodeEditor';
import { exercisePath } from '../components/ExerciseLinks';
import { SaveBar } from '../components/Save';
import { CheckIcon, ChevronLeft, ChevronRight } from '../components/Icons';
import { RowsTable, TableOfRows } from '../components/RowsTable';
import { RunOutput } from '../components/RunOutput';
import { InlineCode, primaryButton, quietButton, secondaryButton } from '../components/ui';
import { findTopic } from '../content';
import { LEVELS, type Exercise, type ExerciseSummary, type PythonTest } from '../content/exercises';
import type { Platform } from '../content/types';
import { usePageMeta } from '../lib/meta';
import { loadExercise } from '../lib/quick';
import { Link } from '../lib/router';
import { getAttempt, saveAttempt, useAttempts } from '../lib/storage';
import { Markdown } from '../markdown/lazy';
import type { RunResult } from '../run/result';
import { engineName, engineSize, runCode, useEngine, warmUp } from '../run/runner';

const prose = 'article prose prose-slate dark:prose-invert';

export function ExercisePage({ platform, summary }: { platform: Platform; summary: ExerciseSummary }) {
  const [exercise, setExercise] = useState<Exercise | null>(null);
  const [failed, setFailed] = useState(false);
  const solved = Boolean(useAttempts()[`${platform.id}/${summary.id}`]?.solved);
  usePageMeta(exercisePath(platform.id, summary.id), `${summary.title}: ${platform.name} exercise`, `Write it, run it and get it checked: a ${platform.name} interview exercise on ${summary.part.toLowerCase()}, about ${summary.minutes} minutes.`);

  useEffect(() => {
    let cancelled = false;
    loadExercise(platform.id, summary.id).then(
      (loaded) => !cancelled && (loaded ? setExercise(loaded) : setFailed(true)),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [platform.id, summary.id]);

  return (
    <div className="mx-auto max-w-[84rem] px-5 pb-24 pt-6 sm:px-8 sm:pt-10">
      <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to={`/${platform.id}/exercises`} className="tap inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100">
          <ChevronLeft width={14} height={14} /> {platform.name} exercises
        </Link>
      </nav>
      <h1 className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.5rem]">{summary.title}</h1>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">
        <span>{LEVELS[summary.level]}</span>
        <span>about {summary.minutes} min</span>
        {solved && (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-800 dark:text-emerald-300">
            <CheckIcon width={16} height={16} strokeWidth={3} aria-hidden="true" /> Solved
          </span>
        )}
      </p>
      <SaveBar address={exercisePath(platform.id, summary.id)} title={summary.title} className="mt-2" />
      {failed && <p className="mt-10 text-slate-700 dark:text-slate-300">This exercise could not load. Open it again once you are connected.</p>}
      {exercise ? <Workspace platform={platform} exercise={exercise} /> : <div className="min-h-[60vh]" />}
    </div>
  );
}

/** The task, the editor with its result, and the ways to get help. On a phone they follow each other in this order. */
function Workspace({ platform, exercise }: { platform: Platform; exercise: Exercise }) {
  const id = `${platform.id}/${exercise.id}`;
  const [code, setCode] = useState(() => getAttempt(id)?.code ?? exercise.start);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [open, setOpen] = useState(false);
  const output = useRef<HTMLDivElement>(null);
  const engine = useEngine(exercise.language);
  const name = engineName(exercise.language);

  // Kept shortly after the last key, so a closed tab loses nothing worth typing again.
  useEffect(() => {
    if (code === (getAttempt(id)?.code ?? exercise.start)) return;
    const timer = window.setTimeout(() => saveAttempt(id, code), 400);
    return () => window.clearTimeout(timer);
  }, [code, id, exercise.start]);

  const change = (next: string) => {
    setCode(next);
    // The engine starts while the reader types, so the first run has less to wait for.
    warmUp(exercise.language).catch(() => {});
  };

  const run = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    const next = await runCode(exercise, code);
    setResult(next);
    setBusy(false);
    saveAttempt(id, code, next.solved);
    requestAnimationFrame(() => {
      const box = output.current?.getBoundingClientRect();
      if (box && box.top > window.innerHeight * 0.75) output.current!.scrollIntoView({ block: 'center' });
    });
  };

  const reset = () => {
    if (code !== exercise.start && !window.confirm('Put the first lines back? Your code goes.')) return;
    setCode(exercise.start);
    setResult(null);
  };

  const list = platform.exercises;
  const next = list[list.findIndex((item) => item.id === exercise.id) + 1];
  const topic = findTopic(exercise.topic)?.topic;

  return (
    <div className="exercise mt-8">
      <div className="exercise__task">
        <div className={prose}>
          <Suspense fallback={exercise.ask.trim().split(/\n{2,}/).map((part) => <p key={part}><InlineCode text={part} /></p>)}>
            <Markdown source={exercise.ask} />
          </Suspense>
        </div>
        {exercise.language === 'sql' ? (
          <>
            <section className="mt-8">
              <h2 className="exercise__heading">The tables</h2>
              {exercise.tables.map((table) => (
                <TableOfRows key={table.name} table={table} />
              ))}
              {exercise.setup && <SetupNote code={exercise.setup} />}
            </section>
            <section className="mt-8">
              <h2 className="exercise__heading">{exercise.look ? 'What should be there afterwards' : 'What should come out'}</h2>
              <RowsTable rows={exercise.result} />
              <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">It's checked with other rows too, so work it out from the rule and not from these rows.</p>
            </section>
          </>
        ) : (
          <section className="mt-8">
            <h2 className="exercise__heading">Examples</h2>
            {exercise.tests.slice(0, exercise.examples).map((test) => (
              <Example key={test.name} test={test} />
            ))}
          </section>
        )}
      </div>

      <div className="exercise__work">
        <h2 className="sr-only">Your code</h2>
        <CodeEditor language={exercise.language} value={code} onChange={change} onRun={run} errorLine={result?.error?.line} label={`Your ${exercise.language === 'sql' ? 'SQL' : 'Python'}`} />
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className={`${result?.solved ? secondaryButton : primaryButton} flex-1 sm:flex-none sm:px-10`} onClick={run} disabled={busy}>
            {busy ? (engine === 'ready' ? 'Running' : `Starting ${name}`) : 'Run and check'}
          </button>
          <button type="button" className={quietButton} onClick={reset}>
            Start again
          </button>
          <span className="hidden text-sm text-slate-500 dark:text-slate-400 lg:inline">or Ctrl and Enter, on a Mac ⌘ and Enter</span>
        </div>
        {engine !== 'ready' && !result && (
          <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">
            {name} runs in your browser. The first run downloads it, about {engineSize(exercise.language)} MB, and later ones don't.
          </p>
        )}
        <p className="sr-only" role="status">
          {result && !busy && (result.solved ? "That's right" : result.error ? "It didn't run to the end" : `Not there yet. ${result.note ?? ''}`)}
        </p>
        <div ref={output} className="mt-6 scroll-mt-24">
          {result && !busy && (
            <RunOutput exercise={exercise} result={result}>
              {result.solved && (
                <div className="mt-4 flex flex-wrap gap-3">
                  {next && (
                    <Link to={exercisePath(platform.id, next.id)} className={primaryButton}>
                      Next: {next.title} <ChevronRight width={18} height={18} />
                    </Link>
                  )}
                </div>
              )}
            </RunOutput>
          )}
        </div>
      </div>

      <div className="exercise__help">
        <Hints hints={exercise.hints} />
        <details className="help" open={open || Boolean(result?.solved)} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>{result?.solved ? 'Compare with our answer' : 'Show the answer'}</summary>
          <div className={`${prose} pb-6`}>
            <Suspense fallback={null}>
              <Markdown source={`\`\`\`${exercise.language}\n${exercise.solution}\n\`\`\`\n\n${exercise.why}`} />
            </Suspense>
          </div>
        </details>
        {topic && (
          <p className="mt-6 leading-relaxed text-slate-600 dark:text-slate-400">
            Read about it:{' '}
            <Link to={`/${topic.id}`} className="text-link">
              {topic.title}
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}

function SetupNote({ code }: { code: string }): ReactNode {
  return (
    <>
      <p className="mt-5 text-[0.9375rem] text-slate-600 dark:text-slate-400">Then this runs:</p>
      <pre className="printed">{code.trim()}</pre>
    </>
  );
}

function Example({ test }: { test: PythonTest }) {
  return (
    <div className="mt-4">
      <p className="text-[0.9375rem] text-slate-600 dark:text-slate-400">
        <InlineCode text={test.name} />
      </p>
      <pre className="printed">
        {test.before && `${test.before.trimEnd()}\n`}
        {test.call}
        {'\n'}
        <b>{test.raises ? `raises ${test.raises}` : `→ ${test.gives}`}</b>
      </pre>
    </div>
  );
}

/** One hint at a time, each a little closer to the answer. */
function Hints({ hints }: { hints: string[] }) {
  const [shown, setShown] = useState(0);
  return (
    <section aria-label="Hints">
      {shown > 0 && (
        <ol className="space-y-3">
          {hints.slice(0, shown).map((hint, index) => (
            <li key={hint} className="leading-relaxed text-slate-700 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-slate-100">Hint {index + 1}.</span> <InlineCode text={hint} />
            </li>
          ))}
        </ol>
      )}
      {shown < hints.length && (
        <button type="button" className={`${secondaryButton} ${shown ? 'mt-4' : ''}`} onClick={() => setShown(shown + 1)}>
          {shown ? 'One more hint' : 'Give me a hint'}
        </button>
      )}
    </section>
  );
}
