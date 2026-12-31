import type { ReactNode } from 'react';
import { findPlatform, findTopic, platforms } from '../content';
import { plural, today } from '../lib/day';
import { Link } from '../lib/router';
import { dueCards, useDrill, useLastRead, useMock, useQuick } from '../lib/storage';
import { MIX, useFollowedTracks, useOpenCase, useOpenExercise, useOpenSteps } from '../lib/today';
import { casePath } from '../content/cases';
import { exercisePath } from './ExerciseLinks';
import { ChevronRight } from './Icons';
import { useMyView } from './MyPath';
import { SavedLine } from './Save';
import { TrackBadge } from './TrackBadge';
import { primaryButton, secondaryButton } from './ui';
import { Week } from './Week';

const ROWS = 5;

const dateLine = () => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** What the five-minute mix would hold now, in words. */
function useMix() {
  const quick = useQuick();
  const tracks = useFollowedTracks();
  const now = today();
  const due = Object.values(quick.cards).filter((card) => card.due > 0 && card.due <= now && platforms.some(({ id }) => card.topic.startsWith(`${id}/`))).length;
  const names = new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(tracks.map((track) => track.name));
  return { due, names, tracks };
}

/** For a returning reader without an interview date: takes the place of the banner. */
export function TodayCard() {
  const { due, names } = useMix();
  return (
    <section className="grid items-start gap-x-16 gap-y-12 pt-12 sm:pt-16 lg:grid-cols-2" aria-labelledby="today-title">
      <div>
        <p className="font-semibold text-slate-600 dark:text-slate-300">{dateLine()}</p>
        <h1 id="today-title" className="mt-4 text-[2.75rem] font-semibold leading-[1.05] tracking-tight text-slate-900 dark:text-slate-100 sm:text-[3.5rem]">
          {due > 0 ? `${plural(due, 'question is', 'questions are')} back today` : 'Five minutes today?'}
        </h1>
        <p className="lede mt-4">
          {due > 0 ? 'You have seen them before. Get them right now, and they stay away longer.' : `${MIX} quick questions from ${names || 'the guide'}, marked at once.`}
        </p>
        <Link to="/today" className={`${primaryButton} mt-7 w-full sm:w-auto`}>
          Start the five-minute mix
        </Link>
        <Week className="mt-10" />
      </div>
      <NextRows />
    </section>
  );
}

/** Under the list of an interview plan: the same week, mix and places to go on, without competing with the plan. */
export function TodayExtras() {
  const { due, names } = useMix();
  return (
    <section className="mt-14 grid items-start gap-x-16 gap-y-12 border-t border-slate-200 pt-10 dark:border-slate-800 lg:grid-cols-2" aria-label="Besides the plan">
      <div>
        <Week />
        <p className="mt-8 leading-relaxed text-slate-700 dark:text-slate-300">
          Five minutes left? {MIX} quick questions from {names}
          {due > 0 && ', the ones that are back today first'}.
        </p>
        <Link to="/today" className={`${secondaryButton} mt-4 w-full sm:w-auto`}>
          Start the five-minute mix
        </Link>
      </div>
      <NextRows />
    </section>
  );
}

/** Where the reader stopped, one line for each place, the most useful first. */
function NextRows() {
  const drill = useDrill();
  const lastRead = useLastRead();
  const steps = useOpenSteps();
  const code = useOpenExercise();
  const story = useOpenCase();
  const { view } = useMyView();
  const mock = useMock();
  const interview = findPlatform(mock?.track);
  const spoken = platforms.map((platform) => ({ platform, count: dueCards(drill, platform.id).length })).filter(({ count }) => count > 0);
  const most = spoken.sort((a, b) => b.count - a.count)[0];
  const rows: { key: string; to: string; badge: ReactNode; title: string; note: string }[] = [];
  const add = (key: string, id: string, note: string) => {
    const ref = findTopic(id);
    if (ref && rows.length < ROWS && !rows.some((row) => row.key === id)) rows.push({ key, to: `/${id}`, badge: <TrackBadge platform={ref.platform} size="sm" />, title: ref.topic.title, note });
  };
  if (mock && mock.phase !== 'done' && interview) rows.push({ key: 'mock', to: `/${interview.id}/mock`, badge: <TrackBadge platform={interview} size="sm" />, title: `${interview.name} mock interview`, note: mock.phase === 'talk' ? `Open at question ${mock.at + 1} of ${mock.items.length}` : 'Your answers are waiting to be checked' });
  if (steps) add(steps.ref.topic.id, steps.ref.topic.id, steps.step === steps.of ? 'Only the last part is left' : `Step ${steps.step + 1} of ${steps.of}`);
  if (code) rows.push({ key: 'exercise', to: exercisePath(code.platform.id, code.exercise.id), badge: <TrackBadge platform={code.platform} size="sm" />, title: code.exercise.title, note: 'Exercise, your code is kept' });
  const home = findPlatform(story?.tracks[0]);
  if (story && home) rows.push({ key: 'case', to: casePath(story.id), badge: <TrackBadge platform={home} size="sm" />, title: story.title, note: 'Case, your way is kept' });
  if (view?.next) add(view.next.topic.id, view.next.topic.id, `Next on your career path, stage ${view.current?.number} of ${view.stages.length}`);
  if (most) rows.push({ key: 'spoken', to: `/${most.platform.id}/drill?set=due`, badge: <TrackBadge platform={most.platform} size="sm" />, title: `Say ${plural(most.count, 'answer')} out loud again`, note: `${most.platform.name}, back from an earlier round` });
  for (const id of Object.values(lastRead).reverse()) {
    const ref = findTopic(id);
    if (ref) add(id, id, `${ref.platform.name}, ${ref.section.title}`);
  }
  if (!rows.length) return <div><SavedLine /></div>;
  return (
    <div>
      <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Pick up where you stopped</h2>
      <ul className="mt-4 border-b border-slate-200 dark:border-slate-800">
        {rows.map((row) => (
          <li key={row.key} className="border-t border-slate-200 dark:border-slate-800">
            <Link to={row.to} className="group flex items-center gap-4 py-4">
              {row.badge}
              <span className="min-w-0 flex-1">
                <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{row.title}</span>
                <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{row.note}</span>
              </span>
              <ChevronRight className="shrink-0 text-slate-400" />
            </Link>
          </li>
        ))}
      </ul>
      <SavedLine />
    </div>
  );
}
