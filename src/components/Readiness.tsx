import type { Platform } from '../content/types';
import { plural } from '../lib/day';
import { QUICK_SHARE, readiness, readinessWords, SPOKEN_SHARE, type Readiness } from '../lib/score';
import { useDrill, useQuick } from '../lib/storage';

export function useReadiness(platform: Platform): Readiness {
  return readiness(platform, useDrill(), useQuick());
}

/** The score as a ring with its number inside. */
export function ReadinessRing({ score, size = 104, label = 'Readiness' }: { score: number; size?: number; label?: string }) {
  const length = 2 * Math.PI * 42;
  return (
    <span className="readiness-ring" style={{ width: size, height: size }} role="img" aria-label={`${label} ${score} of 100`}>
      <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
        <circle cx="50" cy="50" r="42" className="readiness-ring__track" />
        {score > 0 && <circle cx="50" cy="50" r="42" className="readiness-ring__value"  strokeDasharray={length} strokeDashoffset={length * (1 - score / 100)} />}
      </svg>
      <span className="readiness-ring__number" style={size < 80 ? { fontSize: size * 0.3 } : undefined} aria-hidden="true">
        {score}
      </span>
    </span>
  );
}

function Part({ name, value, of, text }: { name: string; value: number; of: number; text: string }) {
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <dt className="font-semibold text-slate-900 dark:text-slate-100">{name}</dt>
        <dd className="text-sm tabular-nums text-slate-600 dark:text-slate-400">{text}</dd>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
        <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${of ? (value / of) * 100 : 0}%` }} />
      </div>
    </div>
  );
}

/** How far the reader is with one track, in two parts, and how that is counted. */
export function ReadinessPanel({ platform, className = '' }: { platform: Platform; className?: string }) {
  const result = useReadiness(platform);
  const { score, quick, spoken, stars, starsOf } = result;
  return (
    <section className={`card p-5 sm:p-6 ${className}`} aria-labelledby="readiness">
      <div className="flex items-center gap-5 max-[300px]:flex-wrap">
        <ReadinessRing score={score} />
        <div className="min-w-0">
          <h2 id="readiness" className="text-xl font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100">
            {platform.name} readiness
          </h2>
          <p className="mt-1 leading-snug text-slate-600 dark:text-slate-300">{readinessWords(result)}</p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {stars} of {plural(starsOf, 'star')}
          </p>
        </div>
      </div>
      <dl className="mt-5 grid gap-4 sm:grid-cols-2 sm:gap-6">
        {quick.of > 0 && <Part name="Quick questions" value={quick.right} of={quick.of} text={`${quick.right} of ${quick.of} right`} />}
        <Part name="Said out loud" value={spoken.sum} of={spoken.of} text={`${spoken.answered} of ${spoken.of} answered`} />
      </dl>
      <details className="mt-4">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-brand-700 dark:text-brand-300">How this is counted</summary>
        <div className="space-y-2 pb-1 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          {quick.of > 0 && (
            <p>
              {QUICK_SHARE} points come from the quick questions, which the site marks. {SPOKEN_SHARE} come from the {spoken.of} critical questions you say out loud, because an interview offers no options.
            </p>
          )}
          <p>You score spoken answers yourself with a checklist, so that part is as honest as you are. Only your first try on a day counts.</p>
          <p>A topic has three stars. One for a first quick question right, one when all of them are right on two different days, and the last one for saying its critical questions out loud. A star goes out when a later answer is wrong.</p>
        </div>
      </details>
    </section>
  );
}
