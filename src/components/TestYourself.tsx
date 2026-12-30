import type { TopicRef } from '../content/types';
import { plural } from '../lib/day';
import { Link } from '../lib/router';
import { topicScore } from '../lib/score';
import { useDrill, useQuick } from '../lib/storage';
import { CheckIcon } from './Icons';
import { Stars } from './Stars';
import { primaryButton, secondaryButton } from './ui';

/** At the end of a topic: its stars, what each one asks for, and the two ways to earn them. */
export function TestYourself({ refInfo: { platform, topic } }: { refInfo: TopicRef }) {
  const score = topicScore(platform, topic.id, useDrill(), useQuick());
  if (!score) return null;
  const of = topic.id.slice(platform.id.length + 1);
  return (
    <section className="card no-print mt-8 p-5 sm:p-6" aria-labelledby="test-yourself">
      <div className="flex items-center justify-between gap-4">
        <h2 id="test-yourself" className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Test yourself
        </h2>
        <Stars count={score.stars} size={24} />
      </div>
      <ul className="mt-3 space-y-1.5">
        {score.steps.map(({ label, done, of: all }) => (
          <li key={label} className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${done >= all ? 'bg-emerald-600 text-white' : 'border-2 border-slate-300 dark:border-slate-600'}`}>
              {done >= all && <CheckIcon width={12} height={12} strokeWidth={4} aria-hidden="true" />}
            </span>
            <span className="flex-1">
              {label}
              {done >= all && <span className="sr-only"> (done)</span>}
            </span>
            {all > 1 && (
              <span className="text-sm tabular-nums text-slate-600 dark:text-slate-400">
                {Math.min(done, all)} of {all}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        {score.quick > 0 && (
          <Link to={`/${platform.id}/drill?quiz=topic&of=${of}`} className={primaryButton}>
            {plural(score.quick, 'quick question')}
          </Link>
        )}
        <Link to={`/${platform.id}/drill?set=topic&of=${of}`} className={score.quick > 0 ? secondaryButton : primaryButton}>
          Say it out loud
        </Link>
      </div>
    </section>
  );
}
