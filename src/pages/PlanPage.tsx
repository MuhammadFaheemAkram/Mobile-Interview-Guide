import { useState } from 'react';
import { findPlatform, findTopic } from '../content';
import { PlanForm } from '../components/PlanForm';
import { itemPath, itemTitle, PlanItemList } from '../components/PlanItems';
import { ChevronDown, ChevronRight } from '../components/Icons';
import { primaryButton, ProgressBar, quietButton, secondaryButton } from '../components/ui';
import { duration, plural, relativeDay, relativeDayInline } from '../lib/day';
import { itemDone, planStatus, type Plan, type PlanDay } from '../lib/plan';
import { usePageMeta } from '../lib/meta';
import { pageText } from '../site';
import { Link, navigate, useRoute } from '../lib/router';
import { deletePlan, startPlan, updatePlan, useDone, useDrill, usePlan } from '../lib/storage';

export function PlanPage() {
  usePageMeta('/plan', pageText.plan.title, pageText.plan.description);
  const plan = usePlan();
  const route = useRoute();
  const platform = plan ? findPlatform(plan.track) : undefined;
  const wanted = findPlatform(new URLSearchParams(route.search).get('track') ?? undefined);
  const switching = Boolean(plan && platform && wanted && wanted.id !== plan.track);
  if (plan && platform && !switching) return <PlanView plan={plan} trackName={platform.name} />;
  return (
    <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">Make a plan for the days you have</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        Answer three questions and get a list for each day, with the most important work first.
      </p>
      <div className="card mt-8 p-5 sm:p-7">
        {switching && platform && (
          <p className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold leading-relaxed text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
            You have a plan for {platform.name}. A new plan takes its place. Finished topics and drill answers stay.{' '}
            <Link to="/plan" className="underline">
              Keep the {platform.name} plan
            </Link>
          </p>
        )}
        <PlanForm
          initial={{ track: wanted?.id }}
          submitLabel="Make my plan"
          onSubmit={(choice) => {
            startPlan(choice);
            navigate('/plan', { replace: true });
          }}
        />
      </div>
    </div>
  );
}

function PlanView({ plan, trackName }: { plan: Plan; trackName: string }) {
  const done = useDone();
  const drill = useDrill();
  const [editing, setEditing] = useState(false);
  const { daysLeft, finished, total, current, late, open, next, now, minutesLeft } = planStatus(plan, done, drill);
  const upcoming = plan.days.filter((day) => day.day > now);
  const past = plan.days.filter((day) => day.day < now);

  const heading =
    daysLeft > 1
      ? `${daysLeft} days to your ${trackName} interview`
      : daysLeft === 1
        ? `Your ${trackName} interview is tomorrow`
        : daysLeft === 0
          ? `Your ${trackName} interview is today`
          : `Your ${trackName} interview was ${relativeDayInline(plan.interview)}`;

  return (
    <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-3xl font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-4xl">{heading}</h1>
      <div className="mt-5">
        <ProgressBar value={finished} max={total} label="Plan progress" />
        <p className="mt-2 text-sm font-semibold text-slate-600 dark:text-slate-400">
          {finished} of {total} done
          {current && open.length > 0 && ` · ${duration(minutesLeft)} left today`}
        </p>
      </div>

      {daysLeft >= 1 && next && !editing && (
        <Link to={itemPath(plan, next)} className={`${primaryButton} mt-6 w-full !justify-between text-left sm:w-auto sm:max-w-full`}>
          <span className="min-w-0">
            {finished > plan.finished ? 'Next' : 'Start'}: {itemTitle(next)}
          </span>
          <ChevronRight width={20} height={20} className="shrink-0" />
        </Link>
      )}

      {editing && (
        <div className="card mt-6 p-5 sm:p-7">
          <PlanForm
            fixedTrack
            initial={{ track: plan.track, interview: Math.max(plan.interview, now + 1), hours: plan.hours }}
            submitLabel="Update my plan"
            onSubmit={({ interview, hours }) => {
              updatePlan({ interview, hours });
              setEditing(false);
            }}
          />
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">What you have finished stays finished. The rest is spread over the new days.</p>
          <button type="button" className={`${quietButton} mt-2`} onClick={() => setEditing(false)}>
            Keep the plan as it is
          </button>
        </div>
      )}

      {daysLeft === 0 && <InterviewDay plan={plan} />}
      {daysLeft < 0 && (
        <div className="card mt-6 p-5 sm:p-7">
          <p className="text-lg font-bold text-slate-900 dark:text-white">How did it go?</p>
          <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-300">
            Write down the questions that surprised you while you remember them, then drill those sections. If there is another round, set the new date and the plan starts from what you haven't done.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button type="button" className={primaryButton} onClick={() => setEditing(true)}>
              Set the next date
            </button>
            <button type="button" className={secondaryButton} onClick={deletePlan}>
              Finish this plan
            </button>
          </div>
        </div>
      )}

      {late.length > 0 && daysLeft >= 1 && (
        <section className="mt-8 rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-700 dark:bg-amber-950/30">
          <h2 className="font-extrabold text-slate-900 dark:text-white">{plural(late.length, 'item is', 'items are')} open from earlier days</h2>
          <p className="mt-1 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            Spread them over the days left, and the plan drops the least important work if it no longer fits.
          </p>
          <button type="button" className={`${secondaryButton} mt-4`} onClick={() => updatePlan()}>
            Spread them out
          </button>
        </section>
      )}

      {current && (
        <section className="mt-10">
          <DayHeading label="Today" minutes={current.minutes} />
          <PlanItemList plan={plan} items={current.items} carry={current.carry} />
          {open.length === 0 && (
            <p className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 font-semibold text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-100">
              Today's list is done. Rest helps you remember it, so stopping here is fine.
            </p>
          )}
        </section>
      )}

      {upcoming.length > 0 && (
        <section className="mt-10 space-y-3">
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Coming up</h2>
          {upcoming.map((day, index) => (
            <DayDetails key={day.day} plan={plan} label={relativeDay(day.day)} day={day} open={index === 0 && upcoming.length < 4} />
          ))}
        </section>
      )}

      {past.length > 0 && (
        <section className="mt-10 space-y-3">
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Earlier</h2>
          {past.map((day) => (
            <DayDetails
              key={day.day}
              plan={plan}
              label={`${relativeDay(day.day)}: ${day.items.filter((item) => itemDone(plan, item, done, drill)).length} of ${day.items.length} done`}
              day={day}
            />
          ))}
        </section>
      )}

      <LeftOut plan={plan} />

      <div className="mt-10 flex flex-wrap gap-2 border-t border-slate-200 pt-6 dark:border-slate-800">
        <button
          type="button"
          className={quietButton}
          onClick={() => {
            setEditing(true);
            window.scrollTo({ top: 0 });
          }}
        >
          Change the date or hours
        </button>
        <Link to="/progress" className={quietButton}>
          Save a copy
        </Link>
        <button
          type="button"
          className={quietButton}
          onClick={() => {
            if (window.confirm('Delete this plan? Your finished topics and drill answers stay.')) {
              deletePlan();
              navigate(`/plan?track=${plan.track}`, { replace: true });
            }
          }}
        >
          Delete the plan
        </button>
      </div>
    </div>
  );
}

function DayHeading({ label, minutes }: { label: string; minutes: number }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">{label}</h2>
      {minutes > 0 && <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">about {duration(minutes)}</span>}
    </div>
  );
}

function DayDetails({ plan, label, day, open }: { plan: Plan; label: string; day: PlanDay; open?: boolean }) {
  return (
    <details className="group" open={open}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-xl px-1 font-bold text-slate-800 dark:text-slate-200 [&::-webkit-details-marker]:hidden">
        <ChevronDown width={18} height={18} className="-rotate-90 shrink-0 text-slate-500 transition-transform group-open:rotate-0" />
        <span className="flex-1">{label}</span>
        <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">
          {plural(day.items.length + (day.carry ? 1 : 0), 'item')} · {duration(day.minutes)}
        </span>
      </summary>
      <div className="mt-1">
        <PlanItemList plan={plan} items={day.items} carry={day.carry} />
      </div>
    </details>
  );
}

function InterviewDay({ plan }: { plan: Plan }) {
  const platform = findPlatform(plan.track)!;
  const steps: [string, string, string][] = [
    [`/${plan.track}/drill?set=critical`, 'Warm up with ten critical questions', '20 min. Out loud, as you will say them later.'],
    [`/${plan.track}/must-know`, 'Read the list of critical questions once', '10 min. Open only the ones that make you hesitate.'],
  ];
  if (platform.pages.stories) steps.push([`/${platform.pages.stories}?view=short`, 'Say your opening story once', '5 min. Who you are, what you did, why this role.']);
  return (
    <div className="card mt-6 overflow-hidden">
      <p className="px-5 pt-5 leading-relaxed text-slate-700 dark:text-slate-300">
        Nothing new today. Warm up, then stop at least an hour before. If you don't know an answer, say what you do know and how you would find out the rest.
      </p>
      <ul className="mt-4">
        {steps.map(([to, title, hint]) => (
          <li key={to} className="border-t border-slate-100 dark:border-slate-800">
            <Link to={to} className="group flex items-center gap-3 px-5 py-4">
              <span className="flex-1">
                <span className="block font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{title}</span>
                <span className="block text-sm text-slate-600 dark:text-slate-400">{hint}</span>
              </span>
              <ChevronRight className="shrink-0 text-slate-400" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ITEM_NAMES: Record<string, string> = {
  case: 'A design case',
  rapid: 'The rapid-fire page',
  puzzles: 'The puzzles page',
  stories: 'Time to prepare your stories',
};

function TopicLinks({ ids }: { ids: string[] }) {
  return (
    <ul className="mt-2 space-y-1.5 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
      {ids.map((id) => (
        <li key={id}>
          <Link to={`/${id}?view=short`} className="font-semibold text-slate-700 hover:text-brand-700 hover:underline dark:text-slate-300 dark:hover:text-brand-300">
            {findTopic(id)?.topic.title ?? id}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function LeftOut({ plan }: { plan: Plan }) {
  const { topics, shortOnly, questions, items } = plan.left;
  if (!topics.length && !shortOnly.length && !questions && !items.length) return null;
  return (
    <section className="mt-10 rounded-2xl bg-slate-100 p-5 dark:bg-slate-900">
      <h2 className="font-extrabold text-slate-900 dark:text-white">What didn't fit</h2>
      <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
        {plural(plan.days.length, 'day')} at {plural(plan.hours, 'hour')} a day is {plural(plan.days.length * plan.hours, 'hour')}, so the least important work is left out:
      </p>
      <ul className="mt-3 space-y-3 text-sm text-slate-700 dark:text-slate-300">
        {[...new Set(items)].map((kind) => (
          <li key={kind} className="font-semibold">
            {items.filter((item) => item === kind).length > 1 ? 'Two design cases' : ITEM_NAMES[kind]}
          </li>
        ))}
        {questions > 0 && <li className="font-semibold">{plural(questions, 'critical question')}, from the end of the list</li>}
        {topics.length > 0 && (
          <li>
            <details>
              <summary className="cursor-pointer font-semibold">{plural(topics.length, 'topic')}</summary>
              <TopicLinks ids={topics} />
            </details>
          </li>
        )}
        {shortOnly.length > 0 && (
          <li>
            <details>
              <summary className="cursor-pointer font-semibold">The full version of {plural(shortOnly.length, 'topic')}, which you read in short form</summary>
              <TopicLinks ids={shortOnly} />
            </details>
          </li>
        )}
      </ul>
    </section>
  );
}
