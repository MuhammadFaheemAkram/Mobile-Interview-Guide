import type { ReactNode } from 'react';
import { comparisons, findPlatform, findTopic, platformGroups, platformStats, roundsOf, roundTracks } from '../content';
import { COMPARED } from '../content/compare';
import type { Platform } from '../content/types';
import { PlanForm } from '../components/PlanForm';
import { itemPath, itemTitle, PlanItemList } from '../components/PlanItems';
import { BookIcon, ChecklistIcon, ClockIcon, ChevronRight } from '../components/Icons';
import { TrackBadge } from '../components/TrackBadge';
import { primaryButton, ProgressBar, secondaryButton } from '../components/ui';
import { duration, plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { planStatus, type Plan } from '../lib/plan';
import { Link, navigate } from '../lib/router';
import { dueCards, startPlan, useDone, useDrill, useLastRead, usePlan } from '../lib/storage';

const HOME_FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'Short or full',
    text: 'Every topic has a short version of a few minutes: the overview, the traps, the critical questions and a recap.',
    icon: <BookIcon width={20} height={20} />,
  },
  {
    title: 'Misses come back',
    text: 'The drill brings a missed question back at the end of the round and again the next day, until you have it.',
    icon: <ClockIcon width={20} height={20} />,
  },
  {
    title: 'Yours, on this device',
    text: 'No account. It works offline for pages you have opened, and you can save your progress to a file.',
    icon: <ChecklistIcon width={20} height={20} />,
  },
];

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
    <div className="guide-surface guide-surface--home mx-auto max-w-6xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      {activePlan ? <TodayPanel plan={activePlan} /> : <StartPanel />}

      {resume.length > 0 && (
        <section className="home-section mt-12">
          <p className="section-eyebrow">Pick up where you left off</p>
          <h2 className="home-section-title">Continue reading</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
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

      <section className="home-section mt-16" aria-labelledby="explore-heading">
        <p className="section-eyebrow">A library for the whole interview</p>
        <h2 id="explore-heading" className="home-section-title">Or look something up</h2>
        <p className="home-section-intro">Every track, with concepts, internals, full answers and system design.</p>
        {platformGroups.map((group) => (
          <div key={group.name} className="mt-8">
            <h3 className="home-group-label">{group.name}</h3>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              {group.platforms.map((platform) => (
                <TrackCard key={platform.id} platform={platform} done={done} />
              ))}
              {group.platforms
                .filter((platform) => roundTracks.includes(platform))
                .map((platform) => (
                  <WideCard key={`${platform.id}-round`} to={`/${platform.id}/round`} title="Timed design round" tone="night">
                    45 minutes on the clock, one of {roundsOf(platform).length} cases, and the sample answer hidden until you stop. Then score yourself: mid-level, senior or staff.
                  </WideCard>
                ))}
            </div>
            {comparisons.length > 0 && group.platforms.some((platform) => COMPARED.some(([id]) => id === platform.id)) && (
              <WideCard className="mt-4" to="/compare" title="One question, four platforms" tone="spotlight">
                {comparisons.length} questions answered side by side for iOS, Android, Flutter and React Native. For lead roles, and for anyone changing platform.
              </WideCard>
            )}
          </div>
        ))}
      </section>

      <section className="home-benefits mt-16" aria-label="How the guide works">
        {HOME_FEATURES.map(({ title, text, icon }) => (
          <article key={title} className="home-benefit card">
            <span className="home-benefit-icon" aria-hidden="true">{icon}</span>
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
        <Link to="/progress" className="home-progress-link">
          Save or restore your progress <ChevronRight width={17} height={17} />
        </Link>
      </section>
    </div>
  );
}

function WideCard({
  to,
  title,
  className = '',
  tone = 'default',
  children,
}: {
  to: string;
  title: string;
  className?: string;
  tone?: 'default' | 'spotlight' | 'night';
  children: ReactNode;
}) {
  return (
    <Link to={to} className={`wide-feature wide-feature--${tone} group ${className}`}>
      <span className="wide-feature-copy">
        <span className="wide-feature-title">{title}</span>
        <span className="wide-feature-description">{children}</span>
      </span>
      <span className="wide-feature-arrow" aria-hidden="true"><ChevronRight /></span>
    </Link>
  );
}

function StartPanel() {
  return (
    <>
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero-copy">
          <p className="home-eyebrow"><span className="home-eyebrow-orbit" aria-hidden="true">✦</span> iOS · Android · Flutter · React Native · and more</p>
          <h1 id="home-title" className="home-headline">
            Interview coming up?<br />Start with <span className="home-headline-accent">what matters.</span>
          </h1>
          <p className="home-lede">
            Say when it is and how much time you have. You get a list for today, with the topics and questions a senior interviewer is most likely to ask at the top.
          </p>
          <div className="home-facts" aria-label="Guide highlights">
            <span><span className="home-fact-mark" aria-hidden="true">✦</span> 7 technology tracks</span>
            <span><span className="home-fact-mark" aria-hidden="true">✓</span> No sign-up</span>
            <span><span className="home-fact-mark" aria-hidden="true">⌁</span> Built for your phone</span>
          </div>
          <a className="home-plan-link" href="#build-plan">
            <ChecklistIcon width={18} height={18} /> Build my interview plan <ChevronRight width={18} height={18} />
          </a>
        </div>
        <QuestionPreview />
      </section>

      <section id="build-plan" className="home-plan-section" aria-labelledby="home-plan-title">
        <div className="home-plan-heading">
          <p className="section-eyebrow">Make it fit your week</p>
          <h2 id="home-plan-title" className="home-section-title">A plan that starts with your time.</h2>
          <p className="home-section-intro">Choose your track, interview date and daily study time. Your first list is ready right away.</p>
        </div>
        <div className="home-plan-panel card">
          <PlanForm
            submitLabel="Make my plan"
            onSubmit={(choice) => {
              startPlan(choice);
              navigate('/plan');
            }}
          />
        </div>
      </section>
    </>
  );
}

function QuestionPreview() {
  return (
    <div className="practice-showcase" aria-label="Example screen from a quick interview drill">
      <div className="preview-halo" aria-hidden="true" />
      <div className="preview-float preview-float--model" aria-hidden="true">
        <span className="preview-float-icon">✦</span>
        <span><strong>On-device AI</strong><small>Foundation Models</small></span>
      </div>
      <div className="phone-shell">
        <div className="phone-screen">
          <div className="phone-status">
            <span>9:41</span>
            <span className="phone-island"><span className="phone-timer-mark" aria-hidden="true" /> 01:30 <span className="phone-count">04 / 10</span></span>
            <span className="phone-signal" aria-label="Full signal"><i /><i /><i /><i /></span>
          </div>
          <div className="phone-progress" aria-hidden="true">
            {Array.from({ length: 10 }, (_, index) => <span key={index} className={index < 4 ? 'is-filled' : ''} />)}
          </div>
          <div className="phone-question-meta"><span>iOS · AI</span><span>Question 4</span></div>
          <h2 className="phone-question">How does the Foundation Models framework work on iOS?</h2>
          <div className="phone-options" aria-label="Example answer choices">
            <div className="phone-option"><span className="phone-option-letter">A</span><span>The app sends every prompt to a hosted model.</span></div>
            <div className="phone-option phone-option--selected"><span className="phone-option-letter">B</span><span>A local model, a session for context, and typed output.</span><span className="phone-option-check" aria-label="Selected">✓</span></div>
            <div className="phone-option"><span className="phone-option-letter">C</span><span>Each app bundles and chooses its own system model.</span></div>
          </div>
          <div className="phone-bottom-line" aria-hidden="true" />
        </div>
      </div>
      <div className="preview-float preview-float--privacy" aria-hidden="true">
        <span className="preview-privacy-mark">✓</span>
        <span><strong>Privacy first</strong><small>Know when it stays on-device</small></span>
      </div>
    </div>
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
    <section className="home-hero home-today" aria-labelledby="today-title">
      <div>
        <div className="home-today-heading">
          <TrackBadge platform={track} />
          <div>
            <p className="section-eyebrow">Your interview plan</p>
            <h1 id="today-title" className="home-today-title">
              {daysLeft > 1 ? `${daysLeft} days to go` : daysLeft === 1 ? "It's tomorrow" : daysLeft === 0 ? "It's today" : 'How did it go?'}
            </h1>
          </div>
        </div>
        <p className="home-lede home-today-lede">
          {track.name} interview. {daysLeft >= 1 && (open.length ? `About ${duration(minutesLeft)} left on today's list.` : "Today's list is done.")}
          {daysLeft === 0 && 'Warm up, then trust what you have done.'}
        </p>
        <div className="home-today-progress">
          <ProgressBar value={finished} max={total} label="Plan progress" />
          <p>{finished} of {total} done</p>
        </div>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row lg:flex-col lg:items-start xl:flex-row">
          {next && daysLeft >= 1 ? (
            <Link to={itemPath(plan, next)} className={primaryButton}>Start: {itemTitle(next)}</Link>
          ) : (
            <Link to="/plan" className={primaryButton}>Open the plan</Link>
          )}
          {next && daysLeft >= 1 && <Link to="/plan" className={secondaryButton}>See the whole plan</Link>}
        </div>
        {due > 0 && daysLeft >= 0 && (
          <p className="mt-5 font-semibold text-slate-700 dark:text-slate-300">
            <Link to={`/${plan.track}/drill?set=due`} className="text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300">
              {plural(due, 'question you missed is', 'questions you missed are')} back today
            </Link>
          </p>
        )}
      </div>
      <div className="home-today-list">
        {shown.length > 0 && daysLeft >= 1 && (
          <div className="today-list-panel card">
            <h2>Today</h2>
            <PlanItemList plan={plan} items={shown} />
            {open.length > shown.length && (
              <Link to="/plan" className="mt-3 inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
                And {open.length - shown.length} more <ChevronRight width={16} height={16} />
              </Link>
            )}
          </div>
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
    <article className="track-card card">
      <div className="track-card-heading">
        <TrackBadge platform={platform} />
        <h4 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          <Link to={`/${platform.id}`} className="hover:text-brand-700 dark:hover:text-brand-300">{platform.name}</Link>
        </h4>
        {!ready && <span className="chip ml-auto bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>}
      </div>
      <p className="mt-3 leading-relaxed text-slate-600 dark:text-slate-300">{platform.tagline}</p>
      {ready && (
        <>
          <p className="mt-3 text-sm font-semibold text-slate-500 dark:text-slate-400">
            {stats.topics} topics · {stats.questions.toLocaleString()} questions{completed > 0 && ` · ${completed} done`}
          </p>
          <div className="track-card-actions -mx-3 mt-auto flex flex-wrap pt-3">
            <Link to={`/${platform.id}/must-know`} className={link}>Must know</Link>
            <Link to={`/${platform.id}/drill`} className={link}>Quick drill</Link>
            <Link to={`/${platform.id}`} className={link}>All topics</Link>
          </div>
        </>
      )}
    </article>
  );
}
