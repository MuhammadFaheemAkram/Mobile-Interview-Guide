import { Suspense } from 'react';
import { levelLabel } from '../content';
import type { Platform, Section } from '../content/types';
import { Link } from '../lib/router';
import { usePageMeta } from '../lib/meta';
import { trackStars } from '../lib/score';
import { setView, useDone, useDrill, useQuick, useView } from '../lib/storage';
import { Stars } from '../components/Stars';
import { MustKnowChip, secondaryButton, Segmented } from '../components/ui';
import { duration, plural } from '../lib/day';
import { CheckIcon, ChevronRight } from '../components/Icons';
import { Markdown } from '../markdown/lazy';

export function SectionPage({ platform, section }: { platform: Platform; section: Section }) {
  const done = useDone();
  const index = platform.sections.indexOf(section);
  const next = platform.sections[index + 1];

  const view = useView();
  const stars = trackStars(platform, useDrill(), useQuick());
  const full = section.topics.reduce((sum, topic) => sum + topic.minutes, 0);
  const short = section.topics.reduce((sum, topic) => sum + (topic.short ?? topic.minutes), 0);
  usePageMeta(`/${section.id}`, `${section.title} · ${platform.name}`, section.summary);

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 sm:px-10 sm:pt-14">
      <nav className="mb-3 flex items-center gap-1 text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to={`/${platform.id}`} className="tap hover:text-slate-900 dark:hover:text-slate-100">
          {platform.name}
        </Link>
        <ChevronRight width={14} height={14} />
        <span>Section {index}</span>
      </nav>
      <h1 className="text-[2.125rem] font-semibold leading-tight tracking-tight sm:text-[2.875rem] text-slate-900 dark:text-slate-100">{section.title}</h1>
      {section.summary && <p className="mt-3 lede">{section.summary}</p>}
      {section.intro && (
        <div className="article prose prose-slate mt-6 dark:prose-invert">
          <Suspense fallback={null}>
            <Markdown source={section.intro} />
          </Suspense>
        </div>
      )}

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Segmented
          label="Open topics in"
          options={[
            { value: 'short', name: 'Short', note: duration(short) },
            { value: 'full', name: 'Full', note: duration(full) },
          ]}
          value={view}
          onChange={setView}
        />
        {section.topics.some((topic) => stars.has(topic.id)) && (
          <Link to={`/${platform.id}/drill?quiz=section&of=${section.slug}`} className={secondaryButton}>
            Quiz this section
          </Link>
        )}
        {section.topics.some((topic) => topic.questions > 0) && (
          <Link to={`/${platform.id}/drill?set=section&of=${section.slug}`} className={secondaryButton}>
            Say it out loud
          </Link>
        )}
      </div>

      <ol className="mt-10 border-b border-slate-200 dark:border-slate-800">
        {section.topics.map((topic, position) => (
          <li key={topic.id} className="border-t border-slate-200 dark:border-slate-800">
            <Link to={`/${topic.id}`} className="group flex gap-5 py-6">
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm tabular-nums ${done[topic.id] ? 'bg-emerald-700 text-white' : 'border border-slate-300 text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
                {done[topic.id] ? <CheckIcon width={15} height={15} strokeWidth={3} aria-label="Done" /> : position + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-serif text-[1.3125rem] font-semibold leading-snug tracking-tight text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">{topic.title}</span>
                {topic.summary && <span className="mt-1.5 block leading-relaxed text-slate-600 dark:text-slate-400">{topic.summary}</span>}
                <span className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-500 dark:text-slate-400">
                  {topic.mustKnow && <MustKnowChip />}
                  <span className={`chip chip-${topic.level}`}>{levelLabel[topic.level] ?? topic.level}</span>
                  <span>{topic.short !== undefined ? `${topic.short} min short, ${topic.minutes} min full` : `${topic.minutes} min`}</span>
                  {topic.questions > 0 && <span>{plural(topic.questions, 'question')}</span>}
                  {stars.has(topic.id) && <Stars count={stars.get(topic.id)!} size={15} />}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ol>

      {next && (
        <Link to={`/${next.id}`} className="tap mt-10 flex items-center justify-end gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
          Next section: {next.title} <ChevronRight width={18} height={18} />
        </Link>
      )}
    </div>
  );
}
