import { Link } from '../lib/router';

export function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-6 py-24 text-center">
      <p className="text-sm font-semibold uppercase tracking-wider text-brand-600 dark:text-brand-300">Not found</p>
      <h1 className="mt-3 text-3xl font-semibold text-slate-900 dark:text-slate-100">This page doesn't exist.</h1>
      <p className="mt-3 text-slate-600 dark:text-slate-400">It may have moved when the guide was reorganised.</p>
      <Link to="/" className="mt-8 inline-block rounded-xl bg-slate-900 px-5 py-3 font-semibold text-white dark:bg-panel dark:text-slate-900">
        Go to the start
      </Link>
    </div>
  );
}
