import { findPath } from '../content';
import { duration } from '../lib/day';
import { usePathStages, viewPath } from '../lib/path';
import { Link } from '../lib/router';
import { useBuilds, useDone, useMyPath } from '../lib/storage';
import { ChevronRight } from './Icons';
import { primaryButton, ProgressBar, secondaryButton } from './ui';

export function useMyView() {
  const mine = useMyPath();
  const path = usePathStages(mine);
  const done = useDone();
  const builds = useBuilds();
  const from = path && mine && (path.from.includes(mine.from) ? mine.from : path.from[0]);
  return { mine, view: path && mine && from ? viewPath(path, { ...mine, from }, done, builds) : undefined };
}

/** On the home page: where the reader is on their path, and the next step. */
export function MyPathPanel({ quiet = false }: { /** When the page has its main button already. */ quiet?: boolean }) {
  const { mine, view } = useMyView();
  const path = findPath(mine?.slug);
  if (!path) return null;
  const to = `/paths/${path.slug}`;
  const { current, next } = view ?? {};
  const main = quiet ? secondaryButton : primaryButton;
  return (
    <section className="card mt-10 p-5 sm:mt-14 sm:p-8" aria-labelledby="my-path">
      <p className="label">Your career path</p>
      <h2 id="my-path" className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        <Link to={to} className="tap hover:text-brand-700 dark:hover:text-brand-300">
          {path.title}
        </Link>
      </h2>
      <div className="mt-4 max-w-xl">
        <ProgressBar value={view?.done ?? 0} max={view?.total ?? 1} label="Path progress" />
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          {!view
            ? 'Loading your progress…'
            : current
              ? `Stage ${current.number} of ${view.stages.length}: ${current.stage.title}${current.minutesLeft ? `, ${duration(current.minutesLeft)} of reading left` : ', the project is left'}`
              : 'Every stage is finished.'}
        </p>
      </div>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        {next ? (
          <Link to={`/${next.topic.id}`} className={main}>
            {view?.done ? 'Next' : 'Start'}: {next.topic.title}
          </Link>
        ) : (
          <Link to={to} className={main}>
            Open the path
          </Link>
        )}
        {next && (
          <Link to={to} className={secondaryButton}>
            See the whole path
          </Link>
        )}
      </div>
    </section>
  );
}

/** At the end of a topic that is on the reader's path: what comes next there. */
export function PathNext({ topicId }: { topicId: string }) {
  const { mine, view } = useMyView();
  const done = useDone();
  const stage = view?.stages.find((item) => !item.known && item.topics.some(({ topic }) => topic.id === topicId));
  if (!mine || !view || !stage) return null;
  const open = (item: typeof stage) => item.topics.find(({ topic }) => topic.id !== topicId && !done[topic.id]);
  const next = open(stage);
  // The topic itself may not be ticked yet, so the project comes up as soon as nothing else is open.
  const later = next ? undefined : view.stages.find((item) => item.number > stage.number && !item.known && open(item));
  return (
    <div className="mt-6 flex flex-col gap-3 rounded-2xl bg-slate-100 p-5 dark:bg-slate-900 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 font-semibold text-slate-700 dark:text-slate-300">
        {next ? (
          <>
            Next on your path: <span className="font-semibold text-slate-900 dark:text-slate-100">{next.topic.title}</span>
          </>
        ) : (
          <>
            That was the last open topic of stage {stage.number}, <span className="font-semibold text-slate-900 dark:text-slate-100">{stage.stage.title}</span>.
            {stage.stage.build ? ' Its project is next.' : later ? ` Stage ${later.number} is next.` : ''}
          </>
        )}
      </p>
      {next && (
        <Link to={`/${next.topic.id}`} className={primaryButton}>
          Go on <ChevronRight width={18} height={18} />
        </Link>
      )}
      <Link to={`/paths/${mine.slug}`} className={next ? secondaryButton : primaryButton}>
        See the path
      </Link>
    </div>
  );
}
