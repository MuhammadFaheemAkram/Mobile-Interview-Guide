import { useEffect, useRef, useState } from 'react';
import type { Platform } from '../content/types';
import { Link } from '../lib/router';
import { cases, findPath, paths, roundTracks } from '../content';
import { useDone, useMyPath } from '../lib/storage';
import { CheckIcon, ChevronDown } from './Icons';
import { TrackBadge } from './TrackBadge';
import { MustKnowMark } from './ui';

interface SidebarProps {
  platform: Platform;
  activeSection?: string;
  activeTopic?: string;
  onNavigate?: () => void;
}

const shortcut =
  'flex min-h-11 items-center rounded-lg px-2.5 text-[0.9375rem] font-medium text-slate-700 transition-colors hover:bg-slate-100 lg:min-h-10 aria-[current=page]:bg-slate-100 aria-[current=page]:font-semibold aria-[current=page]:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:aria-[current=page]:bg-slate-800 dark:aria-[current=page]:text-slate-100';

export function Sidebar({ platform, activeSection, activeTopic, onNavigate }: SidebarProps) {
  const done = useDone();
  const path = findPath(useMyPath()?.slug);
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    activeSection ? { [activeSection]: true } : {},
  );
  const activeRef = useRef<HTMLAnchorElement>(null);

  // Opening a topic from search or prev/next expands its section.
  useEffect(() => {
    if (activeSection) setOpen((previous) => ({ ...previous, [activeSection]: true }));
  }, [activeSection]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeTopic]);

  const total = platform.sections.reduce((sum, section) => sum + section.topics.length, 0);
  const completed = platform.sections.reduce(
    (sum, section) => sum + section.topics.filter((topic) => done[topic.id]).length,
    0,
  );

  return (
    <nav aria-label={`${platform.name} topics`} className="flex h-full flex-col">
      <div className="px-5 pb-3 pt-6">
        <Link
          to={`/${platform.id}`}
          onClick={onNavigate}
          className="flex min-h-11 items-center gap-3 pr-10 font-serif text-xl font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 lg:pr-0"
        >
          <TrackBadge platform={platform} size="sm" />
          {platform.name}
        </Link>
        {total > 0 && (
          <div className="mt-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {completed} of {total} topics done
            </p>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className="h-full rounded-full bg-emerald-700 transition-all dark:bg-emerald-500"
                style={{ width: `${(completed / total) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="mx-2.5 border-b border-slate-200 pb-3 dark:border-slate-800">
        {platform.critical.length > 0 && (
          <Link to={`/${platform.id}/must-know`} onClick={onNavigate} aria-current={activeSection === 'must-know' ? 'page' : undefined} className={shortcut}>
            Must know
          </Link>
        )}
        <Link to={`/${platform.id}/drill`} onClick={onNavigate} className={shortcut}>
          Quick drill
        </Link>
        <Link to={`/${platform.id}/mock`} onClick={onNavigate} className={shortcut}>
          Mock interview
        </Link>
        {platform.exercises.length > 0 && (
          <Link to={`/${platform.id}/exercises`} onClick={onNavigate} aria-current={activeSection === 'exercises' ? 'page' : undefined} className={shortcut}>
            Exercises
          </Link>
        )}
        {cases.some(({ tracks }) => tracks.includes(platform.id)) && (
          <Link to={`/cases?track=${platform.id}`} onClick={onNavigate} className={shortcut}>
            Cases to solve
          </Link>
        )}
        {roundTracks.includes(platform) && (
          <Link to={`/${platform.id}/round`} onClick={onNavigate} className={`${shortcut}`}>
            Timed design round
          </Link>
        )}
        {paths.length > 0 && (
          <Link to={path ? `/paths/${path.slug}` : '/paths'} onClick={onNavigate} className={`${shortcut} lg:hidden`}>
            {path ? 'My career path' : 'Career paths'}
          </Link>
        )}
      </div>

      <div className="scrollbar-thin flex-1 overflow-y-auto overscroll-contain px-2.5 py-3">
        {platform.sections.map((section, index) => {
          const isOpen = open[section.slug] ?? false;
          const sectionDone = section.topics.filter((topic) => done[topic.id]).length;
          return (
            <div key={section.id} className="mb-0.5">
              <button
                type="button"
                onClick={() => setOpen((previous) => ({ ...previous, [section.slug]: !isOpen }))}
                aria-expanded={isOpen}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-3 text-left text-[0.9375rem] font-semibold transition-colors lg:py-2.5 ${
                  activeSection === section.slug
                    ? 'text-slate-900 dark:text-slate-100'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="w-5 shrink-0 text-xs font-normal tabular-nums text-slate-500 dark:text-slate-400">
                  {String(index).padStart(2, '0')}
                </span>
                <span className="flex-1 leading-snug">{section.title}</span>
                {sectionDone > 0 && (
                  <span className="text-xs font-normal tabular-nums text-slate-500 dark:text-slate-400">
                    {sectionDone}/{section.topics.length}
                  </span>
                )}
                <ChevronDown
                  width={16}
                  height={16}
                  className={`shrink-0 text-slate-400 transition-transform ${isOpen ? '' : '-rotate-90'}`}
                />
              </button>
              {isOpen && (
                <ul className="mb-3 ml-[1.15rem] border-l border-slate-200 dark:border-slate-800">
                  {section.topics.map((topic) => {
                    const active = topic.id === activeTopic;
                    return (
                      <li key={topic.id}>
                        <Link
                          to={`/${topic.id}`}
                          onClick={onNavigate}
                          ref={active ? activeRef : undefined}
                          aria-current={active ? 'page' : undefined}
                          className={`-ml-px flex items-start gap-2 border-l-2 py-3 pl-4 pr-2 text-[0.9375rem] leading-snug transition-colors lg:py-2 ${
                            active
                              ? 'border-brand-700 font-semibold text-slate-900 dark:border-brand-300 dark:text-slate-100'
                              : 'border-transparent text-slate-600 hover:border-slate-400 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                          }`}
                        >
                          <span className="flex-1">
                            {topic.title}
                            {topic.mustKnow && <MustKnowMark />}
                          </span>
                          {done[topic.id] && (
                            <CheckIcon width={16} height={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Done" />
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
