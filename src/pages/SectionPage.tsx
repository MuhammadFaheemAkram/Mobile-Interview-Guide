import { lazy, Suspense, useEffect } from 'react';
import { levelLabel } from '../content';
import type { Platform, Section } from '../content/types';
import { Link } from '../lib/router';
import { useDone } from '../lib/storage';
import { CheckIcon, ChevronRight, ClockIcon, QuestionIcon } from '../components/Icons';

const Markdown = lazy(() => import('../markdown/Markdown'));

export function SectionPage({ platform, section }: { platform: Platform; section: Section }) {
  const done = useDone();
  const index = platform.sections.indexOf(section);
  const next = platform.sections[index + 1];

  useEffect(() => {
    document.title = `${section.title} · ${platform.name} · Mobile Interview Guide`;
  }, [platform, section]);

  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <nav className="mb-3 flex items-center gap-1 text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to={`/${platform.id}`} className="hover:text-slate-900 dark:hover:text-white">
          {platform.name}
        </Link>
        <ChevronRight width={14} height={14} />
        <span>Section {String(index).padStart(2, '0')}</span>
      </nav>
      <h1 className="text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">{section.title}</h1>
      {section.summary && <p className="mt-3 text-lg text-slate-600 dark:text-slate-300">{section.summary}</p>}
      {section.intro && (
        <div className="article prose prose-slate mt-6 dark:prose-invert">
          <Suspense fallback={null}>
            <Markdown source={section.intro} />
          </Suspense>
        </div>
      )}

      <ol className="mt-8 space-y-3">
        {section.topics.map((topic, position) => (
          <li key={topic.id}>
            <Link to={`/${topic.id}`} className="card group flex gap-4 p-5 hover:border-brand-300 dark:hover:border-brand-700">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold ${done[topic.id] ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300'}`}>
                {done[topic.id] ? <CheckIcon width={16} height={16} strokeWidth={3} /> : position + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-lg font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                  {topic.title}
                </span>
                {topic.summary && <span className="mt-1 block text-sm leading-relaxed text-slate-600 dark:text-slate-400">{topic.summary}</span>}
                <span className="mt-2.5 flex flex-wrap items-center gap-3 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <span className={`chip chip-${topic.level}`}>{levelLabel[topic.level] ?? topic.level}</span>
                  <span className="inline-flex items-center gap-1">
                    <ClockIcon width={14} height={14} /> {topic.minutes} min
                  </span>
                  {topic.questions > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <QuestionIcon width={14} height={14} /> {topic.questions} questions
                    </span>
                  )}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ol>

      {next && (
        <Link to={`/${next.id}`} className="mt-10 flex items-center justify-end gap-1 font-bold text-brand-700 hover:underline dark:text-brand-300">
          Next section: {next.title} <ChevronRight width={18} height={18} />
        </Link>
      )}
    </div>
  );
}
