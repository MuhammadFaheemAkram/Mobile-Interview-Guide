import { cases, comparisons, paths } from '../content';
import { Link } from '../lib/router';
import { pageText, SITE_NAME } from '../site';

/** The same few ways on at the end of every page, apart from the drill, a case, the mock interview and the timed round. */
export function Footer() {
  return (
    <footer className="site-footer no-print">
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-7" aria-label="More of the guide">
        <Link to="/" className="mr-auto font-semibold text-slate-900 dark:text-slate-100 max-sm:w-full">
          {SITE_NAME}
        </Link>
        <Link to="/plan">Interview plan</Link>
        <Link to="/mock">Mock interview</Link>
        {cases.length > 0 && <Link to="/cases">Cases to solve</Link>}
        {paths.length > 0 && <Link to="/paths">{pageText.paths.title}</Link>}
        {comparisons.length > 0 && <Link to="/compare">Compare platforms</Link>}
        <Link to="/progress">Your progress</Link>
      </nav>
    </footer>
  );
}
