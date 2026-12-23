import type { ReactNode } from 'react';
import { comparisons, findPlatform, findTopic, platformGroups, platformStats, roundsOf, roundTracks } from '../content';
import { COMPARED } from '../content/compare';
import type { Platform } from '../content/types';
import { PlanForm } from '../components/PlanForm';
import { itemPath, itemTitle, PlanItemList } from '../components/PlanItems';
import { ChevronRight } from '../components/Icons';
import { primaryButton, ProgressBar, secondaryButton } from '../components/ui';
import { duration, plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { planStatus, type Plan } from '../lib/plan';
import { Link, navigate } from '../lib/router';
import { dueCards, startPlan, useDone, useDrill, useLastRead, usePlan } from '../lib/storage';

export function HomePage() {
  const done = useDone();
  const lastRead = useLastRead();
  const plan = usePlan();
  const activePlan = plan && findPlatform(plan.track) ? plan : null;
  usePageMeta('/');
  const resume = Object.values(lastRead)
    .map((id) => findTopic(id))
    .filter((ref) => ref !== undefined)
    .slice(0, 4);

  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-8 sm:px-8 sm:pt-14">
      {activePlan ? <TodayPanel plan={activePlan} /> : <StartPanel />}

      {resume.length > 0 && (
        <section className="mt-12">
          <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">Continue reading</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {resume.map(({ platform, section, topic }) => (
              <Link key={topic.id} to={`/${topic.id}`} className="card group flex items-center gap-4 p-4 hover:border-brand-300 dark:hover:border-brand-700">
                <span className="h-10 w-1.5 shrink-0 rounded-full" style={{ background: platform.accent }} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-500 dark:text-slate-400">
                    {platform.name} · {section.title}
                  </span>
                  <span className="block truncate font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                    {topic.title}
                  </span>
                </span>
                <ChevronRight className="shrink-0 text-slate-400" />
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="mt-14">
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">Or look something up</h2>
        <p className="mt-1 text-slate-600 dark:text-slate-400">Every track, with concepts, internals, full answers and system design.</p>
        {platformGroups.map((group) => (
          <div key={group.name} className="mt-6">
            <h3 className="text-sm font-bold text-slate-500 dark:text-slate-400">{group.name}</h3>
            <div className="mt-2 grid gap-4 md:grid-cols-2">
              {group.platforms.map((platform) => (
                <TrackCard key={platform.id} platform={platform} done={done} />
              ))}
              {group.platforms
                .filter((platform) => roundTracks.includes(platform))
                .map((platform) => (
                  <WideCard key={`${platform.id}-round`} to={`/${platform.id}/round`} title="Timed design round">
                    45 minutes on the clock, one of {roundsOf(platform).length} cases, and the sample answer hidden until you stop. Then score yourself: mid-level, senior or staff.
                  </WideCard>
                ))}
            </div>
            {comparisons.length > 0 && group.platforms.some((platform) => COMPARED.some(([id]) => id === platform.id)) && (
              <WideCard className="mt-4" to="/compare" title="One question, four platforms">
                {comparisons.length} questions answered side by side for iOS, Android, Flutter and React Native. For lead roles, and for anyone changing platform.
              </WideCard>
            )}
          </div>
        ))}
      </section>

      <section className="mt-16 grid gap-8 border-t border-slate-200 pt-10 dark:border-slate-800 sm:grid-cols-3">
        {[
          ['Short or full', 'Every topic has a short version of a few minutes: the overview, the traps, the critical questions and a recap.'],
          ['Misses come back', 'The drill brings a missed question back at the end of the round and again the next day, until you have it.'],
          ['Yours, on this device', 'No account. It works offline for pages you have opened, and you can save your progress to a file.'],
        ].map(([title, text]) => (
          <div key={title}>
            <h3 className="font-extrabold text-slate-900 dark:text-white">{title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{text}</p>
          </div>
        ))}
        <Link to="/progress" className="font-bold text-brand-700 hover:underline dark:text-brand-300">
          Save or restore your progress
        </Link>
      </section>
    </div>
  );
}

function WideCard({ to, title, className = '', children }: { to: string; title: string; className?: string; children: ReactNode }) {
  return (
    <Link to={to} className={`card group flex items-center gap-4 p-5 hover:border-brand-300 dark:hover:border-brand-700 sm:p-6 ${className}`}>
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-extrabold tracking-tight text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{title}</span>
        <span className="mt-1.5 block leading-relaxed text-slate-600 dark:text-slate-300">{children}</span>
      </span>
      <ChevronRight className="shrink-0 text-slate-400" />
    </Link>
  );
}

function StartPanel() {
  return (
    <section className="grid items-start gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14">
      <div className="lg:pt-6">
        <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight text-slate-900 dark:text-white sm:text-5xl">
          Interview coming up? Start with what matters.
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
          Say when it is and how much time you have. You get a list for today, with the topics and questions a senior interviewer is most likely to ask at the top.
        </p>
      </div>
      <div className="card p-5 sm:p-7">
        <PlanForm
          submitLabel="Make my plan"
          onSubmit={(choice) => {
            startPlan(choice);
            navigate('/plan');
          }}
        />
      </div>
    </section>
  );
}

function TodayPanel({ plan }: { plan: Plan }) {
  const done = useDone();
  const drill = useDrill();
  const { daysLeft, finished, total, open, late, next, minutesLeft } = planStatus(plan, done, drill);
  const track = findPlatform(plan.track)!;
  const due = dueCards(drill, plan.track).length;
  const shown = open.slice(0, 5);

  return (
    <section className="grid items-start gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14">
      <div>
        <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight text-slate-900 dark:text-white sm:text-5xl">
          {daysLeft > 1 ? `${daysLeft} days to go` : daysLeft === 1 ? "It's tomorrow" : daysLeft === 0 ? "It's today" : 'How did it go?'}
        </h1>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-300">
          {track.name} interview. {daysLeft >= 1 && (open.length ? `About ${duration(minutesLeft)} left on today's list.` : "Today's list is done.")}
          {daysLeft === 0 && 'Warm up, then trust what you have done.'}
        </p>
        <div className="mt-5 max-w-sm">
          <ProgressBar value={finished} max={total} label="Plan progress" />
          <p className="mt-2 text-sm font-semibold text-slate-600 dark:text-slate-400">
            {finished} of {total} done
          </p>
        </div>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row lg:flex-col lg:items-start xl:flex-row">
          {next && daysLeft >= 1 ? (
            <Link to={itemPath(plan, next)} className={primaryButton}>
              Start: {itemTitle(next)}
            </Link>
          ) : (
            <Link to="/plan" className={primaryButton}>
              Open the plan
            </Link>
          )}
          {next && daysLeft >= 1 && (
            <Link to="/plan" className={secondaryButton}>
              See the whole plan
            </Link>
          )}
        </div>
        {due > 0 && daysLeft >= 0 && (
          <p className="mt-5 font-semibold text-slate-700 dark:text-slate-300">
            <Link to={`/${plan.track}/drill?set=due`} className="text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300">
              {plural(due, 'question you missed is', 'questions you missed are')} back today
            </Link>
          </p>
        )}
      </div>
      <div>
        {shown.length > 0 && daysLeft >= 1 && (
          <>
            <h2 className="mb-3 text-lg font-extrabold text-slate-900 dark:text-white">Today</h2>
            <PlanItemList plan={plan} items={shown} />
            {open.length > shown.length && (
              <Link to="/plan" className="mt-3 inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                And {open.length - shown.length} more <ChevronRight width={16} height={16} />
              </Link>
            )}
          </>
        )}
        {late.length > 0 && daysLeft >= 1 && (
          <p className="mt-4 text-sm font-semibold text-slate-600 dark:text-slate-400">
            {plural(late.length, 'item is', 'items are')} open from earlier days. <Link to="/plan" className="underline">Spread them out in the plan</Link>
          </p>
        )}
      </div>
    </section>
  );
}

function TrackCard({ platform, done }: { platform: Platform; done: Record<string, number> }) {
  const stats = platformStats(platform);
  const ready = platform.status === 'ready' && stats.topics > 0;
  const completed = platform.sections.flatMap((section) => section.topics).filter((topic) => done[topic.id]).length;
  const link = 'inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-bold text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-900/40';
  return (
    <div className="card flex flex-col p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ background: platform.accent }} />
        <h4 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          <Link to={`/${platform.id}`} className="hover:text-brand-700 dark:hover:text-brand-300">
            {platform.name}
          </Link>
        </h4>
        {!ready && <span className="chip ml-auto bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>}
      </div>
      <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-300">{platform.tagline}</p>
      {ready && (
        <>
          <p className="mt-3 text-sm font-semibold text-slate-500 dark:text-slate-400">
            {stats.topics} topics · {stats.questions.toLocaleString()} questions
            {completed > 0 && ` · ${completed} done`}
          </p>
          <div className="-mx-3 mt-auto flex flex-wrap pt-3">
            <Link to={`/${platform.id}/must-know`} className={link}>
              Must know
            </Link>
            <Link to={`/${platform.id}/drill`} className={link}>
              Quick drill
            </Link>
            <Link to={`/${platform.id}`} className={link}>
              All topics
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
