import { comparisons, paths, platformStats, findTopic, roundsOf } from '../content';
import { COMPARED } from '../content/compare';
import type { Platform } from '../content/types';
import { Link } from '../lib/router';
import { usePageMeta } from '../lib/meta';
import { MAX_STARS, trackStars } from '../lib/score';
import { dueCards, resetProgress, useDone, useDrill, useLastRead, usePlan, useQuick } from '../lib/storage';
import { plural } from '../lib/day';
import { CheckIcon, ChevronRight } from '../components/Icons';
import { ReadinessPanel } from '../components/Readiness';
import { Stars } from '../components/Stars';
import { TrackBadge } from '../components/TrackBadge';

export function PlatformPage({ platform }: { platform: Platform }) {
  const done = useDone();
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
      <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-12 sm:px-8">
        <span className="chip bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>
        <div className="mt-4 flex items-center gap-4">
          <TrackBadge platform={platform} size="lg" />
          <h1 className="text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">{platform.name}</h1>
        </div>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-300">{platform.tagline}</p>
        <p className="mt-6 leading-relaxed text-slate-600 dark:text-slate-400">
          This track will follow the same structure as the others: the language, internals, concurrency, architecture,
          data, performance, testing, delivery, system design, problem solving and senior questions. Its content is on
          the way.
        </p>
        <Link to="/" className="guide-primary-action mt-8 inline-flex items-center gap-1 rounded-xl px-5 py-3 font-bold text-white">
          Choose another track <ChevronRight width={18} height={18} />
        </Link>
      </div>
    );
  }

  const due = dueCards(drill, platform.id).length + dueCards(quick, platform.id).length;
  const stars = trackStars(platform, drill, quick);
  const started = Object.values(quick.cards).some((card) => card.topic.startsWith(`${platform.id}/`)) || Object.values(drill.cards).some((card) => card.topic.startsWith(`${platform.id}/`));
  const mustKnow = platform.sections.flatMap((section) => section.topics).filter((topic) => topic.mustKnow);
  const rounds = roundsOf(platform).length;
  const coach: [to: string, title: string, text: string][] = [
    ...(rounds ? [[`/${platform.id}/round`, 'Timed design round', `45 minutes, one of ${rounds} cases, the answer hidden. Then score yourself.`] as [string, string, string]] : []),
    plan?.track === platform.id
      ? ['/plan', "Today's plan", 'Your list for the days left before the interview.']
      : [`/plan?track=${platform.id}`, 'Make a plan', 'Say how many days you have and get a list for each one.'],
    [`/${platform.id}/must-know`, 'What you must know', `${mustKnow.length} topics and ${platform.critical.length} questions, most important first.`],
    [`/${platform.id}/drill`, 'Quick drill', due > 0 ? `${plural(due, 'question is', 'questions are')} back today.` : 'Tap the right answer, find the bug, or say it out loud. Earn stars and a readiness score.'],
  ];

  return (
    <div className="guide-surface mx-auto max-w-5xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <div className="platform-hero">
        <TrackBadge platform={platform} size="lg" />
        <div>
          <p className="section-eyebrow">Interview track</p>
          <h1 className="mt-1 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-5xl">{platform.name}</h1>
          <p className="mt-3 max-w-2xl text-lg text-slate-600 dark:text-slate-300">{platform.tagline}</p>
          <p className="mt-4 text-sm font-semibold text-slate-500 dark:text-slate-400">
            {stats.sections} sections · {stats.topics} topics · {stats.questions} interview questions · about{' '}
            {Math.round(stats.minutes / 60)} hours of reading
          </p>
        </div>
      </div>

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

      {comparisons.length > 0 && COMPARED.some(([id]) => id === platform.id) && (
        <p className="mt-5 leading-relaxed text-slate-600 dark:text-slate-400">
          Going for a lead role, or changing platform?{' '}
          <Link to="/compare" className="font-bold text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300">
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
                <Link to={`/paths/${path.slug}`} className="font-bold text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300">
                  {path.title}
                </Link>
                {index < list.length - 2 ? ', ' : index === list.length - 2 ? ' or ' : '.'}
              </span>
            ))}
        </p>
      )}

      <div className="mt-14 flex flex-wrap items-center gap-x-6 gap-y-2">
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">The whole track</h2>
        {resume ? (
          <Link to={`/${resume.topic.id}`} className="inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
            Continue: {resume.topic.title} <ChevronRight width={18} height={18} className="shrink-0" />
          </Link>
        ) : (
          first && (
            <Link to={`/${first.id}`} className="inline-flex min-h-11 items-center gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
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

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {platform.sections.map((section, index) => {
          const sectionDone = section.topics.filter((topic) => done[topic.id]).length;
          const questions = section.topics.reduce((sum, topic) => sum + topic.questions, 0);
          const earned = section.topics.reduce((sum, topic) => sum + (stars.get(topic.id) ?? 0), 0);
          const starsOf = section.topics.filter((topic) => stars.has(topic.id)).length * MAX_STARS;
          return (
            <div key={section.id} className="card flex flex-col p-5">
              <Link to={`/${section.id}`} className="group">
                <span className="text-xs font-bold tabular-nums text-slate-400">{String(index).padStart(2, '0')}</span>
                <h3 className="text-xl font-extrabold tracking-tight text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                  {section.title}
                </h3>
              </Link>
              {section.summary && <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{section.summary}</p>}
              <ul className="mt-4 space-y-1">
                {section.topics.map((topic) => (
                  <li key={topic.id}>
                    <Link to={`/${topic.id}`} className="flex items-start gap-2 rounded-lg py-1 text-[0.95rem] font-semibold text-slate-700 hover:text-brand-700 dark:text-slate-300 dark:hover:text-brand-300">
                      <span className={`mt-1.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${done[topic.id] ? 'bg-emerald-500 text-white' : 'border-2 border-slate-300 dark:border-slate-600'}`}>
                        {done[topic.id] && <CheckIcon width={10} height={10} strokeWidth={4} />}
                      </span>
                      <span className="flex-1">
                        {topic.title}
                        {topic.mustKnow && (
                          <span className="ml-1.5 text-amber-600 dark:text-amber-400" title="Must know">
                            <span aria-hidden="true">◆</span>
                            <span className="sr-only"> (must know)</span>
                          </span>
                        )}
                      </span>
                      {(stars.get(topic.id) ?? 0) > 0 && <Stars count={stars.get(topic.id)!} size={14} className="mt-1 shrink-0" />}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-auto pt-4 text-xs font-semibold text-slate-400">
                {sectionDone}/{section.topics.length} done · {questions} questions{earned > 0 && ` · ${earned} of ${starsOf} stars`}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
