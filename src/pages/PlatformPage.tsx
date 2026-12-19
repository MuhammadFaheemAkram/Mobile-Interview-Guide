import { platformStats, findTopic } from '../content';
import type { Platform } from '../content/types';
import { Link } from '../lib/router';
import { resetProgress, useDone, useLastRead } from '../lib/storage';
import { CheckIcon, ChevronRight } from '../components/Icons';

export function PlatformPage({ platform }: { platform: Platform }) {
  const done = useDone();
  const lastRead = useLastRead();
  const stats = platformStats(platform);
  const resume = lastRead[platform.id] ? findTopic(lastRead[platform.id]) : undefined;
  const first = platform.sections[0]?.topics[0];
  const allIds = platform.sections.flatMap((section) => section.topics.map((topic) => topic.id));
  const completed = allIds.filter((id) => done[id]).length;

  if (stats.topics === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 pb-24 pt-12 sm:px-8">
        <span className="chip bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>
        <h1 className="mt-4 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">{platform.name}</h1>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-300">{platform.tagline}</p>
        <p className="mt-6 leading-relaxed text-slate-600 dark:text-slate-400">
          This platform follows the same structure as Flutter: the language, concurrency, framework internals, UI, state
          and architecture, data, platform integration, performance, testing, delivery, system design, problem solving
          and senior questions. Its content is on the way.
        </p>
        <Link to="/flutter" className="mt-8 inline-flex items-center gap-1 rounded-xl bg-slate-900 px-5 py-3 font-bold text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900">
          Read the Flutter guide <ChevronRight width={18} height={18} />
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <div className="h-1 w-16 rounded-full" style={{ background: platform.accent }} />
      <h1 className="mt-4 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-5xl">{platform.name}</h1>
      <p className="mt-3 max-w-2xl text-lg text-slate-600 dark:text-slate-300">{platform.tagline}</p>
      <p className="mt-4 text-sm font-semibold text-slate-500 dark:text-slate-400">
        {stats.sections} sections · {stats.topics} topics · {stats.questions} interview questions · about{' '}
        {Math.round(stats.minutes / 60)} hours of reading
      </p>

      <div className="mt-6 flex flex-wrap gap-3">
        {resume ? (
          <Link to={`/${resume.topic.id}`} className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-5 py-3 font-bold text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200">
            Continue: {resume.topic.title} <ChevronRight width={18} height={18} />
          </Link>
        ) : (
          first && (
            <Link to={`/${first.id}`} className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-5 py-3 font-bold text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200">
              Start with {first.title} <ChevronRight width={18} height={18} />
            </Link>
          )
        )}
        {completed > 0 && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Clear your progress for ${platform.name}? This only affects this device.`)) resetProgress(allIds);
            }}
            className="rounded-xl px-4 py-3 text-sm font-semibold text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            Reset progress ({completed} done)
          </button>
        )}
      </div>

      <div className="mt-10 grid gap-4 md:grid-cols-2">
        {platform.sections.map((section, index) => {
          const sectionDone = section.topics.filter((topic) => done[topic.id]).length;
          const questions = section.topics.reduce((sum, topic) => sum + topic.questions, 0);
          return (
            <div key={section.id} className="card flex flex-col p-5">
              <Link to={`/${section.id}`} className="group">
                <span className="text-xs font-bold tabular-nums text-slate-400">{String(index).padStart(2, '0')}</span>
                <h2 className="text-xl font-extrabold tracking-tight text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                  {section.title}
                </h2>
              </Link>
              {section.summary && <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{section.summary}</p>}
              <ul className="mt-4 space-y-1">
                {section.topics.map((topic) => (
                  <li key={topic.id}>
                    <Link to={`/${topic.id}`} className="flex items-start gap-2 rounded-lg py-1 text-[0.95rem] font-semibold text-slate-700 hover:text-brand-700 dark:text-slate-300 dark:hover:text-brand-300">
                      <span className={`mt-1.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${done[topic.id] ? 'bg-emerald-500 text-white' : 'border-2 border-slate-300 dark:border-slate-600'}`}>
                        {done[topic.id] && <CheckIcon width={10} height={10} strokeWidth={4} />}
                      </span>
                      <span className="flex-1">{topic.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-auto pt-4 text-xs font-semibold text-slate-400">
                {sectionDone}/{section.topics.length} done · {questions} questions
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
