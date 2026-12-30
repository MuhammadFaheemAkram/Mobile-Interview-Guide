/** The main career path with its first two stages finished. Titles and counts are the ones on the path's page. */
const STAGES: [title: string, state: string, status: 'done' | 'current' | 'open'][] = [
  ['See what you already have', 'Finished', 'done'],
  ['The Python you need', 'Finished', 'done'],
  ['A small service of your own', '3 of 9 done', 'current'],
  ['Call a model and write a good prompt', '10 topics', 'open'],
  ['Typed output, tools and MCP', '6 topics', 'open'],
];

/** The phone on the home page. It shows a career path, because words alone don't say what one looks like. */
export function PathPreview() {
  return (
    <div className="phone" role="img" aria-label="A career path on a phone: from mobile to AI engineer, with two of eleven stages finished and the third one started.">
      <div className="phone__screen">
        <div className="phone__status">
          <span className="tabular-nums">9:41</span>
          <span className="font-medium text-slate-500 dark:text-slate-400">Stage 3 of 11</span>
        </div>
        <p className="phone__title">From mobile to AI engineer</p>
        <div className="phone__bar">
          {Array.from({ length: 11 }, (_, index) => (
            <span key={index} className={index < 2 ? 'is-filled' : ''} />
          ))}
        </div>
        <ol className="mt-4">
          {STAGES.map(([title, state, status], index) => (
            <li key={title} className={`phone__stage phone__stage--${status}`}>
              <span className="phone__mark">{status === 'done' ? '✓' : index + 1}</span>
              <span className="min-w-0">
                <span className="block text-[0.8125rem] font-semibold leading-tight">{title}</span>
                <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">{state}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
