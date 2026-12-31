import { cases, findPlatform } from '../content';
import { CASE_LEVELS, casePath, type CaseSummary } from '../content/cases';
import type { TopicRef } from '../content/types';
import { Link } from '../lib/router';
import { useCases } from '../lib/storage';
import { CheckIcon } from './Icons';

/** One case in a list: solved or not, its name, how hard and how long. */
export function CaseRow({ item, full }: { item: CaseSummary; full?: boolean }) {
  const way = useCases()[item.id];
  const open = way && way.picks.length > 0 && !way.ended;
  return (
    <li className="border-t border-slate-200 dark:border-slate-800">
      <Link to={casePath(item.id)} className="group flex min-h-14 gap-3.5 py-4">
        <span className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${way?.solved ? 'bg-emerald-700 text-white' : 'border border-slate-400 dark:border-slate-500'}`}>
          {way?.solved && <CheckIcon width={12} height={12} strokeWidth={3.5} aria-hidden="true" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[1.0625rem] font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">
            {item.title}
            {way?.solved && <span className="sr-only"> (solved)</span>}
          </span>
          <span className="mt-1 block leading-relaxed text-slate-600 dark:text-slate-300">{item.summary}</span>
          <span className="mt-1 block text-sm text-slate-500 dark:text-slate-400">
            {full && `${item.tracks.map((track) => findPlatform(track)?.name).join(', ')}. `}
            {CASE_LEVELS[item.level]}, about {item.minutes} min{open && '. Started, your way is kept'}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** At the end of a topic: the cases that use what it teaches. */
export function TopicCases({ refInfo: { topic } }: { refInfo: TopicRef }) {
  const list = cases.filter(({ topics }) => topics.includes(topic.id));
  if (!list.length) return null;
  return (
    <section className="no-print mt-10" aria-labelledby="solve-it">
      <h2 id="solve-it" className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        What would you do next?
      </h2>
      <p className="mt-1 text-slate-600 dark:text-slate-400">Something breaks, and you choose what to look at. This topic helps.</p>
      <ul className="mt-4 border-b border-slate-200 dark:border-slate-800">
        {list.map((item) => (
          <CaseRow key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}
