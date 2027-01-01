import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { cases as loaders } from 'virtual:cases';
import { CheckIcon, ChevronLeft, ChevronRight, ClockIcon, CloseIcon } from '../components/Icons';
import { SaveBar } from '../components/Save';
import { InlineCode, primaryButton, secondaryButton } from '../components/ui';
import { cases, findPlatform, findTopic } from '../content';
import { CASE_LEVELS, casePath, directWay, replay, showClock, showTime, type Case, type CaseOption, type CaseRun, type CaseSummary, type CaseTurn } from '../content/cases';
import { plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { Link } from '../lib/router';
import { chooseInCase, getCases, restartCase, useCases } from '../lib/storage';
import { Markdown } from '../markdown/lazy';
import { pageText } from '../site';

const prose = 'article prose prose-slate dark:prose-invert';
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const VERDICTS: Record<CaseTurn, string> = { good: 'A good step.', slow: 'It helps, but it costs time.', wrong: 'A wrong turn.' };

export function CasePage({ summary }: { summary: CaseSummary }) {
  const [item, setItem] = useState<Case | null>(null);
  const [failed, setFailed] = useState(false);
  const text = pageText.caseOf(summary);
  usePageMeta(casePath(summary.id), text.title, text.description);
  const load = () => {
    setFailed(false);
    loaders[summary.id]().then((module) => setItem(module.default as Case), () => setFailed(true));
  };
  useEffect(load, [summary.id]);

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-6 sm:px-8 sm:pt-10">
      <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to="/cases" className="tap inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100">
          <ChevronLeft width={14} height={14} /> All cases
        </Link>
      </nav>
      <h1 className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.5rem]">{summary.title}</h1>
      <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">
        {summary.tracks.map((track) => findPlatform(track)?.name).join(', ')}. {CASE_LEVELS[summary.level]}, about {summary.minutes} min
      </p>
      <SaveBar address={casePath(summary.id)} title={summary.title} className="mt-2" />
      {item ? (
        <Story item={item} />
      ) : failed ? (
        <div className="mt-10">
          <p>This case didn't load.</p>
          <button type="button" className={`${secondaryButton} mt-3`} onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      ) : (
        <div className="min-h-[60vh]" aria-busy="true" />
      )}
    </div>
  );
}

function Story({ item }: { item: Case }) {
  const picks = useCases()[item.id]?.picks ?? [];
  const run = useMemo(() => replay(item, picks), [item, picks]);
  const newest = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  // What came back is what the reader wants to see, and where the keyboard goes on.
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const target = run.steps.length ? newest.current : top.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  }, [run]);

  const choose = (option: CaseOption) => {
    moved.current = true;
    const next = [...(getCases()[item.id]?.picks ?? []), option.id];
    chooseInCase(item.id, next, replay(item, next).scene === undefined);
  };
  const again = () => {
    moved.current = true;
    restartCase(item.id);
  };

  const tried = run.steps.filter((step) => step.scene === run.scene).map((step) => step.option.id);
  let shown: string | undefined = item.scenes[0].id;
  return (
    <>
      <div ref={top} tabIndex={-1} className={`case__part ${prose} mt-8`}>
        <Markdown source={item.opening} />
        {item.scenes[0].say && <Markdown source={item.scenes[0].say} />}
      </div>

      <Status item={item} run={run} />

      {run.steps.map((step, index) => {
        const next = run.steps[index + 1]?.scene ?? run.scene;
        const enters = next && next.id !== shown ? next : undefined;
        shown = next?.id;
        return (
          <div key={index}>
            <Entry ref={index === run.steps.length - 1 ? newest : undefined} ask={step.scene.ask} option={step.option} clock={showClock(item.clock + step.at)} />
            {enters?.say && (
              <div className={`${prose} mt-8`}>
                <Markdown source={enters.say} />
              </div>
            )}
          </div>
        );
      })}

      {run.scene ? (
        <section className="mt-10" aria-labelledby="case-ask">
          <h2 id="case-ask" className="case__ask">
            <InlineCode text={run.scene.ask} />
          </h2>
          <ul className="mt-5 flex flex-col gap-2.5">
            {run.scene.options.map((option) =>
              tried.includes(option.id) ? (
                <li key={option.id} className="case__tried">
                  <CheckIcon width={16} height={16} aria-hidden="true" className="mt-1 shrink-0" />
                  <span>
                    <InlineCode text={option.do} /> <span className="whitespace-nowrap">(tried)</span>
                  </span>
                </li>
              ) : (
                <li key={option.id}>
                  <button type="button" className="quiz-option quiz-option--open" onClick={() => choose(option)}>
                    <span className="min-w-0 flex-1 self-center">
                      <InlineCode text={option.do} />
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
        </section>
      ) : (
        <Ending item={item} run={run} picks={picks} onAgain={again} />
      )}
      {run.scene && run.steps.length > 0 && (
        <button type="button" className="mt-6 min-h-11 text-[0.9375rem] font-medium text-slate-600 underline-offset-4 hover:underline dark:text-slate-400" onClick={again}>
          Start again from the beginning
        </button>
      )}
    </>
  );
}

/** The clock of the story. It stays in sight, because time is what a wrong turn costs. */
function Status({ item, run }: { item: Case; run: CaseRun }) {
  return (
    <div className="case__status" role="status">
      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
        <ClockIcon width={16} height={16} aria-hidden="true" />
        {showClock(item.clock + run.minutes)}
      </span>
      <span>{run.minutes ? `${showTime(run.minutes)} in` : 'Just begun'}</span>
      {item.harm && (
        <span className="ml-auto text-right">
          {item.harm.name}: <strong>{run.lost.toLocaleString('en')}</strong>
          <span className="max-sm:hidden">{run.rate ? `, ${run.rate.toLocaleString('en')} more each minute` : ', and no more'}</span>
        </span>
      )}
    </div>
  );
}

function Mark({ turn }: { turn: CaseTurn }) {
  const Icon = turn === 'good' ? CheckIcon : turn === 'slow' ? ClockIcon : CloseIcon;
  return (
    <span className={`case__mark case__mark--${turn}`} aria-hidden="true">
      <Icon width={13} height={13} strokeWidth={3} />
    </span>
  );
}

function Entry({ ref, ask, option, clock }: { ref?: Ref<HTMLDivElement>; ask: string; option: CaseOption; clock: string }) {
  return (
    <div ref={ref} tabIndex={-1} className="case__entry case__part">
      <p className="case__label">
        <InlineCode text={ask} />
      </p>
      <p className="case__chosen">
        <InlineCode text={option.do} />
      </p>
      {option.see && (
        <div className={`${prose} case__see`}>
          <Markdown source={option.see} />
        </div>
      )}
      <div className={`case__why case__why--${option.turn}`}>
        <p className="case__verdict">
          <Mark turn={option.turn} />
          <strong>{VERDICTS[option.turn]}</strong>
          <span className="case__cost">
            {showTime(option.minutes)}, now {clock}
          </span>
        </p>
        <div className={prose}>
          <Markdown source={option.why} />
        </div>
      </div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{title}</h2>
      {children}
    </section>
  );
}

function Ending({ item, run, picks, onAgain }: { item: Case; run: CaseRun; picks: string[]; onAgain: () => void }) {
  const direct = useMemo(() => replay(item, directWay(item)), [item]);
  const wrong = run.steps.filter(({ option }) => option.turn === 'wrong').length;
  const slow = run.steps.filter(({ option }) => option.turn === 'slow').length;
  const stopped = run.stopped !== undefined && direct.stopped !== undefined;
  const ways = useCases();
  const next = cases.find(({ id }) => id !== item.id && !ways[id]?.solved) ?? undefined;
  const others = item.scenes.map((scene) => ({ scene, options: scene.options.filter(({ id }) => !picks.includes(id)) })).filter(({ options }) => options.length);
  return (
    <section className="mt-14 border-t border-slate-200 pt-10 dark:border-slate-800" aria-label="The end of the case">
      <p className="text-lg font-semibold text-emerald-800 dark:text-emerald-300">Solved</p>
      <h2 className="mt-1 text-[1.75rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2rem]">{item.ending.lesson}</h2>
      <p className="lede mt-4">
        {stopped ? (
          <>
            You stopped the damage after {showTime(run.stopped!)}
            {run.stopped! > direct.stopped! ? `. The direct way takes ${showTime(direct.stopped!)}.` : ', and there is no faster way.'}
          </>
        ) : (
          <>
            You needed {showTime(run.minutes)}
            {run.minutes > direct.minutes ? `. The direct way takes ${showTime(direct.minutes)}.` : ', and there is no faster way.'}
          </>
        )}{' '}
        {item.harm && run.lost > direct.lost && `${item.harm.name}: ${run.lost.toLocaleString('en')} instead of ${direct.lost.toLocaleString('en')}. `}
        {wrong + slow === 0 ? 'Every step was a good one.' : `${[wrong && plural(wrong, 'wrong turn'), slow && plural(slow, 'slow step')].filter(Boolean).join(' and ')} on the way.`}
      </p>

      <Part title="What happened">
        <div className={`${prose} mt-3`}>
          <Markdown source={item.ending.cause} />
        </div>
      </Part>
      <Part title="How you'd tell it in an interview">
        <div className={`${prose} case__tell mt-4`}>
          <Markdown source={item.ending.tell} />
        </div>
      </Part>
      <Part title="So it doesn't come back">
        <div className={`${prose} mt-3`}>
          <Markdown source={item.ending.keep.map((line) => `- ${line}`).join('\n')} />
        </div>
      </Part>
      <Part title="Your way">
        <ol className="mt-4 border-b border-slate-200 dark:border-slate-800">
          {run.steps.map(({ option, at }, index) => (
            <li key={index} className="flex gap-3 border-t border-slate-200 py-3 leading-snug text-slate-800 dark:border-slate-800 dark:text-slate-200">
              <Mark turn={option.turn} />
              <span className="min-w-0 flex-1">
                <span className="sr-only">{VERDICTS[option.turn]} </span>
                <InlineCode text={option.do} />
              </span>
              <span className="shrink-0 text-sm tabular-nums text-slate-500 dark:text-slate-400">{showClock(item.clock + at)}</span>
            </li>
          ))}
        </ol>
        {others.length > 0 && (
          <details className="case__others">
            <summary>What the other choices show</summary>
            {others.map(({ scene, options }) => (
              <div key={scene.id}>
                <h3 className="mt-8 text-lg font-semibold leading-snug text-slate-900 dark:text-slate-100">
                  <InlineCode text={scene.ask} />
                </h3>
                {options.map((option) => (
                  <div key={option.id} className="mt-5">
                    <p className="flex gap-3 font-semibold leading-snug text-slate-900 dark:text-slate-100">
                      <Mark turn={option.turn} />
                      <span>
                        <span className="sr-only">{VERDICTS[option.turn]} </span>
                        <InlineCode text={option.do} />
                      </span>
                    </p>
                    <div className={`${prose} mt-3`}>
                      <Markdown source={`${option.see ?? ''}\n\n${option.why}`} />
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </details>
        )}
      </Part>
      <Part title="Read next">
        <ul className="mt-4 border-b border-slate-200 dark:border-slate-800">
          {item.topics.flatMap((id) => {
            const ref = findTopic(id);
            return ref ? (
              <li key={id} className="border-t border-slate-200 dark:border-slate-800">
                <Link to={`/${id}`} className="group flex min-h-14 items-center gap-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{ref.topic.title}</span>
                    <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{ref.platform.name}</span>
                  </span>
                  <ChevronRight className="shrink-0 text-slate-400" />
                </Link>
              </li>
            ) : (
              []
            );
          })}
        </ul>
      </Part>
      <div className="no-print mt-10 flex flex-col gap-3 sm:flex-row">
        {next && (
          <Link to={casePath(next.id)} className={primaryButton}>
            Next case: {next.title}
          </Link>
        )}
        <button type="button" className={secondaryButton} onClick={onAgain}>
          Play it again
        </button>
      </div>
    </section>
  );
}
