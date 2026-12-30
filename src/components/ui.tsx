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
  'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-xl border border-transparent bg-brand-700 px-5 py-3 font-semibold text-white transition-colors hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-brand-600 dark:hover:bg-brand-500';
export const secondaryButton =
  'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-panel px-5 py-3 font-semibold text-slate-800 transition-colors hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-panel-dark dark:text-slate-100 dark:hover:border-slate-500';
export const quietButton =
  'inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';

export function Choice({ active, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...rest}
      className={`min-h-11 rounded-xl border px-4 py-2 text-[0.9375rem] font-semibold transition-colors ${
        active
          ? 'border-brand-700 bg-brand-700 text-white dark:border-brand-600 dark:bg-brand-600'
          : 'border-slate-300 bg-panel text-slate-700 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-500'
      }`}
    >
      {children}
    </button>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div
      className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
    >
      <div className="h-full rounded-full bg-emerald-700 transition-all dark:bg-emerald-500" style={{ width: `${max ? (value / max) * 100 : 0}%` }} />
    </div>
  );
}

export function MustKnowChip({ children = 'Must know' }: { children?: ReactNode }) {
  return <span className="chip bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">◆ {children}</span>;
}

/** The mark behind the title of a must-know topic in a list. */
export function MustKnowMark() {
  return (
    <span className="ml-1.5 text-amber-700 dark:text-amber-400" title="Must know">
      <span aria-hidden="true">◆</span>
      <span className="sr-only"> (must know)</span>
    </span>
  );
}

/** A few options of which one holds, side by side. */
export function Segmented<T extends string>({ label, options, value, onChange, fill = false }: { label: string; options: { value: T; name: string; note?: string }[]; value: T; onChange: (value: T) => void; /** Shares the full width, for more than two options. */ fill?: boolean }) {
  return (
    <div className={`grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800 ${fill ? '' : 'w-full sm:w-auto sm:min-w-[19rem]'}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`min-h-11 rounded-lg px-2 py-2 text-[0.9375rem] font-semibold leading-tight transition-colors ${
            value === option.value
              ? 'bg-panel text-slate-900 ring-1 ring-slate-300 dark:bg-slate-950 dark:text-slate-100 dark:ring-slate-600'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
          }`}
        >
          {option.name}
          {option.note && <span className="ml-1.5 font-normal">{option.note}</span>}
        </button>
      ))}
    </div>
  );
}
