import { useRef, useState } from 'react';
import { findPath, findPlatform } from '../content';
import { TrackProgress } from '../components/TrackProgress';
import { primaryButton, secondaryButton } from '../components/ui';
import { Week } from '../components/Week';
import { dayLabel, dayOf, isoDay, plural, today } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { Link } from '../lib/router';
import { isStarted, isTold } from '../content/stories';
import { ChevronRight } from '../components/Icons';
import { pageText } from '../site';
import { createBackup, readBackup, restoreBackup, useAttempts, useBuilds, useCases, useDone, useDrill, useMyPath, usePlan, useQuick, useMocks, useRounds, useSaved, useStories, type Backup } from '../lib/storage';

function describe(backup: Pick<Backup, 'done' | 'drill' | 'quiz' | 'plan' | 'rounds' | 'mocks' | 'path' | 'builds' | 'code' | 'cases' | 'saved' | 'stories'>): string {
  const parts = [plural(Object.keys(backup.done).length, 'topic') + ' done', plural(Object.keys(backup.drill.cards).length, 'spoken answer')];
  const marked = Object.keys(backup.quiz?.cards ?? {}).length;
  if (marked) parts.push(plural(marked, 'quiz answer'));
  const coded = Object.keys(backup.code ?? {}).length;
  if (coded) parts.push(plural(coded, 'exercise'));
  const walked = Object.keys(backup.cases ?? {}).length;
  if (walked) parts.push(plural(walked, 'case'));
  const practised = Object.values(backup.rounds ?? {}).reduce((sum, list) => sum + list.length, 0);
  if (practised) parts.push(plural(practised, 'design round'));
  const interviews = Object.values(backup.mocks ?? {}).reduce((sum, list) => sum + list.length, 0);
  if (interviews) parts.push(plural(interviews, 'mock interview'));
  const projects = Object.keys(backup.builds ?? {}).length;
  if (projects) parts.push(plural(projects, 'project'));
  const kept = Object.keys(backup.saved ?? {}).length;
  if (kept) parts.push(`${kept.toLocaleString()} saved for later`);
  const told = Object.values(backup.stories ?? {}).filter(isStarted).length;
  if (told) parts.push(told === 1 ? 'one story of yours' : `${told} stories of yours`);
  const path = findPath(backup.path?.slug);
  if (path) parts.push(`the path "${path.title}"`);
  const track = backup.plan ? findPlatform(backup.plan.track)?.name : undefined;
  if (backup.plan && track) parts.push(`a plan for ${track} on ${dayLabel(backup.plan.interview)}`);
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** Progress lives in this browser only, so this page moves it: to a new phone, a new address, or a safe place. */
export function ProgressPage() {
  usePageMeta('/progress', pageText.progress.title, pageText.progress.description);
  const done = useDone();
  const drill = useDrill();
  const quiz = useQuick();
  const plan = usePlan();
  const rounds = useRounds();
  const mocks = useMocks();
  const path = useMyPath();
  const builds = useBuilds();
  const code = useAttempts();
  const cases = useCases();
  const saved = useSaved();
  const stories = useStories();
  const input = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<Backup | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const empty = Object.keys(done).length === 0 && Object.keys(drill.cards).length === 0 && Object.keys(quiz.cards).length === 0 && Object.keys(rounds).length === 0 && Object.keys(mocks).length === 0 && Object.keys(builds).length === 0 && Object.keys(code).length === 0 && Object.keys(cases).length === 0 && Object.keys(saved).length === 0 && !Object.values(stories).some(isStarted) && !plan && !path;

  const save = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(createBackup())], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `interview-guide-progress-${isoDay(today())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setMessage({ ok: true, text: `Saved as ${link.download}. Look in your downloads.` });
  };

  const choose = async (file: File | undefined) => {
    setMessage(null);
    setFound(null);
    if (!file) return;
    // A backup is a few hundred kilobytes at most.
    const backup = file.size < 20_000_000 ? readBackup(await file.text()) : null;
    if (backup) setFound(backup);
    else setMessage({ ok: false, text: "This file doesn't hold saved progress. Pick the file whose name starts with interview-guide-progress." });
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.625rem]">Your progress</h1>
      {empty ? <p className="mt-3 lede">Answer a few questions or finish a topic, and your stars, readiness and weak spots show here.</p> : <Week className="mt-6" />}
      <TrackProgress />

      <h2 className="mt-14 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">Written by you</h2>
      <ul className="mt-3 border-b border-slate-200 dark:border-slate-800">
        {[
          ['/saved', pageText.saved.title, Object.keys(saved).length ? `${plural(Object.keys(saved).length, 'page or question', 'pages and questions')}, with your notes` : 'Pages and questions to come back to, with a note'],
          ['/stories', 'Your own stories', Object.values(stories).some(isTold) ? `${Object.values(stories).filter(isTold).length} of 6 written` : 'Six true stories for the behavioural round'],
        ].map(([to, title, note]) => (
          <li key={to} className="border-t border-slate-200 dark:border-slate-800">
            <Link to={to} className="group flex min-h-14 items-center gap-4 py-3.5">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{title}</span>
                <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{note}</span>
              </span>
              <ChevronRight className="shrink-0 text-slate-400" />
            </Link>
          </li>
        ))}
      </ul>

      <h2 className="mt-14 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">Keep it safe</h2>
      <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-300">
        There is no account. Your progress stays in this browser, so a new phone or a cleared browser starts empty. Save a copy now and then, and restore it anywhere.
      </p>
      <p className="mt-4 font-semibold text-slate-900 dark:text-slate-100">
        {empty ? 'Nothing to save on this device yet.' : `On this device: ${describe({ done, drill, quiz, plan, rounds, mocks, path, builds, code, cases, saved, stories })}.`}
      </p>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <section className="card flex flex-col p-5">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Save a copy</h3>
          <p className="mb-5 mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">Downloads one small file with your finished topics, quiz and drill answers, exercises, cases, design rounds, mock interview scores, saved pages, notes, stories, plan, career path and reading settings.</p>
          <button type="button" className={`${primaryButton} mt-auto`} disabled={empty} onClick={save}>
            Save progress
          </button>
        </section>
        <section className="card flex flex-col p-5">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Restore a copy</h3>
          <p className="mb-5 mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">Adds a saved file to what is here. Finished topics and answers from both are kept. Of a note or story that is in both, the newer one stays. There is one plan and one career path at a time, so the newer one stays.</p>
          <input ref={input} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => {
            void choose(event.target.files?.[0]);
            // So picking the same file again still counts as a change.
            event.target.value = '';
          }} />
          <button type="button" className={`${secondaryButton} mt-auto`} onClick={() => input.current?.click()}>
            Choose a file
          </button>
        </section>
      </div>

      <div aria-live="polite">
        {found && (
          <div className="card mt-4 border-brand-400 p-5 dark:border-brand-500">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              {found.savedAt && !Number.isNaN(Date.parse(found.savedAt)) ? `Saved on ${dayLabel(dayOf(Date.parse(found.savedAt)))}: ` : 'This file holds '}
              {describe(found)}.
            </p>
            {plan && found.plan && found.plan.created > plan.created && (
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Its plan is newer, so it takes the place of your plan for {findPlatform(plan.track)?.name ?? plan.track}.
              </p>
            )}
            {path && found.path && found.path.started > path.started && found.path.slug !== path.slug && (
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Its career path is newer, so it takes the place of "{findPath(path.slug)?.title ?? path.slug}".
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                className={primaryButton}
                onClick={() => {
                  restoreBackup(found);
                  setFound(null);
                  setMessage({ ok: true, text: 'Restored. Your progress is on this device now.' });
                }}
              >
                Restore it
              </button>
              <button type="button" className={secondaryButton} onClick={() => setFound(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {message && (
          <p
            className={`mt-4 rounded-xl px-4 py-3 font-semibold ${
              message.ok ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-100' : 'bg-rose-50 text-rose-900 dark:bg-rose-900/30 dark:text-rose-100'
            }`}
          >
            {message.text}
          </p>
        )}
      </div>
    </div>
  );
}
