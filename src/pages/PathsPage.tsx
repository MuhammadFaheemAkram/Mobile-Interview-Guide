import { useState } from 'react';
import pathData from 'virtual:paths';
import { comparisons, paths as summaries } from '../content';
import { backgroundOf, knowNote, type Background, type CareerPath, type PathSummary } from '../content/paths';
import type { TopicRef } from '../content/types';
import { COMPARED } from '../content/compare';
import { CheckIcon, ChevronDown, ChevronRight } from '../components/Icons';
import { DepthChoice, HoursChoice, PathForm, PathSize } from '../components/PathForm';
import { Choice, primaryButton, ProgressBar, quietButton, secondaryButton } from '../components/ui';
import { duration, plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { viewPath, type StageView } from '../lib/path';
import { Link, navigate } from '../lib/router';
import { leavePath, setBuild, setDone, startPath, updatePath, useBuilds, useDone, useMyPath, type PathChoice } from '../lib/storage';
import { pageText } from '../site';

const paths = pathData as CareerPath[];

const textLink = 'font-bold text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300';
const h2 = 'text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white';

export function PathsIndexPage() {
  usePageMeta('/paths', pageText.paths.title, pageText.paths.description);
  const mine = useMyPath();
  const own = summaries.find((path) => path.slug === mine?.slug);
  const groups = [...new Set(summaries.map((path) => path.group))];

  return (
    <div className="guide-surface mx-auto max-w-4xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">Career paths</h1>
      <p className="mt-3 max-w-2xl text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        A path is for the next months, not for the next interview. It puts topics of this guide in a good order, says why each stage is there, and ends with something you built.
      </p>
      {own && (
        <Link to={`/paths/${own.slug}`} className={`${primaryButton} mt-6 w-full !justify-between text-left sm:w-auto sm:max-w-full`}>
          <span className="min-w-0">Go on with: {own.title}</span>
          <ChevronRight width={20} height={20} className="shrink-0" />
        </Link>
      )}

      <section className="card mt-8 p-5 sm:p-7" aria-labelledby="find-path">
        <h2 id="find-path" className={h2}>Find your path</h2>
        <p className="mb-6 mt-1.5 leading-relaxed text-slate-600 dark:text-slate-400">Five short questions. Your answers stay on this device.</p>
        <PathForm
          paths={paths}
          replaces={own?.slug}
          onSubmit={(choice) => {
            startPath(choice);
            navigate(`/paths/${choice.slug}`);
          }}
        />
      </section>

      <h2 className={`${h2} mt-14`}>Or pick a ready-made one</h2>
      {groups.map((group) => (
        <section key={group} className="mt-7">
          <h3 className="home-group-label">{group}</h3>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            {summaries
              .filter((path) => path.group === group)
              .map((path) => (
                <PathCard key={path.slug} path={path} />
              ))}
          </div>
        </section>
      ))}
      <p className="mt-10 leading-relaxed text-slate-600 dark:text-slate-400">
        Is there an interview date already?{' '}
        <Link to="/plan" className={textLink}>
          Make a plan for the days you have
        </Link>{' '}
        instead. You can follow a path and a plan at the same time, and a topic you finish counts in both.
      </p>
    </div>
  );
}

function PathCard({ path }: { path: PathSummary }) {
  return (
    <Link to={`/paths/${path.slug}`} className={`coach-card ${path.featured ? 'coach-card--featured md:col-span-2' : ''}`}>
      <span className="coach-card__title">
        {path.title} <ChevronRight className="shrink-0" />
      </span>
      <span className="coach-card__copy">{path.summary}</span>
      <span className="coach-card__copy mt-auto pt-2 font-bold">
        {plural(path.stages, 'stage')} · {plural(path.topics, 'topic')} · about {duration(path.minutes)}
      </span>
    </Link>
  );
}

export function PathPage({ slug }: { slug: string }) {
  const path = paths.find((item) => item.slug === slug)!;
  const summary = summaries.find((item) => item.slug === slug)!;
  usePageMeta(`/paths/${slug}`, path.title, path.summary);
  const mine = useMyPath();
  const done = useDone();
  const builds = useBuilds();
  const active = mine?.slug === slug;
  // Before the reader starts, their answers live on this page only.
  const [draft, setDraft] = useState<PathChoice>(() => ({
    slug,
    from: mine && path.from.includes(mine.from) ? mine.from : path.from[0],
    hours: mine?.hours ?? 5,
    deep: false,
    known: [],
  }));
  const choice: PathChoice = active ? { ...mine, from: path.from.includes(mine.from) ? mine.from : path.from[0] } : draft;
  const change = (next: Partial<PathChoice>) => (active ? updatePath(next) : setDraft((previous) => ({ ...previous, ...next })));
  const view = viewPath(path, choice, done, builds);
  const other = !active && mine ? summaries.find((item) => item.slug === mine.slug) : undefined;
  const finished = active && !view.current;
  // Which stage starts open is decided once. Later the reader opens and closes them.
  const [opened] = useState(() => view.current?.stage.id ?? path.stages[0].id);
  const compared = COMPARED.some(([id]) => id === slug) && choice.from !== slug && backgroundOf(choice.from)?.group === 'mobile';

  return (
    <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <nav className="mb-3 text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to="/paths" className="inline-flex min-h-8 items-center hover:underline">
          Career paths
        </Link>
      </nav>
      <h1 className="text-3xl font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-4xl">{path.title}</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">{path.summary}</p>

      {active ? (
        <>
          <div className="mt-6">
            <ProgressBar value={view.done} max={view.total} label="Path progress" />
            <p className="mt-2 text-sm font-semibold text-slate-600 dark:text-slate-400">
              {view.done} of {view.total} steps done
              {view.minutesLeft > 0 && ` · about ${duration(view.minutesLeft)} of reading left`}
            </p>
          </div>
          {view.next && (
            <Link to={`/${view.next.topic.id}`} className={`${primaryButton} mt-6 w-full !justify-between text-left sm:w-auto sm:max-w-full`}>
              <span className="min-w-0">
                {view.done ? 'Next' : 'Start'}: {view.next.topic.title}
              </span>
              <ChevronRight width={20} height={20} className="shrink-0" />
            </Link>
          )}
          {!view.next && view.current && (
            <p className="mt-6 rounded-xl bg-brand-50 px-4 py-3 font-semibold leading-relaxed text-brand-800 dark:bg-brand-900/40 dark:text-brand-100">
              You have read stage {view.current.number}. Now build its project, then tick it.
            </p>
          )}
          {finished && (
            <p className="mt-6 rounded-xl bg-emerald-50 px-4 py-3 font-semibold leading-relaxed text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-100">
              You finished this path. Look at the list under "Where you end up" and see what you can do now.
            </p>
          )}
          <details className="group mt-4">
            <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 font-bold text-brand-700 dark:text-brand-300 [&::-webkit-details-marker]:hidden">
              <ChevronDown width={18} height={18} className="-rotate-90 transition-transform group-open:rotate-0" /> Change my answers
            </summary>
            <div className="card mt-2 p-5 sm:p-6">
              <Answers path={path} choice={choice} onChange={change} />
              <p className="mt-5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                <PathSize minutes={view.minutes} topics={view.topics} stages={view.stages.filter((item) => !item.known).length} hours={choice.hours} />
              </p>
            </div>
          </details>
        </>
      ) : (
        <div className="card mt-7 p-5 sm:p-6">
          <Answers path={path} choice={choice} onChange={change} />
          <p className="mt-6 leading-relaxed text-slate-700 dark:text-slate-300" aria-live="polite">
            <PathSize minutes={view.minutes} topics={view.topics} stages={view.stages.filter((item) => !item.known).length} hours={choice.hours} />
            {view.minutes > view.minutesLeft && ` You have read about ${duration(view.minutes - view.minutesLeft)} of it already.`}
          </p>
          <button type="button" className={`${primaryButton} mt-5 w-full sm:w-auto`} onClick={() => startPath(choice)}>
            Start this path <ChevronRight width={18} height={18} />
          </button>
          {other && (
            <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              You are on the path "{other.title}". This one takes its place. Finished topics and projects stay.
            </p>
          )}
        </div>
      )}

      <section className="mt-12">
        <h2 className={h2}>Where you end up</h2>
        <ul className="mt-4 space-y-2.5">
          {path.outcome.map((line) => (
            <li key={line} className="flex gap-3 leading-relaxed text-slate-700 dark:text-slate-300">
              <CheckIcon width={20} height={20} className="mt-1 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-12">
        <h2 className={h2}>{plural(path.stages.length, 'stage')}, one after the other</h2>
        {compared && comparisons.length > 0 && (
          <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-400">
            Coming from another platform?{' '}
            <Link to="/compare" className={textLink}>
              See {comparisons.length} questions answered for all four
            </Link>
          </p>
        )}
        <ol className="mt-5 space-y-3">
          {view.stages.map((item) => (
            <Stage
              key={item.stage.id}
              item={item}
              from={choice.from}
              done={done}
              built={Boolean(builds[item.stage.id])}
              open={item.stage.id === opened}
              onKnown={(known) => change({ known: known ? [...choice.known, item.stage.id] : choice.known.filter((id) => id !== item.stage.id) })}
            />
          ))}
        </ol>
      </section>

      <section className="mt-12 rounded-2xl bg-slate-100 p-5 dark:bg-slate-900 sm:p-6">
        <h2 className="font-extrabold text-slate-900 dark:text-white">What this guide doesn't cover</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 leading-relaxed text-slate-700 dark:text-slate-300">
          {path.gaps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <section className="mt-12">
        <h2 className={h2}>And then</h2>
        <ul className="mt-3">
          <li>
            <Link to={`/plan?track=${summary.tracks[0]}`} className="inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
              An interview is booked: make a plan for the days left <ChevronRight width={16} height={16} className="shrink-0" />
            </Link>
          </li>
          {path.next
            .flatMap((id) => summaries.find((item) => item.slug === id) ?? [])
            .map((item) => (
              <li key={item.slug}>
                <Link to={`/paths/${item.slug}`} className="inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                  {item.title} <ChevronRight width={16} height={16} className="shrink-0" />
                </Link>
              </li>
            ))}
        </ul>
      </section>

      {active && (
        <div className="mt-10 flex flex-wrap gap-2 border-t border-slate-200 pt-6 dark:border-slate-800">
          <Link to="/progress" className={quietButton}>
            Save a copy
          </Link>
          <button
            type="button"
            className={quietButton}
            onClick={() => {
              if (window.confirm('Leave this path? Your finished topics and projects stay.')) {
                setDraft({ slug, from: choice.from, hours: choice.hours, deep: choice.deep, known: choice.known });
                leavePath();
                window.scrollTo({ top: 0 });
              }
            }}
          >
            Leave this path
          </button>
        </div>
      )}
    </div>
  );
}

function Answers({ path, choice, onChange }: { path: CareerPath; choice: PathChoice; onChange: (next: Partial<PathChoice>) => void }) {
  const label = 'mb-2 text-sm font-extrabold text-slate-900 dark:text-white';
  return (
    <div className="space-y-5">
      {path.from.length > 1 && (
        <fieldset>
          <legend className={label}>You come from</legend>
          <div className="flex flex-wrap gap-2">
            {path.from.map((id: Background) => (
              <Choice key={id} active={choice.from === id} onClick={() => onChange({ from: id })}>
                {backgroundOf(id)!.name}
              </Choice>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend className={label}>Hours a week</legend>
        <HoursChoice hours={choice.hours} onChange={(hours) => onChange({ hours })} />
      </fieldset>
      <fieldset>
        <legend className={label}>How far</legend>
        <DepthChoice deep={choice.deep} onChange={(deep) => onChange({ deep })} />
      </fieldset>
    </div>
  );
}

function Tick({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={`${label}: ${on ? 'done' : 'not done'}`} onClick={onClick} className="flex w-12 shrink-0 items-center justify-center sm:w-14">
      <span className={`flex h-6 w-6 items-center justify-center rounded-full ${on ? 'bg-emerald-600 text-white' : 'border-2 border-slate-400 dark:border-slate-500'}`}>
        {on && <CheckIcon width={14} height={14} strokeWidth={3.5} />}
      </span>
    </button>
  );
}

function TopicRow({ item: { platform, topic }, done }: { item: TopicRef; done: boolean }) {
  return (
    <li className="flex items-stretch border-t border-slate-100 dark:border-slate-800">
      <Tick on={done} label={topic.title} onClick={() => setDone(topic.id, !done)} />
      <Link to={`/${topic.id}`} className="group flex min-w-0 flex-1 items-center gap-3 py-3 pr-4">
        <span className="min-w-0 flex-1">
          <span className={`block font-bold leading-snug group-hover:text-brand-700 dark:group-hover:text-brand-300 ${done ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-white'}`}>{topic.title}</span>
          <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{platform.name}</span>
        </span>
        <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-500 dark:text-slate-400">{duration(topic.minutes)}</span>
      </Link>
    </li>
  );
}

function Stage({
  item,
  from,
  done,
  built,
  open,
  onKnown,
}: {
  item: StageView;
  from: Background;
  done: Record<string, number>;
  built: boolean;
  open: boolean;
  onKnown: (known: boolean) => void;
}) {
  const { stage, number, topics, more, known, complete } = item;
  const note = knowNote(stage, from);
  return (
    <li>
      <details className="card group overflow-hidden" open={open}>
        <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-3.5 sm:px-5 [&::-webkit-details-marker]:hidden">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-extrabold tabular-nums ${
              complete && !known ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            {complete && !known ? <CheckIcon width={18} height={18} strokeWidth={3} aria-label="Finished" /> : number}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-lg font-extrabold leading-snug tracking-tight ${known ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-white'}`}>{stage.title}</span>
            <span className="mt-0.5 block text-sm font-semibold text-slate-500 dark:text-slate-400">
              {known ? 'Left out, you know this' : `${item.done > 0 ? `${item.done} of ${item.total} done` : plural(topics.length, 'topic')} · ${duration(item.minutes)}`}
            </span>
          </span>
          <ChevronDown width={20} height={20} className="shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
        </summary>
        <div className="px-4 pb-4 sm:px-5">
          <p className="leading-relaxed text-slate-700 dark:text-slate-300">{stage.why}</p>
          {note && (
            <p className="mt-3 rounded-xl bg-sky-50 px-4 py-3 leading-relaxed text-slate-700 dark:bg-sky-950/40 dark:text-slate-300">
              <strong className="text-slate-900 dark:text-white">{from === 'new' ? 'If you are new:' : from === 'backend' ? 'From backend or web:' : `From ${backgroundOf(from)!.name}:`}</strong> {note}
            </p>
          )}
        </div>
        <ul>
          {topics.map((ref) => (
            <TopicRow key={ref.topic.id} item={ref} done={Boolean(done[ref.topic.id])} />
          ))}
        </ul>
        {stage.build && (
          <div className="flex items-stretch border-t border-slate-200 bg-amber-50/70 dark:border-slate-800 dark:bg-amber-950/20">
            <Tick on={built} label={`Project: ${stage.title}`} onClick={() => setBuild(stage.id, !built)} />
            <p className="min-w-0 flex-1 py-3.5 pr-4 leading-relaxed text-slate-700 dark:text-slate-300">
              <strong className="text-slate-900 dark:text-white">Build it:</strong> {stage.build}
            </p>
          </div>
        )}
        <div className="border-t border-slate-200 px-4 py-4 dark:border-slate-800 sm:px-5">
          <p className="leading-relaxed text-slate-700 dark:text-slate-300">
            <strong className="text-slate-900 dark:text-white">Move on when:</strong> {stage.ready}
          </p>
          {more.length > 0 && (
            <details className="group/more mt-2">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-bold text-brand-700 dark:text-brand-300 [&::-webkit-details-marker]:hidden">
                <ChevronDown width={16} height={16} className="-rotate-90 transition-transform group-open/more:rotate-0" /> {plural(more.length, 'topic')} to go deeper
              </summary>
              <ul className="space-y-1 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
                {more.map(({ topic }) => (
                  <li key={topic.id}>
                    <Link to={`/${topic.id}`} className="inline-flex min-h-9 items-center gap-2 font-semibold text-slate-700 hover:text-brand-700 hover:underline dark:text-slate-300 dark:hover:text-brand-300">
                      {topic.title}
                      {done[topic.id] && <CheckIcon width={16} height={16} className="shrink-0 text-emerald-500" aria-label="Done" />}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <button type="button" className={`${known ? secondaryButton : quietButton} ${known ? 'mt-3' : '-ml-4 mt-1'}`} onClick={() => onKnown(!known)}>
            {known ? 'Bring this stage back' : 'I know this already'}
          </button>
        </div>
      </details>
    </li>
  );
}
