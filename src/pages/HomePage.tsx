import { platformGroups, platformStats, findTopic } from '../content';
import { Link } from '../lib/router';
import { useDone, useLastRead } from '../lib/storage';
import { BookIcon, ChevronRight, LayersIcon, QuestionIcon } from '../components/Icons';

export function HomePage() {
  const done = useDone();
  const lastRead = useLastRead();
  const resume = Object.values(lastRead)
    .map((id) => findTopic(id))
    .filter((ref) => ref !== undefined);

  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-10 sm:px-8 sm:pt-16">
      <section className="max-w-3xl">
        <p className="text-sm font-bold uppercase tracking-[0.16em] text-brand-600 dark:text-brand-300">
          Senior interview preparation
        </p>
        <h1 className="mt-3 text-4xl font-extrabold leading-[1.05] tracking-tight text-slate-900 dark:text-white sm:text-6xl">
          Know the why, not just the API.
        </h1>
        <p className="mt-5 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
          Concepts, internals, interview questions with full answers, design patterns, concurrency, testing, CI/CD and
          system design, for mobile, Python backend and AI engineers. Each topic loads on its own, works offline once opened,
          and reads well on a phone, a tablet or a laptop.
        </p>
      </section>

      {resume.length > 0 && (
        <section className="mt-10">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">Continue reading</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {resume.map(({ platform, section, topic }) => (
              <Link key={topic.id} to={`/${topic.id}`} className="card group flex items-center gap-4 p-4 hover:border-brand-300 dark:hover:border-brand-700">
                <span className="h-10 w-1.5 shrink-0 rounded-full" style={{ background: platform.accent }} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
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

      {platformGroups.map((group) => (
        <section key={group.name} className="mt-12">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">{group.name}</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {group.platforms.map((platform) => {
              const stats = platformStats(platform);
              const ready = platform.status === 'ready' && stats.topics > 0;
              const completed = platform.sections.flatMap((section) => section.topics).filter((topic) => done[topic.id]).length;
              return (
                <Link
                  key={platform.id}
                  to={`/${platform.id}`}
                  className="card group relative overflow-hidden p-6 transition-shadow hover:shadow-lg hover:shadow-slate-200/60 dark:hover:shadow-none"
                >
                  <span className="absolute inset-x-0 top-0 h-1" style={{ background: platform.accent }} />
                  <div className="flex items-center justify-between">
                    <h3 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">{platform.name}</h3>
                    {ready ? (
                      <span className="chip bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">Ready</span>
                    ) : (
                      <span className="chip bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">Coming next</span>
                    )}
                  </div>
                  <p className="mt-2 text-slate-600 dark:text-slate-300">{platform.tagline}</p>
                  {ready && (
                    <>
                      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-sm font-semibold text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <LayersIcon width={16} height={16} /> {stats.sections} sections
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <BookIcon width={16} height={16} /> {stats.topics} topics
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <QuestionIcon width={16} height={16} /> {stats.questions} questions
                        </span>
                      </div>
                      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div className="h-full rounded-full bg-brand-500" style={{ width: `${(completed / stats.topics) * 100}%` }} />
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-slate-400">
                        {completed} of {stats.topics} topics done
                      </p>
                    </>
                  )}
                </Link>
              );
            })}
          </div>
        </section>
      ))}

      <section className="mt-16 grid gap-8 sm:grid-cols-3">
        {[
          ['Same shape everywhere', 'Every topic runs Overview, How it works, Code, Traps, Interview questions, Problems, Recap.'],
          ['Practice mode', 'Hide every answer, read the question, answer out loud, then open the card to check yourself.'],
          ['Built to grow', 'Content lives in Markdown files. Add a file and the guide picks it up, with search and navigation.'],
        ].map(([title, text]) => (
          <div key={title}>
            <h3 className="font-extrabold text-slate-900 dark:text-white">{title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{text}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
