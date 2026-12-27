/** @jsxRuntime automatic */
// The build renders this file too, outside the app: see plugins/pages.tsx.
import { Fragment, type ButtonHTMLAttributes, type ReactNode } from 'react';

/** Text with `code` spans, for question titles outside the Markdown renderer. */
export function InlineCode({ text }: { text: string }) {
  return text
    .split(/(`[^`]+`)/)
    .map((part, index) =>
      part.startsWith('`') && part.length > 2 ? (
        <code key={index} className="break-words rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[0.88em] font-medium dark:bg-slate-800">
          {/* Long names may break after a dot or a bracket, which reads better than in the middle of a word. */}
          {part
            .slice(1, -1)
            .split(/(?<=[._(/])(?=\w)/)
            .map((piece, at) => (
              <Fragment key={at}>
                {at > 0 && <wbr />}
                {piece}
              </Fragment>
            ))}
        </code>
      ) : (
        part.replace(/\*\*?([^*]+)\*\*?/g, '$1')
      ),
    );
}

export const primaryButton =
  'guide-primary-action inline-flex min-h-12 items-center justify-center gap-1.5 rounded-xl bg-brand-600 px-5 py-3 font-bold text-white transition-colors hover:bg-brand-700 disabled:opacity-50 dark:bg-brand-500 dark:hover:bg-brand-400';
export const secondaryButton =
  'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-5 py-3 font-bold text-slate-800 transition-colors hover:border-slate-400 disabled:opacity-50 dark:border-slate-700 dark:bg-panel-dark dark:text-slate-100 dark:hover:border-slate-500';
export const quietButton =
  'inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';

export function Choice({ active, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...rest}
      className={`form-choice min-h-11 rounded-xl border px-4 py-2 text-sm font-bold transition-colors ${
        active
          ? 'border-brand-600 bg-brand-600 text-white dark:border-brand-500 dark:bg-brand-500'
          : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-500'
      }`}
    >
      {children}
    </button>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div
      className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
    >
      <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${max ? (value / max) * 100 : 0}%` }} />
    </div>
  );
}

export function MustKnowChip({ children = 'Must know' }: { children?: ReactNode }) {
  return <span className="chip bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">★ {children}</span>;
}
