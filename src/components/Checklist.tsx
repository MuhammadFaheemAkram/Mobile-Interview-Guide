import type { DrillResult } from '../lib/storage';
import { CheckIcon } from './Icons';
import { InlineCode } from './ui';

/** The points of a strong answer, to tick after speaking. */
export function Checklist({ points, ticked, onToggle, keys = true }: { points: string[]; ticked: number[]; onToggle: (index: number) => void; /** Whether the page also listens to the number keys. */ keys?: boolean }) {
  return (
    <section aria-labelledby="checklist">
      <h2 id="checklist" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        Which of these did you say?
      </h2>
      <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">Be strict: an interviewer only counts what they heard.</p>
      <ul className="card mt-3 divide-y divide-slate-100 dark:divide-slate-800">
        {points.map((point, index) => {
          const on = ticked.includes(index);
          return (
            <li key={point}>
              <button type="button" role="checkbox" aria-checked={on} aria-keyshortcuts={keys ? String(index + 1) : undefined} onClick={() => onToggle(index)} className="flex min-h-14 w-full items-center gap-3.5 px-4 py-3 text-left sm:px-5">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${on ? 'bg-emerald-600 text-white' : 'border-2 border-slate-400 dark:border-slate-500'}`}>
                  {on && <CheckIcon width={16} height={16} strokeWidth={3.5} />}
                </span>
                <span className="min-w-0 flex-1 leading-snug text-slate-800 dark:text-slate-200">
                  <InlineCode text={point} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export const RATE_TONES: Record<DrillResult, string> = {
  missed: 'bg-rose-100 text-rose-900 hover:bg-rose-200 dark:bg-rose-900/60 dark:text-rose-50 dark:hover:bg-rose-900',
  almost: 'bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-900/60 dark:text-amber-50 dark:hover:bg-amber-900',
  got: 'bg-emerald-100 text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-900/60 dark:text-emerald-50 dark:hover:bg-emerald-900',
};

export function RateButton({ tone, shortcut, onClick, children }: { tone: DrillResult; shortcut: string; onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} aria-keyshortcuts={shortcut} className={`min-h-14 rounded-xl px-2 text-base font-semibold transition-colors ${RATE_TONES[tone]}`}>
      {children}
    </button>
  );
}
