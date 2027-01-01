import { platforms, topicsOf } from '../content';
import type { Platform } from '../content/types';
import { plural } from '../lib/day';
import { Link } from '../lib/router';
import { readiness, readinessWords } from '../lib/score';
import { useAttempts, useDone, useDrill, useQuick } from '../lib/storage';
import { weakSections } from '../lib/weak';
import { ReadinessRing } from './Readiness';

const WEAK_IN_ROW = 2;

/** Every track the reader has started: readiness, stars, finished topics and weak spots, in one list. */
export function TrackProgress() {
  const done = useDone();
  const drill = useDrill();
  const quick = useQuick();
  const attempts = useAttempts();
  const topics = new Set([...Object.keys(done), ...Object.keys(attempts), ...[drill, quick].flatMap(({ cards }) => Object.values(cards).map((card) => card.topic))].map((id) => id.split('/')[0]));
  const ready = platforms.filter((platform) => platform.critical.length > 0);
  const started = ready.filter((platform) => topics.has(platform.id)).map((platform) => ({ platform, result: readiness(platform, drill, quick) }));
  if (!started.length) return null;
  started.sort((a, b) => b.result.score - a.result.score);
  const other = ready.filter((platform) => !topics.has(platform.id));
  return (
    <section className="mt-12" aria-labelledby="by-track">
      <h2 id="by-track" className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        By track
      </h2>
      <ul className="mt-5 border-b border-slate-200 dark:border-slate-800">
        {started.map(({ platform, result }) => (
          <TrackRow key={platform.id} platform={platform} result={result} />
        ))}
      </ul>
      {other.length > 0 && (
        <p className="mt-4 leading-relaxed text-slate-600 dark:text-slate-400">
          Not started:{' '}
          {other.map((platform, index) => (
            <span key={platform.id}>
              <Link to={`/${platform.id}`} className="text-link">
                {platform.name}
              </Link>
              {index < other.length - 1 ? ', ' : '.'}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

function TrackRow({ platform, result }: { platform: Platform; result: ReturnType<typeof readiness> }) {
  const done = useDone();
  const list = topicsOf(platform);
  const finished = list.filter(({ topic }) => done[topic.id]).length;
  const attempts = useAttempts();
  const solved = platform.exercises.filter(({ id }) => attempts[`${platform.id}/${id}`]?.solved).length;
  const weak = weakSections(platform, useDrill(), useQuick()).slice(0, WEAK_IN_ROW);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1 border-t border-slate-200 py-6 dark:border-slate-800">
      <ReadinessRing score={result.score} size={72} />
      <div className="min-w-0">
        <h3 className="text-lg font-semibold leading-snug text-slate-900 dark:text-slate-100">
          <Link to={`/${platform.id}`} className="tap hover:text-brand-700 dark:hover:text-brand-300">
            {platform.name}
          </Link>
        </h3>
        <p className="mt-0.5 text-slate-700 dark:text-slate-300">{readinessWords(result)}</p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {result.stars} of {plural(result.starsOf, 'star')}, {finished} of {plural(list.length, 'topic')} done{platform.exercises.length > 0 && `, ${solved} of ${plural(platform.exercises.length, 'exercise')} solved`}
        </p>
        {weak.length > 0 ? (
          <p className="mt-3 leading-relaxed text-slate-700 dark:text-slate-300">
            Weak spots:{' '}
            {weak.map(({ section }, index) => (
              <span key={section.id}>
                <Link to={`/${section.id}`} className="text-link">
                  {section.title}
                </Link>
                {index < weak.length - 1 ? ', ' : '. '}
              </span>
            ))}
            <Link to={`/${platform.id}/drill?quiz=weak`} className="text-link">
              Quiz them
            </Link>
          </p>
        ) : (
          <p className="mt-3">
            <Link to={`/${platform.id}/drill`} className="text-link tap">
              Quick drill
            </Link>
          </p>
        )}
      </div>
    </li>
  );
}
