import { useState } from 'react';
import { paths as summaries } from '../content';
import { BACKGROUNDS, WEEK_HOURS, weeksFor, type Background, type CareerPath } from '../content/paths';
import { duration, plural } from '../lib/day';
import { viewPath } from '../lib/path';
import type { PathChoice } from '../lib/storage';
import { ChevronRight } from './Icons';
import { Choice, primaryButton } from './ui';

const legend = 'mb-2.5 text-base font-semibold text-slate-900 dark:text-slate-100';
const hint = '-mt-1.5 mb-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400';

/** The paths that are written for this background, the main one first. */
export const pathsFrom = (from: Background) => summaries.filter((path) => path.from.includes(from)).sort((a, b) => Number(b.featured ?? false) - Number(a.featured ?? false));

export function HoursChoice({ hours, onChange }: { hours: number; onChange: (hours: number) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {WEEK_HOURS.map((value) => (
        <Choice key={value} active={hours === value} onClick={() => onChange(value)} aria-label={`${value} hours a week`}>
          {value} h
        </Choice>
      ))}
    </div>
  );
}

export function DepthChoice({ deep, onChange }: { deep: boolean; onChange: (deep: boolean) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Choice active={!deep} onClick={() => onChange(false)}>
        The essentials
      </Choice>
      <Choice active={deep} onClick={() => onChange(true)}>
        Everything on the way
      </Choice>
    </div>
  );
}

/** What a choice comes to, in one or two sentences. */
export function PathSize({ minutes, topics, stages, hours }: { minutes: number; topics: number; stages: number; hours: number }) {
  return (
    <>
      {plural(stages, 'stage')}, {plural(topics, 'topic')} and about {duration(minutes)} of reading. At {hours} hours a week, that is about {plural(weeksFor(minutes, hours), 'week')}. The projects come on top.
    </>
  );
}

/** Five questions, fixed rules, and a path at the end. The later questions appear when they make sense. */
export function PathForm({ paths, replaces, onSubmit }: { paths: CareerPath[]; replaces?: string; onSubmit: (choice: PathChoice) => void }) {
  const [from, setFrom] = useState<Background>();
  const [slug, setSlug] = useState<string>();
  const [known, setKnown] = useState<string[]>([]);
  const [hours, setHours] = useState(5);
  const [deep, setDeep] = useState(false);
  const path = from && paths.find((item) => item.slug === slug && item.from.includes(from));
  const view = path && viewPath(path, { from, deep, known }, {}, {});
  const left = view ? view.stages.filter((item) => !item.known).length : 0;

  return (
    <form
      className="space-y-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (path && left) onSubmit({ slug: path.slug, from, hours, deep, known });
      }}
    >
      <fieldset>
        <legend className={legend}>1. What do you work with today?</legend>
        <div className="flex flex-wrap gap-2">
          {BACKGROUNDS.map(({ id, name }) => (
            <Choice key={id} active={from === id} onClick={() => setFrom(id)}>
              {name}
            </Choice>
          ))}
        </div>
      </fieldset>

      {from && (
        <fieldset>
          <legend className={legend}>2. Where do you want to go?</legend>
          {from === 'new' && (
            <p className="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold leading-relaxed text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
              This guide starts after the first steps. Take a beginner's course in one language first, until you can write a small program with functions, lists and classes. The AI paths come after one of these.
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {pathsFrom(from).map((item) => (
              <Choice
                key={item.slug}
                active={path?.slug === item.slug}
                onClick={() => {
                  setSlug(item.slug);
                  setKnown([]);
                }}
                style={{ textAlign: 'left' }}
              >
                {item.goal}
              </Choice>
            ))}
          </div>
        </fieldset>
      )}

      {path && (
        <>
          <fieldset>
            <legend className={legend}>3. What can you do already?</legend>
            <p className={hint}>Pick what you could explain to a colleague today. Those stages are left out, and you can bring them back later.</p>
            <div className="flex flex-wrap gap-2">
              {path.stages.map(({ id, title }) => (
                <Choice key={id} active={known.includes(id)} onClick={() => setKnown((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]))} style={{ textAlign: 'left' }}>
                  {title}
                </Choice>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className={legend}>4. How many hours a week can you give it?</legend>
            <HoursChoice hours={hours} onChange={setHours} />
          </fieldset>
          <fieldset>
            <legend className={legend}>5. How far do you want to go?</legend>
            <DepthChoice deep={deep} onChange={setDeep} />
          </fieldset>
        </>
      )}

      <div>
        <button type="submit" disabled={!path || !left} className={`${primaryButton} w-full sm:w-auto`}>
          Start this path <ChevronRight width={18} height={18} />
        </button>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400" aria-live="polite">
          {!path || !view ? (
            'Answer the first two questions and you see how long your path is.'
          ) : left ? (
            <>
              <strong className="text-slate-900 dark:text-slate-100">{path.title}:</strong> <PathSize minutes={view.minutes} topics={view.topics} stages={left} hours={hours} />
              {replaces && replaces !== path.slug && ' It takes the place of the path you are on. Finished topics and projects stay.'}
            </>
          ) : (
            'You know every stage of this path, so there is nothing left to learn in it. Pick another goal, or make an interview plan.'
          )}
        </p>
      </div>
    </form>
  );
}
