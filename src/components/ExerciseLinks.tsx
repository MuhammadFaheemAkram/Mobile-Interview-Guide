import { LEVELS, type ExerciseSummary } from '../content/exercises';
import type { TopicRef } from '../content/types';
import { plural } from '../lib/day';
import { Link } from '../lib/router';
import { useAttempts } from '../lib/storage';
import { CheckIcon, ChevronRight } from './Icons';

export const exercisePath = (track: string, id: string) => `/${track}/exercises/${id}`;

/** One exercise in a list: solved or not, its name, how hard and how long. */
export function ExerciseRow({ track, exercise }: { track: string; exercise: ExerciseSummary }) {
  const attempt = useAttempts()[`${track}/${exercise.id}`];
  return (
    <li className="border-t border-slate-200 dark:border-slate-800">
      <Link to={exercisePath(track, exercise.id)} className="group flex min-h-14 items-center gap-3.5 py-3">
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${attempt?.solved ? 'bg-emerald-700 text-white' : 'border border-slate-400 dark:border-slate-500'}`}>
          {attempt?.solved && <CheckIcon width={12} height={12} strokeWidth={3.5} aria-hidden="true" />}
        </span>
        <span className="min-w-0 flex-1 font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">
          {exercise.title}
          {attempt?.solved && <span className="sr-only"> (solved)</span>}
          {attempt && !attempt.solved && <span className="block text-sm font-normal text-slate-600 dark:text-slate-400">Started, your code is kept</span>}
        </span>
        <span className="shrink-0 text-sm text-slate-600 dark:text-slate-400">
          {LEVELS[exercise.level]}, {exercise.minutes} min
        </span>
      </Link>
    </li>
  );
}

const SHOWN = 3;

/** At the end of a topic: its exercises, the ones still open first. */
export function TopicExercises({ refInfo: { platform, topic } }: { refInfo: TopicRef }) {
  const attempts = useAttempts();
  const list = platform.exercises.filter((exercise) => exercise.topic === topic.id);
  if (!list.length) return null;
  const solved = (exercise: ExerciseSummary) => (attempts[`${platform.id}/${exercise.id}`]?.solved ? 1 : 0);
  const shown = [...list].sort((a, b) => solved(a) - solved(b)).slice(0, SHOWN);
  return (
    <section className="no-print mt-10" aria-labelledby="write-it">
      <h2 id="write-it" className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        Write it yourself
      </h2>
      <p className="mt-1 text-slate-600 dark:text-slate-400">Your code runs on this site and is checked at once.</p>
      <ul className="mt-4 border-b border-slate-200 dark:border-slate-800">
        {shown.map((exercise) => (
          <ExerciseRow key={exercise.id} track={platform.id} exercise={exercise} />
        ))}
      </ul>
      {list.length > shown.length && (
        <Link to={`/${platform.id}/exercises`} className="mt-2 inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
          All {plural(list.length, 'exercise')} from this page <ChevronRight width={16} height={16} />
        </Link>
      )}
    </section>
  );
}
