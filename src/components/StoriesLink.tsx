import { Link } from '../lib/router';
import { useStories } from '../lib/storage';
import { isTold } from '../content/stories';
import { ChevronRight } from './Icons';

/** At the end of a page about behavioural questions: the reader's own stories. */
export function StoriesLink() {
  const told = Object.values(useStories()).filter(isTold).length;
  return (
    <section className="no-print mt-10" aria-labelledby="own-stories">
      <h2 id="own-stories" className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        Now with your own stories
      </h2>
      <p className="mt-1 text-slate-600 dark:text-slate-400">Six true ones answer nearly all of these questions. Write them in short notes, and see which story fits which question.</p>
      <Link to="/stories" className="mt-2 inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
        {told ? `Your stories, ${told} written` : 'Write your stories'} <ChevronRight width={16} height={16} />
      </Link>
    </section>
  );
}
