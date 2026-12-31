import { cases, comparisons, paths } from '../content';
import { Link } from '../lib/router';
import { pageText, SITE_NAME } from '../site';
import { PageFoot } from './PageFoot';

/** The same few ways on at the end of every page. A quiet page, such as the drill or a case, ends with its last line only. */
export function Footer({ quiet }: { quiet?: boolean }) {
  return (
    <footer className="site-footer no-print">
      <PageFoot />
      {!quiet && <Ways />}
    </footer>
  );
}

function Ways() {
  return (
    <nav className="mx-auto mt-4 flex max-w-6xl flex-wrap items-center gap-x-7" aria-label="More of the guide">
      <Link to="/" className="mr-auto font-semibold text-slate-900 dark:text-slate-100 max-sm:w-full">
        {SITE_NAME}
      </Link>
      <Link to="/plan">Interview plan</Link>
      <Link to="/mock">Mock interview</Link>
      {cases.length > 0 && <Link to="/cases">Cases to solve</Link>}
      {paths.length > 0 && <Link to="/paths">{pageText.paths.title}</Link>}
      {comparisons.length > 0 && <Link to="/compare">Compare platforms</Link>}
      <Link to="/stories">Your stories</Link>
      <Link to="/saved">Saved for later</Link>
      <Link to="/progress">Your progress</Link>
    </nav>
  );
}
