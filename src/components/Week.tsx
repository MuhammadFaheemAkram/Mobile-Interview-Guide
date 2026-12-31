import { plural, today } from '../lib/day';
import { useWeek } from '../lib/today';
import { CheckIcon } from './Icons';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** The days of this week on which the reader practised. It counts what is there and says nothing about what isn't. */
export function Week({ className = '' }: { className?: string }) {
  const week = useWeek();
  const count = week.filter(({ practised }) => practised).length;
  return (
    <section className={className} aria-label="This week">
      <p className="text-[0.9375rem] font-semibold text-slate-700 dark:text-slate-300">{count ? `${plural(count, 'day')} practised this week` : 'This week starts with your first answer'}</p>
      <ol className="mt-3 flex gap-2">
        {week.map(({ day, practised }, index) => (
          <li key={day} className="flex flex-col items-center gap-1.5">
            <span className={`flex h-8 w-8 items-center justify-center rounded-full ${practised ? 'bg-emerald-700 text-white' : day === today() ? 'border-2 border-slate-500 dark:border-slate-400' : 'border border-slate-300 dark:border-slate-700'}`}>
              {practised && <CheckIcon width={15} height={15} strokeWidth={3.5} aria-hidden="true" />}
            </span>
            <span className={`text-sm ${day === today() ? 'font-semibold text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400'}`} aria-hidden="true">
              {DAYS[index][0]}
            </span>
            <span className="sr-only">
              {DAYS[index]}
              {practised ? ', practised' : ''}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
