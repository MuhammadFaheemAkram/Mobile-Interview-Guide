import { CaseRow } from '../components/CaseLinks';
import { cases, findPlatform } from '../content';
import { casePath } from '../content/cases';
import { usePageMeta } from '../lib/meta';
import { Link, useRoute } from '../lib/router';
import { useCases } from '../lib/storage';
import { primaryButton, ProgressBar } from '../components/ui';
import { pageText } from '../site';

/** Every case. Coming from a track, its own stand first. */
export function CasesPage() {
  usePageMeta('/cases', pageText.cases.title, pageText.cases.description);
  const ways = useCases();
  const track = findPlatform(new URLSearchParams(useRoute().search).get('track') ?? undefined);
  const own = track ? cases.filter(({ tracks }) => tracks.includes(track.id)) : [];
  const groups = own.length && own.length < cases.length ? [{ title: `For ${track!.name}`, list: own }, { title: 'From other fields', list: cases.filter((item) => !own.includes(item)) }] : [{ title: '', list: cases }];
  const solved = cases.filter(({ id }) => ways[id]?.solved).length;
  const ordered = groups.flatMap(({ list }) => list);
  const open = ordered.filter(({ id }) => ways[id]?.picks.length && !ways[id].ended).sort((a, b) => ways[b.id].at - ways[a.id].at)[0];
  const next = open ?? ordered.find(({ id }) => !ways[id]?.solved);
  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.625rem]">What would you do next?</h1>
      <p className="lede mt-3">
        Something is broken, and it's yours. Choose what to look at, see what comes back, and choose again. A wrong turn costs time, and you learn why. Interviewers play the same game with you.
      </p>
      {next && (
        <Link to={casePath(next.id)} className={`${primaryButton} mt-6 w-full sm:w-auto`}>
          {open ? 'Go on with' : solved ? 'Next:' : 'Start with'} {next.title}
        </Link>
      )}
      <div className="mt-8">
        <p className="mb-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">
          {solved} of {cases.length} solved
        </p>
        <ProgressBar value={solved} max={cases.length} label="Cases solved" />
      </div>
      {groups.map(({ title, list }) => (
        <section key={title} className="mt-12">
          {title && <h2 className="mb-4 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{title}</h2>}
          <ul className="border-b border-slate-200 dark:border-slate-800">
            {list.map((item) => (
              <CaseRow key={item.id} item={item} full />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
