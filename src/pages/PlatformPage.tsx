import { cases, comparisons, paths, platformStats, findTopic, roundsOf } from '../content';
import { COMPARED } from '../content/compare';
import type { Platform } from '../content/types';
import { Link } from '../lib/router';
import { usePageMeta } from '../lib/meta';
import { MAX_STARS, trackStars } from '../lib/score';
import { dueCards, resetProgress, useDone, useDrill, useLastRead, useAttempts, useCases, usePlan, useQuick } from '../lib/storage';
import { plural } from '../lib/day';
import { CheckIcon, ChevronRight } from '../components/Icons';
import { ReadinessPanel } from '../components/Readiness';
import { Stars } from '../components/Stars';
import { TrackBadge } from '../components/TrackBadge';
import { MustKnowMark, primaryButton } from '../components/ui';

export function PlatformPage({ platform }: { platform: Platform }) {
  const done = useDone();
  const attempts = useAttempts();
  const ways = useCases();
  const lastRead = useLastRead();
  const drill = useDrill();
  const quick = useQuick();
  const plan = usePlan();
  const stats = platformStats(platform);
  usePageMeta(`/${platform.id}`, `${platform.name} interview guide`, `${platform.tagline}. ${stats.topics} topics and ${stats.questions.toLocaleString('en')} interview questions with answers.`);
  const resume = lastRead[platform.id] ? findTopic(lastRead[platform.id]) : undefined;
  const first = platform.sections[0]?.topics[0];
  const allIds = platform.sections.flatMap((section) => section.topics.map((topic) => topic.id));
  const completed = allIds.filter((id) => done[id]).length;

  if (stats.topics === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 pb-24 pt-12 sm:px-8">
        <span className="chip bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>
        <div className="mt-4 flex items-center gap-4">
          <TrackBadge platform={platform} size="lg" />
          <h1 className="text-4xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{platform.name}</h1>
        </div>
        <p className="mt-3 lede">{platform.tagline}</p>
        <p className="mt-6 leading-relaxed text-slate-600 dark:text-slate-400">
          This track will follow the same structure as the others: the language, internals, concurrency, architecture,
          data, performance, testing, delivery, system design, problem solving and senior questions. Its content is on
          the way.
        </p>
        <Link to="/" className={`${primaryButton} mt-8`}>
          Choose another track <ChevronRight width={18} height={18} />
        </Link>
      </div>
    );
  }

  const due = dueCards(drill, platform.id).length + dueCards(quick, platform.id).length;
  const stars = trackStars(platform, drill, quick);
  const started = Object.values(quick.cards).some((card) => card.topic.startsWith(`${platform.id}/`)) || Object.values(drill.cards).some((card) => card.topic.startsWith(`${platform.id}/`));
  const mustKnow = platform.sections.flatMap((section) => section.topics).filter((topic) => topic.mustKnow);
  const inSteps = mustKnow.filter((topic) => topic.steps && !done[topic.id]).sort((a, b) => a.mustKnow! - b.mustKnow!).slice(0, 3);
  const rounds = roundsOf(platform).length;
  const written = platform.exercises.length;
  const solved = platform.exercises.filter(({ id }) => attempts[`${platform.id}/${id}`]?.solved).length;
  const stories = cases.filter(({ tracks }) => tracks.includes(platform.id));
  const closed = stories.filter(({ id }) => ways[id]?.solved).length;
  const coach: [to: string, title: string, text: string][] = [
    ...(rounds ? [[`/${platform.id}/round`, 'Timed design round', `45 minutes, one of ${rounds} cases, the answer hidden. Then score yourself.`] as [string, string, string]] : []),
    plan?.track === platform.id
      ? ['/plan', "Today's plan", 'Your list for the days left before the interview.']
      : [`/plan?track=${platform.id}`, 'Make a plan', 'Say how many days you have and get a list for each one.'],
    [`/${platform.id}/must-know`, 'What you must know', `${mustKnow.length} topics and ${platform.critical.length} questions, most important first.`],
    [`/${platform.id}/drill`, 'Quick drill', due > 0 ? `${plural(due, 'question is', 'questions are')} back today.` : 'Tap the right answer, find the bug, or say it out loud. Earn stars and a readiness score.'],
    [`/${platform.id}/mock`, 'Mock interview', '20 or 30 minutes out loud, with follow-ups. A score sheet at the end.'],
    ...(written ? [[`/${platform.id}/exercises`, 'Write it and run it', solved ? `${solved} of ${written} exercises solved.` : `${written} exercises. Your code runs on the page and is checked at once.`] as [string, string, string]] : []),
    ...(stories.length ? [[stories.length === 1 ? `/cases/${stories[0].id}` : `/cases?track=${platform.id}`, 'What would you do next?', closed ? `${closed} of ${plural(stories.length, 'case')} solved.` : stories.length === 1 ? `${stories[0].title}. Find out why, one choice at a time.` : `${stories.length} cases where something breaks. You choose what to look at.`] as [string, string, string]] : []),
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <TrackBadge platform={platform} size="lg" />
      <h1 className="mt-5 text-4xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-5xl">{platform.name}</h1>
      <p className="lede mt-4 max-w-[42rem]">{platform.tagline}</p>
      <p className="mt-4 text-[0.9375rem] text-slate-500 dark:text-slate-400">
        {stats.sections} sections, {stats.topics} topics, {stats.questions.toLocaleString()} interview questions, about{' '}
        {Math.round(stats.minutes / 60)} hours of reading
      </p>

      <div className={`mt-8 grid gap-3 ${coach.length > 3 ? 'sm:grid-cols-2' : 'md:grid-cols-3'}`}>
        {coach.map(([to, title, text], index) => (
          <Link
            key={to}
            to={to}
            className={`coach-card ${index === 0 ? 'coach-card--featured' : ''}`}
          >
            <span className="coach-card__title">
              {title} <ChevronRight className="shrink-0" />
            </span>
            <span className="coach-card__copy">{text}</span>
          </Link>
        ))}
      </div>

      {started && <ReadinessPanel platform={platform} className="mt-4" />}

      {inSteps.length > 0 && (
        <p className="mt-5 leading-relaxed text-slate-600 dark:text-slate-400">
          Only a few minutes? Learn in short steps, with a question after each:{' '}
          {inSteps.map(({ id, title }) => (
            <span key={id}>
              <Link to={`/${id}?view=steps`} className="text-link">
                {title}
              </Link>
              {', '}
            </span>
          ))}
          or any{' '}
          <Link to={`/${platform.id}/must-know`} className="text-link">
            must-know topic
          </Link>
          .
        </p>
      )}

      {comparisons.length > 0 && COMPARED.some(([id]) => id === platform.id) && (
        <p className="mt-5 leading-relaxed text-slate-600 dark:text-slate-400">
          Going for a lead role, or changing platform?{' '}
          <Link to="/compare" className="text-link">
            See {comparisons.length} questions answered for all four platforms
          </Link>
        </p>
      )}

      {paths.some((path) => path.tracks[0] === platform.id) && (
        <p className="mt-3 leading-relaxed text-slate-600 dark:text-slate-400">
          No interview date, but a goal? Follow a career path:{' '}
          {paths
            .filter((path) => path.tracks[0] === platform.id)
            .map((path, index, list) => (
              <span key={path.slug}>
                <Link to={`/paths/${path.slug}`} className="text-link">
                  {path.title}
                </Link>
                {index < list.length - 2 ? ', ' : index === list.length - 2 ? ' or ' : '.'}
              </span>
            ))}
        </p>
      )}

      <div className="mt-14 flex flex-wrap items-center gap-x-6 gap-y-2">
        <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">The whole track</h2>
        {resume ? (
          <Link to={`/${resume.topic.id}`} className="inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
            Continue: {resume.topic.title} <ChevronRight width={18} height={18} className="shrink-0" />
          </Link>
        ) : (
          first && (
            <Link to={`/${first.id}`} className="inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
              Start with {first.title} <ChevronRight width={18} height={18} className="shrink-0" />
            </Link>
          )
        )}
        {completed > 0 && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Clear your finished topics for ${platform.name}? This only affects this device.`)) resetProgress(allIds);
            }}
            className="min-h-11 rounded-xl px-3 text-sm font-semibold text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            Reset progress ({completed} done)
          </button>
        )}
      </div>

      <ol className="mt-6 border-b border-slate-200 dark:border-slate-800">
        {platform.sections.map((section, index) => {
          const sectionDone = section.topics.filter((topic) => done[topic.id]).length;
          const questions = section.topics.reduce((sum, topic) => sum + topic.questions, 0);
          const earned = section.topics.reduce((sum, topic) => sum + (stars.get(topic.id) ?? 0), 0);
          const starsOf = section.topics.filter((topic) => stars.has(topic.id)).length * MAX_STARS;
          return (
            <li key={section.id} className="grid gap-x-10 gap-y-4 border-t border-slate-200 py-8 dark:border-slate-800 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div>
                <p className="text-sm tabular-nums text-slate-500 dark:text-slate-400">{String(index).padStart(2, '0')}</p>
                <h3 className="mt-1 font-serif text-[1.375rem] font-semibold leading-snug tracking-tight text-slate-900 dark:text-slate-100">
                  <Link to={`/${section.id}`} className="tap inline-block hover:text-brand-700 dark:hover:text-brand-300">
                    {section.title}
                  </Link>
                </h3>
                {section.summary && <p className="mt-2 text-[0.9375rem] leading-relaxed text-slate-600 dark:text-slate-400">{section.summary}</p>}
                <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
                  {sectionDone > 0 ? `${sectionDone} of ${section.topics.length} topics done` : plural(section.topics.length, 'topic')}, {plural(questions, 'question')}
                  {earned > 0 && `, ${earned} of ${starsOf} stars`}
                </p>
              </div>
              <ul className="md:pt-5">
                {section.topics.map((topic) => (
                  <li key={topic.id}>
                    <Link to={`/${topic.id}`} className="group flex min-h-11 items-start gap-3 py-2 leading-snug text-slate-700 hover:text-brand-700 dark:text-slate-300 dark:hover:text-brand-300">
                      <span className={`mt-0.5 flex h-[1.125rem] w-[1.125rem] shrink-0 items-center justify-center rounded-full ${done[topic.id] ? 'bg-emerald-700 text-white' : 'border border-slate-400 dark:border-slate-500'}`}>
                        {done[topic.id] && <CheckIcon width={11} height={11} strokeWidth={3.5} />}
                      </span>
                      <span className="flex-1 font-medium">
                        {topic.title}
                        {topic.mustKnow && <MustKnowMark />}
                      </span>
                      {(stars.get(topic.id) ?? 0) > 0 && <Stars count={stars.get(topic.id)!} size={14} className="mt-1 shrink-0" />}
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
