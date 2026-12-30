import type { ReactNode } from 'react';
import { comparisons, findPath, findPlatform, findTopic, paths, platforms, platformStats, roundsOf, roundTracks } from '../content';
import { COMPARED } from '../content/compare';
import { allTracks } from '../content/nav';
import type { Platform } from '../content/types';
import { MyPathPanel } from '../components/MyPath';
import { PlanForm } from '../components/PlanForm';
import { itemPath, itemTitle, PlanItemList } from '../components/PlanItems';
import { PathPreview } from '../components/PhoneShowcase';
import { ChevronRight } from '../components/Icons';
import { TrackBadge } from '../components/TrackBadge';
import { primaryButton, ProgressBar, secondaryButton } from '../components/ui';
import { duration, plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { planStatus, type Plan } from '../lib/plan';
import { Link, navigate } from '../lib/router';
import { readiness } from '../lib/score';
import { dueCards, startPlan, useDone, useDrill, useLastRead, useMyPath, usePlan, useQuick } from '../lib/storage';

const HOME_FEATURES: { title: string; text: string }[] = [
  {
    title: 'Short or full',
    text: 'Every topic has a short version of a few minutes: the overview, the traps, the critical questions and a recap.',
  },
  {
    title: 'Answer, don’t only read',
    text: 'Quick quizzes and code questions are marked at once. What you miss comes back the next day, and topics have stars to earn.',
  },
  {
    title: 'Yours, on this device',
    text: 'No account. It works offline for pages you have opened, and you can save your progress to a file.',
  },
];

export function HomePage() {
  const done = useDone();
  const lastRead = useLastRead();
  const plan = usePlan();
  const activePlan = plan && findPlatform(plan.track) ? plan : null;
  const onPath = findPath(useMyPath()?.slug) !== undefined;
  usePageMeta('/');
  const resume = Object.values(lastRead)
    .map((id) => findTopic(id))
    .filter((ref) => ref !== undefined)
    .slice(0, 4);

  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 sm:px-8">
      {activePlan ? <TodayPanel plan={activePlan} /> : <Welcome />}
      {onPath && <MyPathPanel />}

      {resume.length > 0 && (
        <section className="mt-16" aria-labelledby="resume-heading">
          <h2 id="resume-heading" className="section-title">
            Continue reading
          </h2>
          <ul className="mt-5 grid border-t border-slate-200 dark:border-slate-800 sm:grid-cols-2 sm:gap-x-12">
            {resume.map(({ platform, section, topic }) => (
              <li key={topic.id} className="border-b border-slate-200 dark:border-slate-800">
                <Link to={`/${topic.id}`} className="group flex items-center gap-4 py-4">
                  <TrackBadge platform={platform} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{topic.title}</span>
                    <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{section.title}</span>
                  </span>
                  <ChevronRight className="shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!activePlan && <PlanSection />}
      {!onPath && paths.length > 0 && <PathsTeaser />}

      <section className="mt-24" aria-labelledby="explore-heading">
        <h2 id="explore-heading" className="section-title">
          Or look something up
        </h2>
        <p className="lede mt-3 max-w-[40rem]">Every track, with concepts, internals, full answers and system design.</p>
        {allTracks.map((group) => (
          <section key={group.name} className="mt-12 lg:grid lg:grid-cols-[11rem_minmax(0,1fr)] lg:gap-x-10" aria-labelledby={`group-${group.platforms[0].id}`}>
            <h3 id={`group-${group.platforms[0].id}`} className="mb-3 text-[1.0625rem] font-semibold text-slate-900 dark:text-slate-100 lg:mb-0 lg:pt-6">
              {group.name}
            </h3>
            <div className="border-b border-slate-200 dark:border-slate-800">
              {group.platforms.map((platform) => (
                <TrackRow key={platform.id} platform={platform} done={done} />
              ))}
              {comparisons.length > 0 && group.platforms.some((platform) => COMPARED.some(([id]) => id === platform.id)) && (
                <ExtraRow to="/compare" title="One question, four platforms">
                  {comparisons.length} questions answered side by side for iOS, Android, Flutter and React Native. For lead roles, and for anyone changing platform.
                </ExtraRow>
              )}
              {group.platforms
                .filter((platform) => roundTracks.includes(platform))
                .map((platform) => (
                  <ExtraRow key={`${platform.id}-round`} to={`/${platform.id}/round`} title="Timed design round">
                    45 minutes on the clock, one of {roundsOf(platform).length} cases, and the sample answer hidden until you stop. Then score yourself: mid-level, senior or staff.
                  </ExtraRow>
                ))}
            </div>
          </section>
        ))}
      </section>

      <section className="mt-24 border-t border-slate-200 pt-12 dark:border-slate-800" aria-labelledby="how-heading">
        <h2 id="how-heading" className="section-title">
          How the guide works
        </h2>
        <dl className="mt-8 grid gap-8 md:grid-cols-3 md:gap-12">
          {HOME_FEATURES.map(({ title, text }) => (
            <div key={title}>
              <dt className="text-[1.0625rem] font-semibold text-slate-900 dark:text-slate-100">{title}</dt>
              <dd className="mt-2 leading-relaxed text-slate-600 dark:text-slate-300">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-8">
          <Link to="/progress" className="text-link">
            Save or restore your progress
          </Link>
        </p>
      </section>
    </div>
  );
}

/** For readers without a date: the main path in full, the others by name. */
function PathsTeaser() {
  const main = paths.find((path) => path.featured) ?? paths[0];
  return (
    <section id="career-paths" className="mt-24 scroll-mt-24 lg:grid lg:grid-cols-2 lg:gap-x-16" aria-labelledby="paths-heading">
      <div>
        <h2 id="paths-heading" className="section-title">
          No interview date? Follow a career path.
        </h2>
        <p className="lede mt-3">For the next months instead of the next interview. Each path puts topics in order, says why each stage is there, and has you build something real.</p>
        <Link to="/paths" className={`${secondaryButton} mt-6 w-full sm:w-auto`}>
          Answer five questions, get your path
        </Link>
      </div>
      <ul className="mt-8 border-b border-slate-200 dark:border-slate-800 lg:mt-1">
        {[main, ...paths.filter((path) => path !== main)].slice(0, 6).map((path) => (
          <li key={path.slug} className="border-t border-slate-200 dark:border-slate-800">
            <Link to={`/paths/${path.slug}`} className="group flex items-center gap-4 py-3.5">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{path.title}</span>
                <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">
                  {plural(path.stages, 'stage')}, about {duration(path.minutes)} of reading
                </span>
              </span>
              <ChevronRight className="shrink-0 text-slate-400" />
            </Link>
          </li>
        ))}
        {paths.length > 6 && (
          <li className="border-t border-slate-200 py-3.5 dark:border-slate-800">
            <Link to="/paths" className="text-link">
              See all {paths.length} career paths
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

function Welcome() {
  return (
    <section className="band hero" aria-labelledby="home-title">
      <div>
        <h1 id="home-title" className="hero__title">
          <span className="block">Interview coming up?</span> <span className="block">Start with what matters.</span>
        </h1>
        <p className="hero__lede">
          Say when it is and how much time you have. You get a list for today, with the topics and questions a senior interviewer is most likely to ask at the top. No date yet? Follow a career path instead, for example from mobile to AI engineer.
        </p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          <a className="button-light" href="#build-plan">
            Build my interview plan
          </a>
          <Link className="button-ghost" to="/paths">
            Find my career path
          </Link>
        </div>
        <p className="hero__facts">
          <span>
            {platforms.length} tracks, {paths.length} career paths
          </span>
          <span>No sign-up</span>
          <span>Built for your phone</span>
        </p>
      </div>
      <PathPreview />
    </section>
  );
}

function PlanSection() {
  return (
    <section id="build-plan" className="mt-16 scroll-mt-20 sm:mt-24" aria-labelledby="home-plan-title">
      <h2 id="home-plan-title" className="section-title">
        A plan that starts with your time
      </h2>
      <p className="lede mt-3 max-w-[40rem]">Choose your track, interview date and daily study time. Your first list is ready right away.</p>
      <div className="card mt-8 p-5 sm:p-8">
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
    <section className="grid items-start gap-x-16 gap-y-10 pt-12 sm:pt-16 lg:grid-cols-2" aria-labelledby="today-title">
      <div>
        <p className="flex items-center gap-3 font-semibold text-slate-600 dark:text-slate-300">
          <TrackBadge platform={track} size="sm" /> {track.name} interview
        </p>
        <h1 id="today-title" className="mt-5 text-[2.75rem] font-semibold leading-[1.05] tracking-tight text-slate-900 dark:text-slate-100 sm:text-[3.5rem]">
          {daysLeft > 1 ? `${daysLeft} days to go` : daysLeft === 1 ? "It's tomorrow" : daysLeft === 0 ? "It's today" : 'How did it go?'}
        </h1>
        <p className="lede mt-4">
          {daysLeft >= 1 && (open.length ? `About ${duration(minutesLeft)} left on today's list.` : "Today's list is done.")}
          {daysLeft === 0 && 'Warm up, then trust what you have done.'}
        </p>
        <div className="mt-6 max-w-sm">
          <ProgressBar value={finished} max={total} label="Plan progress" />
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {finished} of {total} done
          </p>
        </div>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row lg:flex-col lg:items-start xl:flex-row">
          {next && daysLeft >= 1 ? (
            <Link to={itemPath(plan, next)} className={primaryButton}>Start: {itemTitle(next)}</Link>
          ) : (
            <Link to="/plan" className={primaryButton}>Open the plan</Link>
          )}
          {next && daysLeft >= 1 && <Link to="/plan" className={secondaryButton}>See the whole plan</Link>}
        </div>
        {due > 0 && daysLeft >= 0 && (
          <p className="mt-5">
            <Link to={`/${plan.track}/drill?set=due`} className="text-link">
              {plural(due, 'question you missed is', 'questions you missed are')} back today
            </Link>
          </p>
        )}
      </div>
      <div>
        {shown.length > 0 && daysLeft >= 1 && (
          <>
            <h2 className="mb-3 text-xl font-semibold text-slate-900 dark:text-slate-100">Today</h2>
            <PlanItemList plan={plan} items={shown} />
            {open.length > shown.length && (
              <p className="mt-4">
                <Link to="/plan" className="text-link">
                  And {open.length - shown.length} more
                </Link>
              </p>
            )}
          </>
        )}
        {late.length > 0 && daysLeft >= 1 && (
          <p className="mt-4 text-slate-600 dark:text-slate-400">
            {plural(late.length, 'item is', 'items are')} open from earlier days.{' '}
            <Link to="/plan" className="text-link">
              Spread them out in the plan
            </Link>
          </p>
        )}
      </div>
    </section>
  );
}

function TrackRow({ platform, done }: { platform: Platform; done: Record<string, number> }) {
  const stats = platformStats(platform);
  const ready = platform.status === 'ready' && stats.topics > 0;
  const completed = platform.sections.flatMap((section) => section.topics).filter((topic) => done[topic.id]).length;
  const { score } = readiness(platform, useDrill(), useQuick());

  return (
    <article className="track-row">
      <TrackBadge platform={platform} />
      <div className="min-w-0">
        <h4 className="text-lg font-semibold leading-snug text-slate-900 dark:text-slate-100">
          <Link to={`/${platform.id}`} className="hover:text-brand-700 dark:hover:text-brand-300">
            {platform.name}
          </Link>
          {!ready && <span className="chip ml-3 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>}
        </h4>
        <p className="mt-1 max-w-[36rem] leading-relaxed text-slate-600 dark:text-slate-300">{platform.tagline}</p>
        {ready && (
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            {stats.topics} topics, {stats.questions.toLocaleString()} questions
            {completed > 0 && `, ${completed} done`}
            {score > 0 && `, readiness ${score}`}
          </p>
        )}
      </div>
      {ready && (
        <p className="track-row__links">
          <Link to={`/${platform.id}/must-know`} aria-label={`Must know, ${platform.name}`}>
            Must know
          </Link>
          <Link to={`/${platform.id}/drill`} aria-label={`Quick drill, ${platform.name}`}>
            Quick drill
          </Link>
        </p>
      )}
    </article>
  );
}

/** Something that belongs to a group of tracks without being one. */
function ExtraRow({ to, title, children }: { to: string; title: string; children: ReactNode }) {
  return (
    <Link to={to} className="group flex items-center gap-5 border-t border-slate-200 py-6 dark:border-slate-800 sm:pl-16">
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{title}</span>
        <span className="mt-1 block max-w-[40rem] leading-relaxed text-slate-600 dark:text-slate-300">{children}</span>
      </span>
      <ChevronRight className="shrink-0 text-slate-400" />
    </Link>
  );
}
