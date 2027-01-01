import type { Platform } from '../content/types';
import { plural } from '../lib/day';
import { Link } from '../lib/router';
import { useDrill, useQuick } from '../lib/storage';
import { WEAK_SHOWN, weakSections, type WeakSection } from '../lib/weak';
import { primaryButton, secondaryButton } from './ui';

/** The sections the reader keeps missing, with a quiz and a spoken drill for them. Shows nothing until there is something to say. */
export function WeakSpots({ platform, main = false, className = '' }: { platform: Platform; main?: boolean; className?: string }) {
  const drill = useDrill();
  const quick = useQuick();
  const weak = weakSections(platform, drill, quick).slice(0, WEAK_SHOWN);
  if (!weak.length) return null;
  return (
    <section className={`card p-5 ${className}`} aria-labelledby="weak-spots">
      <h2 id="weak-spots" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        Your weak spots
      </h2>
      <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">Where your first answers went wrong most often, in the quiz and out loud.</p>
      <ul className="mt-4 space-y-4">
        {weak.map((item) => (
          <WeakRow key={item.section.id} item={item} />
        ))}
      </ul>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <Link to={`/${platform.id}/drill?quiz=weak`} className={main ? primaryButton : secondaryButton}>
          Quiz {weak.length === 1 ? 'this section' : `these ${weak.length} sections`}
        </Link>
        <Link to={`/${platform.id}/drill?set=weak`} className={secondaryButton}>
          Say them out loud
        </Link>
      </div>
    </section>
  );
}

function WeakRow({ item: { section, missed, almost, got } }: { item: WeakSection }) {
  const total = missed + almost + got;
  const words = [missed && `${missed} missed`, almost && `${almost} almost`].filter(Boolean).join(', ');
  return (
    <li>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <Link to={`/${section.id}`} className="tap font-semibold text-slate-900 hover:text-brand-700 dark:text-slate-100 dark:hover:text-brand-300">
          {section.title}
        </Link>
        <span className="text-sm text-slate-600 dark:text-slate-400">
          {words} of {plural(total, 'answer')}
        </span>
      </div>
      <div className="mt-1.5 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {missed > 0 && <span className="bg-rose-500" style={{ flexGrow: missed }} />}
        {almost > 0 && <span className="bg-amber-400" style={{ flexGrow: almost }} />}
        {got > 0 && <span className="bg-emerald-500" style={{ flexGrow: got }} />}
      </div>
    </li>
  );
}
