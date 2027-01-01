import { ExerciseRow, exercisePath } from '../components/ExerciseLinks';
import { ChevronLeft } from '../components/Icons';
import { primaryButton, ProgressBar } from '../components/ui';
import type { Platform } from '../content/types';
import { usePageMeta } from '../lib/meta';
import { Link } from '../lib/router';
import { useAttempts } from '../lib/storage';
import { pageText } from '../site';

/** Every exercise of a track, under the skill it trains, the easy ones first. */
export function ExercisesPage({ platform }: { platform: Platform }) {
  const attempts = useAttempts();
  const list = platform.exercises;
  const text = pageText.exercises(platform.name, list.length);
  usePageMeta(`/${platform.id}/exercises`, text.title, text.description);
  const attempt = (id: string) => attempts[`${platform.id}/${id}`];
  const solved = list.filter(({ id }) => attempt(id)?.solved).length;
  const started = list.filter(({ id }) => attempt(id) && !attempt(id)!.solved).sort((a, b) => attempt(b.id)!.at - attempt(a.id)!.at)[0];
  const next = started ?? list.find(({ id }) => !attempt(id)?.solved);
  const parts = [...new Set(list.map(({ part }) => part))];
  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 sm:px-8 sm:pt-12">
      <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to={`/${platform.id}`} className="tap inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100">
          <ChevronLeft width={14} height={14} /> {platform.name}
        </Link>
      </nav>
      <h1 className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.625rem]">Write it and run it</h1>
      <p className="lede mt-3">Small tasks like the ones in a live round. Write the code here, run it, and see at once whether it's right, also for the cases that interviewers like to add.</p>
      {next && (
        <Link to={exercisePath(platform.id, next.id)} className={`${primaryButton} mt-6 w-full sm:w-auto`}>
          {started ? 'Go on with' : solved ? 'Next:' : 'Start with'} {next.title}
        </Link>
      )}
      <div className="mt-8">
        <p className="mb-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">
          {solved} of {list.length} solved
        </p>
        <ProgressBar value={solved} max={list.length} label="Exercises solved" />
      </div>
      {parts.map((part) => (
        <section key={part} className="mt-12">
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{part}</h2>
          <ul className="mt-4 border-b border-slate-200 dark:border-slate-800">
            {list
              .filter((exercise) => exercise.part === part)
              .map((exercise) => (
                <ExerciseRow key={exercise.id} track={platform.id} exercise={exercise} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
