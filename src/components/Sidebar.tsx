import { useEffect, useRef, useState } from 'react';
import type { Platform } from '../content/types';
import { Link } from '../lib/router';
import { findPath, paths, roundTracks } from '../content';
import { useDone, useMyPath } from '../lib/storage';
import { CheckIcon, ChevronDown } from './Icons';

interface SidebarProps {
  platform: Platform;
  activeSection?: string;
  activeTopic?: string;
  onNavigate?: () => void;
}

const shortcut =
  'flex min-h-10 items-center justify-center rounded-lg bg-slate-100 px-2 text-sm font-bold text-slate-800 hover:bg-slate-200 aria-[current=page]:bg-brand-600 aria-[current=page]:text-white dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700';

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
      <div className="border-b border-slate-200 px-4 pb-4 pt-5 dark:border-slate-800">
        <Link
          to={`/${platform.id}`}
          onClick={onNavigate}
          className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-slate-900 dark:text-white"
        >
          <span className="h-3 w-3 rounded-full" style={{ background: platform.accent }} />
          {platform.name}
        </Link>
        {total > 0 && (
          <div className="mt-3">
            <div className="flex justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
              <span>Progress</span>
              <span>
                {completed} of {total} topics
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className="h-full rounded-full bg-brand-500 transition-all"
                style={{ width: `${(completed / total) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        {platform.critical.length > 0 && (
          <Link to={`/${platform.id}/must-know`} onClick={onNavigate} aria-current={activeSection === 'must-know' ? 'page' : undefined} className={shortcut}>
            Must know
          </Link>
        )}
        <Link to={`/${platform.id}/drill`} onClick={onNavigate} className={shortcut}>
          Quick drill
        </Link>
        {roundTracks.includes(platform) && (
          <Link to={`/${platform.id}/round`} onClick={onNavigate} className={`${shortcut} col-span-2`}>
            Timed design round
          </Link>
        )}
        {paths.length > 0 && (
          <Link to={path ? `/paths/${path.slug}` : '/paths'} onClick={onNavigate} className={`${shortcut} col-span-2 lg:hidden`}>
            {path ? 'My career path' : 'Career paths'}
          </Link>
        )}
      </div>

      <div className="scrollbar-thin flex-1 overflow-y-auto overscroll-contain px-2 py-3">
        {platform.sections.map((section, index) => {
          const isOpen = open[section.slug] ?? false;
          const sectionDone = section.topics.filter((topic) => done[topic.id]).length;
          return (
            <div key={section.id} className="mb-0.5">
              <button
                type="button"
                onClick={() => setOpen((previous) => ({ ...previous, [section.slug]: !isOpen }))}
                aria-expanded={isOpen}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[0.9rem] font-bold transition-colors ${
                  activeSection === section.slug
                    ? 'text-slate-900 dark:text-white'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="w-5 shrink-0 text-xs font-bold tabular-nums text-slate-400">
                  {String(index).padStart(2, '0')}
                </span>
                <span className="flex-1 leading-snug">{section.title}</span>
                {sectionDone > 0 && (
                  <span className="text-[11px] font-bold tabular-nums text-brand-600 dark:text-brand-300">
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
                <ul className="mb-2 ml-[1.15rem] border-l border-slate-200 pl-2 dark:border-slate-800">
                  {section.topics.map((topic) => {
                    const active = topic.id === activeTopic;
                    return (
                      <li key={topic.id}>
                        <Link
                          to={`/${topic.id}`}
                          onClick={onNavigate}
                          ref={active ? activeRef : undefined}
                          aria-current={active ? 'page' : undefined}
                          className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[0.875rem] leading-snug transition-colors ${
                            active
                              ? 'bg-brand-50 font-bold text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                          }`}
                        >
                          <span className="flex-1">
                            {topic.title}
                            {topic.mustKnow && (
                              <span className="ml-1 text-amber-600 dark:text-amber-400" title="Must know">
                                <span aria-hidden="true">★</span>
                                <span className="sr-only"> (must know)</span>
                              </span>
                            )}
                          </span>
                          {done[topic.id] && (
                            <CheckIcon width={16} height={16} className="mt-0.5 shrink-0 text-emerald-500" aria-label="Done" />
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
